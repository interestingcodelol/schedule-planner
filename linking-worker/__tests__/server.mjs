import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createHash, randomBytes } from 'node:crypto'

// Cloudflare's own runtime, on this computer: it comes with wrangler.
const { Miniflare, convertV4MiniflareOptions } = createRequire(createRequire(import.meta.url).resolve('wrangler'))('miniflare')
const SOURCE = readFileSync(new URL('../worker.mjs', import.meta.url), 'utf8')
export const HOST = 'https://planner.example'
let open = []

export function start(swap = {}, vars = {}) {
  let script = SOURCE
  for (const [from, to] of Object.entries(swap)) {
    if (!script.includes(from)) throw new Error(`not in the server: ${from}`)
    script = script.replace(from, to)
  }
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script, compatibilityDate: '2026-04-01', bindings: { LINKING: 'on', ...vars },
    durableObjects: Object.fromEntries([['PLAN', 'Plan'], ['SLIP', 'Slip'], ['GATE', 'Gate']].map(([b, className]) => [b, { className, useSQLite: true }])),
  }))
  open.push(mf)
  const call = (method, path, pass, body, headers = {}) => {
    const bytes = body === undefined ? undefined : typeof body === 'string' ? new TextEncoder().encode(body) : body
    return mf.dispatchFetch(HOST + path, {
      method, body: bytes,
      headers: {
        ...(pass ? { authorization: `Bearer ${pass}` } : {}),
        ...(bytes ? { 'content-length': String(bytes.length), 'x-sum': createHash('sha256').update(bytes).digest('hex').slice(0, 32) } : {}),
        ...headers,
      },
    })
  }
  return { mf, call, put: (id, pass, v, body = randomBytes(64)) => call('PUT', `/link/plans/${id}`, pass, body, { 'x-version': String(v) }) }
}
export async function stopAll() {
  await Promise.all(open.map((m) => m.dispose()))
  open = []
}
