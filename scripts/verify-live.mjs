#!/usr/bin/env node
// Checks the live permanent address after a deploy:
//   - version.json names the expected commit
//   - every path answers 200 with exactly the headers public/_headers gives it
//     (both wait up to ~2 minutes: after a deploy some of Cloudflare's servers
//     answer with the version before it for a while)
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

const TRIES = 12
const PAUSE = 10_000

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
  for (let i = 0; i < TRIES; i++) {
    try {
      seen = JSON.parse((await get(`${url}?t=${Date.now()}`)).body).commit
    } catch {
      seen = null
    }
    if (seen === COMMIT) return ok(`${label} serves commit ${COMMIT}`)
    await sleep(PAUSE)
  }
  fail(`${label} serves commit ${seen}, expected ${COMMIT}`)
}

/** What is wrong with one answer, or nothing. */
function problems(path, { res, body }) {
  if (res.status !== 200) return [`${path} answered ${res.status}`]
  const expected = headersFor(rules, new URL(path, BASE).pathname)
  const wrong = Object.entries(expected)
    .filter(([name, value]) => res.headers.get(name) !== value)
    .map(
      ([name, value]) =>
        `${path} ${name}: got ${JSON.stringify(res.headers.get(name))}, expected ${JSON.stringify(value)}`,
    )
  if (path === '/migrate.html' && !body.includes('Moving your planner'))
    wrong.push('/migrate.html is not the receiver page')
  if (path.startsWith('/some/deep/link') && !body.includes('<div id="root">'))
    wrong.push('deep link does not fall back to the app')
  return wrong
}

/** Reads a path until it is right, for as long as `waitForCommit` waits. */
async function checkPath(path) {
  let wrong = []
  for (let i = 0; i < TRIES; i++) {
    if (i > 0) await sleep(PAUSE)
    try {
      wrong = problems(path, await get(`${BASE}${path}`))
    } catch (e) {
      wrong = [`${path} did not answer: ${e.message}`]
    }
    if (wrong.length === 0) return ok(`${path} 200 with the expected headers`)
  }
  wrong.forEach(fail)
}

await waitForCommit(`${BASE}/version.json`, 'permanent address')

const app = await get(`${BASE}/`)
const script = app.body.match(/<script[^>]+src="(\/assets\/[^"]+\.js)"/)?.[1]
const style = app.body.match(/<link[^>]+href="(\/assets\/[^"]+\.css)"/)?.[1]
if (!script) fail('/ has no /assets/*.js script tag')

for (const path of [
  '/',
  '/migrate.html',
  '/version.json',
  '/some/deep/link?view=month',
  ...(script ? [script] : []),
  ...(style ? [style] : []),
])
  await checkPath(path)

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
