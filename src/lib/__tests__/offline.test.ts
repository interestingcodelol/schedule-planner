import { describe, expect, it, vi } from 'vitest'
import { serviceWorkerSource } from '../../../scripts/serviceWorker'

const ORIGIN = 'https://planner.example'
type Handler = (e: Record<string, unknown>) => void

/** Runs the real worker against a pretend network and pretend caches. */
function start(net: (url: string) => Promise<Response>) {
  const stores = new Map<string, Map<string, Response>>()
  const abs = (r: string | Request) => new URL(typeof r === 'string' ? r : r.url, `${ORIGIN}/sw.js`).href
  const caches = {
    open: async (n: string) => {
      const s = stores.get(n) ?? new Map<string, Response>()
      stores.set(n, s)
      return { addAll: async (l: string[]) => { for (const f of l) s.set(abs(f), new Response(`kept ${f}`)) } }
    },
    keys: async () => [...stores.keys()],
    delete: async (n: string) => stores.delete(n),
    // Like a host that answers with "Vary: Origin": only found when that is ignored.
    match: async (r: string | Request, o: { cacheName?: string; ignoreVary?: boolean } = {}) => {
      if (!o.ignoreVary) return undefined
      for (const [n, s] of stores) if (!o.cacheName || o.cacheName === n) { const hit = s.get(abs(r)); if (hit) return hit.clone() }
    },
  }
  const on: Record<string, Handler> = {}
  const self = { location: { href: `${ORIGIN}/sw.js`, origin: ORIGIN, toString: () => `${ORIGIN}/sw.js` }, addEventListener: (n: string, h: Handler) => { on[n] = h }, skipWaiting: async () => {}, clients: { claim: async () => {} } }
  const load = (build: string) => new Function('self', 'caches', 'fetch', serviceWorkerSource(build, ['./assets/a.js']))(self, caches, (r: Request) => net(r.url))
  const run = async (n: string) => { let p: unknown; on[n]({ waitUntil: (x: unknown) => { p = x } }); await p }
  const get = async (path: string, mode = 'navigate') => {
    let p: Promise<Response> | undefined
    on.fetch({ request: { url: ORIGIN + path, method: 'GET', mode }, respondWith: (x: Promise<Response>) => { p = x } })
    return p && (await p).text()
  }
  return { load, run, get, stores }
}

describe('opening the planner without a signal', () => {
  it('takes the newest page when the network answers', async () => {
    const w = start(async () => new Response('fresh'))
    w.load('1'); await w.run('install')
    expect(await w.get('/')).toBe('fresh')
  })
  it('opens the kept page and files when there is no network', async () => {
    const w = start(async () => { throw new Error('offline') })
    w.load('1'); await w.run('install')
    expect(await w.get('/?from=mail')).toBe('kept ./')
    expect(await w.get('/assets/a.js', 'cors')).toBe('kept ./assets/a.js')
  })
  it('does not wait forever for a slow network', async () => {
    vi.useFakeTimers()
    const w = start(() => new Promise(() => {}))
    w.load('1'); await w.run('install')
    const page = w.get('/')
    await vi.advanceTimersByTimeAsync(3000)
    expect(await page).toBe('kept ./')
    vi.useRealTimers()
  })
  it('leaves the version check, the move page and other pages alone', async () => {
    const w = start(async () => new Response('fresh'))
    w.load('1'); await w.run('install')
    expect(await w.get('/version.json', 'cors')).toBeUndefined()
    expect(await w.get('/migrate.html')).toBeUndefined()
  })
  it('keeps this build and the one before it', async () => {
    const w = start(async () => new Response('fresh'))
    for (const b of ['1', '2', '3']) { w.load(b); await w.run('install'); await w.run('activate') }
    expect([...w.stores.keys()]).toEqual(['planner-2', 'planner-3'])
  })
})
