import { digest } from './secret'

/** What the linking server said. Anything that is not from it (a work
 *  network's own page, the planner's page when linking is switched off, no
 *  signal) reads as `unreachable`, never as "your copy is gone". */
export type Answer =
  | { ok: true; now: number; version: number; bytes: Uint8Array<ArrayBuffer> | null; body: Record<string, unknown> }
  | { ok: false; why: 'unreachable' | 'gone' | 'changed' | 'resting' | 'limit' | 'too-large' | 'incomplete'; wait: number }

export type Net = { fetch: typeof fetch; WebSocket: typeof WebSocket; origin: string }
type Bytes = Uint8Array<ArrayBuffer>

const TIMEOUT = 15_000
const WHY: Record<number, 'gone' | 'changed' | 'resting' | 'limit' | 'too-large' | 'incomplete'> = {
  404: 'gone', 409: 'changed', 503: 'resting', 429: 'limit', 413: 'too-large', 400: 'incomplete',
}

export function serverCalls(net: Net) {
  async function call(method: string, path: string, pass: string, body?: Bytes, headers: Record<string, string> = {}): Promise<Answer> {
    const stop = new AbortController()
    const timer = setTimeout(() => stop.abort(), TIMEOUT)
    try {
      const r = await net.fetch(`${net.origin}/link/${path}`, {
        method, signal: stop.signal, cache: 'no-store', redirect: 'error', credentials: 'omit',
        headers: { authorization: `Bearer ${pass}`, ...(body ? { 'x-sum': await digest(body) } : {}), ...headers },
        ...(body ? { body } : {}),
      })
      if (r.headers.get('x-linking') !== '1') return { ok: false, why: 'unreachable', wait: 0 }
      if (!r.ok) return { ok: false, why: WHY[r.status] ?? 'unreachable', wait: Number(r.headers.get('retry-after') ?? 0) }
      const binary = r.headers.get('content-type') === 'application/octet-stream'
      return {
        ok: true, now: Number(r.headers.get('x-now')), version: Number(r.headers.get('x-version') ?? 0),
        bytes: binary ? new Uint8Array(await r.arrayBuffer()) : null,
        body: binary || r.status === 204 ? {} : ((await r.json()) as Record<string, unknown>),
      }
    } catch {
      return { ok: false, why: 'unreachable', wait: 0 }
    } finally {
      clearTimeout(timer)
    }
  }
  const json = (v: unknown): Bytes => new TextEncoder().encode(JSON.stringify(v))
  return {
    read: (id: string, pass: string, have: number) => call('GET', `plans/${id}?have=${have}`, pass),
    write: (id: string, pass: string, version: number, bytes: Bytes) => call('PUT', `plans/${id}`, pass, bytes, { 'x-version': String(version) }),
    remove: (id: string, pass: string) => call('DELETE', `plans/${id}`, pass),
    openSlip: (id: string, pass: string, slips: { place: string; note: string }[]) => call('POST', `plans/${id}/slip`, pass, json(slips)),
    closeSlip: (id: string, pass: string) => call('DELETE', `plans/${id}/slip`, pass),
    claim: (place: string, pass: string) => call('POST', `claim/${place}`, pass),
    devices: (id: string, pass: string) => call('GET', `plans/${id}/devices`, pass),
    label: (id: string, pass: string, bytes: Bytes) => call('PUT', `plans/${id}/devices`, pass, bytes),
    unlink: (id: string, pass: string, device: string) => call('DELETE', `plans/${id}/devices/${device}`, pass),
    /** Hear about changes while the planner is open. */
    listen(id: string, pass: string, have: number, on: {
      hello: (now: number, version: number) => void
      plan: (version: number, bytes: Bytes) => void
      devices: () => void
      end: (gone: boolean, everOpen: boolean) => void
    }): () => void {
      let open = false
      let over = false
      let ping: ReturnType<typeof setInterval> | undefined
      let heard = Date.now()
      const ws = new net.WebSocket(`${net.origin.replace(/^http/, 'ws')}/link/plans/${id}/live?have=${have}`, ['planner', `pass.${pass}`])
      ws.binaryType = 'arraybuffer'
      const end = (gone: boolean) => {
        if (over) return
        over = true
        clearInterval(ping)
        clearTimeout(slow)
        try { ws.close() } catch { /* already closed */ }
        on.end(gone, open)
      }
      const slow = setTimeout(() => end(false), 8000)
      ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
        if (over) return
        heard = Date.now()
        if (typeof e.data !== 'string') {
          on.plan(new DataView(e.data).getFloat64(0), new Uint8Array(e.data, 8).slice())
        } else if (e.data === 'devices') on.devices()
        else if (e.data === 'gone') end(true)
        else if (e.data !== 'pong') {
          open = true
          clearTimeout(slow)
          const hello = JSON.parse(e.data) as { now: number; version: number }
          on.hello(hello.now, hello.version)
          ping = setInterval(() => {
            // A line that went dead without saying so.
            if (Date.now() - heard > 100_000) end(false)
            else ws.send('ping')
          }, 45_000)
        }
      }
      ws.onclose = (e: CloseEvent) => end(e.code === 4404)
      ws.onerror = () => end(false)
      return () => {
        over = true
        clearInterval(ping)
        clearTimeout(slow)
        try { ws.close() } catch { /* already closed */ }
      }
    },
  }
}
