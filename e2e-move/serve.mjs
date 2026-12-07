// Two local origins for the address-move tests, mirroring production:
//   previous address  http://127.0.0.1:4301/schedule-planner/  (GitHub Pages stand-in)
//   permanent address http://localhost:4302/                   (Workers stand-in)
// The previous address serves either the full app or the bridge build; tests
// flip it with GET /__mode?set=app|bridge to model a deploy while a tab of the
// full app is still open. Unknown paths fall back to index.html, as the
// production 404.html / single-page-application fallbacks do.
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { headersFor, parseHeaders } from '../scripts/staticHeaders.ts'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '.move-e2e')
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
}

let oldMode = 'bridge'

// The permanent address answers with the headers of its built _headers file
// (CSP, COOP and the rest), so every move test runs under them.
const NEW_HEADERS = parseHeaders(readFileSync(join(ROOT, 'new', '_headers'), 'utf8'))

async function send(res, dir, rel, extraHeaders = {}) {
  const safe = normalize(rel).replace(/^([/\\])+/, '')
  let file = join(dir, safe)
  if (!file.startsWith(dir)) {
    res.writeHead(403).end()
    return
  }
  try {
    const s = await stat(file)
    if (s.isDirectory()) file = join(file, 'index.html')
    await stat(file)
  } catch {
    file = join(dir, 'index.html')
  }
  const body = await readFile(file)
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store', ...extraHeaders })
  res.end(body)
}

function serve(port, hosts, handler) {
  for (const host of hosts) {
    createServer((req, res) => {
      handler(req, res).catch((err) => {
        res.writeHead(500).end(String(err))
      })
    }).listen(port, host, () => console.log(`move-e2e listening on ${host}:${port}`))
  }
}

serve(4301, ['127.0.0.1'], async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:4301')
  if (url.pathname === '/__mode') {
    const set = url.searchParams.get('set')
    if (set === 'app' || set === 'bridge') oldMode = set
    res.writeHead(200, { 'content-type': 'text/plain' }).end(oldMode)
    return
  }
  const base = '/schedule-planner/'
  if (!url.pathname.startsWith(base) && url.pathname !== '/schedule-planner') {
    res.writeHead(404).end('not found')
    return
  }
  const rel = url.pathname.slice(base.length)
  await send(res, join(ROOT, oldMode === 'app' ? 'old-app' : 'old-bridge'), rel)
})

serve(4302, ['127.0.0.1', '::1'], async (req, res) => {
  const url = new URL(req.url, 'http://localhost:4302')
  await send(res, join(ROOT, 'new'), url.pathname, headersFor(NEW_HEADERS, url.pathname))
})
