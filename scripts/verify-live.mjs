#!/usr/bin/env node
// Checks the live permanent address after a deploy:
//   - every path answers 200 with exactly the headers public/_headers gives it
//   - version.json names the expected commit (waits up to ~2 minutes for it)
//   - the app page loads its script, and the script answers with immutable caching
// With --bridge it also checks the previous address serves the bridge build
// from the same commit.
//
//   node scripts/verify-live.mjs                      expects the commit at HEAD
//   node scripts/verify-live.mjs --commit <sha> --bridge
//   node scripts/verify-live.mjs --base http://localhost:8787   (wrangler dev)
//
// Read-only: it only sends GET requests. Exit code 1 on any mismatch.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { headersFor, parseHeaders } from './staticHeaders.ts'

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const BASE = opt('--base', 'https://planner.koenvandenbrand.com').replace(/\/$/, '')
const BRIDGE = 'https://interestingcodelol.github.io/schedule-planner/'
const COMMIT =
  opt('--commit', null) ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const rules = parseHeaders(
  readFileSync(fileURLToPath(new URL('../public/_headers', import.meta.url)), 'utf8'),
)

let failures = 0
const fail = (msg) => {
  failures++
  console.log(`FAIL  ${msg}`)
}
const ok = (msg) => console.log(`ok    ${msg}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function get(url) {
  const res = await fetch(url, {
    redirect: 'manual',
    cache: 'no-store',
    headers: { 'user-agent': 'schedule-planner-verify' },
  })
  return { res, body: await res.text() }
}

async function waitForCommit(url, label) {
  let seen = null
  for (let i = 0; i < 12; i++) {
    try {
      seen = JSON.parse((await get(`${url}?t=${Date.now()}`)).body).commit
    } catch {
      seen = null
    }
    if (seen === COMMIT) return ok(`${label} serves commit ${COMMIT}`)
    await sleep(10_000)
  }
  fail(`${label} serves commit ${seen}, expected ${COMMIT}`)
}

function checkHeaders(path, res) {
  const expected = headersFor(rules, path)
  for (const [name, value] of Object.entries(expected)) {
    const live = res.headers.get(name)
    if (live !== value)
      fail(`${path} ${name}: got ${JSON.stringify(live)}, expected ${JSON.stringify(value)}`)
  }
}

await waitForCommit(`${BASE}/version.json`, 'permanent address')

const app = await get(`${BASE}/`)
const script = app.body.match(/<script[^>]+src="(\/assets\/[^"]+\.js)"/)?.[1]
const style = app.body.match(/<link[^>]+href="(\/assets\/[^"]+\.css)"/)?.[1]
const paths = [
  '/',
  '/migrate.html',
  '/version.json',
  '/some/deep/link?view=month',
  ...(script ? [script] : []),
  ...(style ? [style] : []),
]
if (!script) fail('/ has no /assets/*.js script tag')

for (const path of paths) {
  const { res, body } = path === '/' ? app : await get(`${BASE}${path}`)
  if (res.status !== 200) {
    fail(`${path} answered ${res.status}`)
    continue
  }
  const before = failures
  checkHeaders(new URL(path, BASE).pathname, res)
  if (path === '/migrate.html' && !body.includes('Moving your planner'))
    fail('/migrate.html is not the receiver page')
  if (path.startsWith('/some/deep/link') && !body.includes('<div id="root">'))
    fail('deep link does not fall back to the app')
  if (failures === before) ok(`${path} 200 with the expected headers`)
}

const http = await fetch(BASE.replace(/^https:/, 'http:') + '/', { redirect: 'manual' }).catch(
  () => null,
)
if (BASE.startsWith('https:')) {
  if (
    http &&
    http.status >= 301 &&
    http.status <= 308 &&
    http.headers.get('location')?.startsWith('https:')
  )
    ok('http:// redirects to https://')
  else fail(`http:// answered ${http?.status ?? 'no response'} without an https redirect`)
}

if (args.includes('--bridge')) {
  await waitForCommit(`${BRIDGE}version.json`, 'previous address (bridge)')
  const page = await get(BRIDGE)
  const src = page.body.match(/src="(\/schedule-planner\/assets\/[^"]+\.js)"/)?.[1]
  const js = src ? (await get(new URL(src, BRIDGE).href)).body : ''
  if (js.includes('sp-move:offer')) ok('previous address serves the bridge build')
  else fail('previous address does not serve the bridge build')
  if (page.body.includes('http-equiv="Content-Security-Policy"')) ok('bridge page carries its CSP')
  else fail('bridge page has no CSP <meta>')
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
