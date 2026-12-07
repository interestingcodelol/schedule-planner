// Stage-by-stage timing of the address move, in a cold headless browser.
//
//   node e2e-move/timing.mjs                 local builds (run `node e2e-move/build.mjs`
//                                            and `node e2e-move/serve.mjs` first)
//   node e2e-move/timing.mjs --live          the real previous and permanent addresses
//   options: --runs N  --browser chromium|firefox|webkit  --size small|large  --json
//
// Every run uses a fresh browser context (empty cache and storage), seeds a
// synthetic planner at the previous address, opens it, clicks "Move my planner"
// and records when each stage happened. Nothing is seeded or read outside that
// throwaway context. Audio is muted.
import { chromium, firefox, webkit } from '@playwright/test'

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const LIVE = flag('--live')
const RUNS = Number(opt('--runs', '5'))
const BROWSER = opt('--browser', 'chromium')
const SIZE = opt('--size', 'small')
const OLD = LIVE ? 'https://interestingcodelol.github.io/schedule-planner/' : 'http://127.0.0.1:4301/schedule-planner/'
const NEW = LIVE ? 'https://planner.koenvandenbrand.com/' : 'http://localhost:4302/'

function planner(name, trips, noteChars) {
  const plannedVacations = Array.from({ length: trips }, (_, i) => {
    const day = new Date(Date.UTC(2027, 0, 1) + i * 86_400_000).toISOString().slice(0, 10)
    return { id: `trip-${i}`, startDate: day, endDate: day, hoursPerDay: 2, hourSource: 'vacation', locked: false, note: `${name} trip ${i} `.padEnd(noteChars, 'x') }
  })
  return {
    version: 2, savedAt: Date.now() - 60_000, theme: 'dark', showTour: false,
    profile: { displayName: name, hireDate: '2023-01-01', currentVacationHours: 45.25, currentSickHours: 18, currentBankHours: 3.5, lastPaydayDate: '2026-11-27', lastSyncDate: '2026-12-01', timezone: 'UTC', backupRemindersDisabled: true },
    policy: undefined, plannedVacations,
    bankHoursLog: [{ id: 'bank-1', date: '2026-11-20', hours: 3.5, note: 'Synthetic extra hours', appliedToBalance: true }],
    catchUpHistory: [],
  }
}

// Instrumentation injected into every page of the context, both origins.
const INIT = () => {
  const now = () => performance.timeOrigin + performance.now()
  const mark = (name, extra) => {
    try { console.debug('__mark ' + JSON.stringify({ name, t: now(), o: location.origin, p: location.pathname, extra })) } catch { /* ignore */ }
  }
  mark('nav-start-at', { t0: performance.timeOrigin })
  document.addEventListener('DOMContentLoaded', () => mark('dcl'))
  window.addEventListener('load', () => mark('load'))
  window.addEventListener('message', (e) => mark('msg-in', { type: e.data && e.data.type }), true)
  window.addEventListener('click', (e) => mark('click', { id: e.target && e.target.dataset && e.target.dataset.testid }), true)
  const open = window.open
  window.open = function (...a) { mark('window-open'); return open.apply(this, a) }
  const close = window.close
  window.close = function () { mark('window-close'); return close.apply(this) }
  const subtle = crypto.subtle
  const digest = subtle.digest.bind(subtle)
  subtle.digest = async (...a) => { mark('digest-start'); const r = await digest(...a); mark('digest-end'); return r }
  const setItem = Storage.prototype.setItem
  Storage.prototype.setItem = function (k, v) { const r = setItem.call(this, k, v); mark('ls-set', { k: String(k).slice(0, 48) }); return r }
  const idbOpen = IDBFactory.prototype.open
  IDBFactory.prototype.open = function (...a) { mark('idb-open'); return idbOpen.apply(this, a) }
  const seen = new Set()
  const watch = () => {
    const q = (sel, name) => { if (!seen.has(name) && document.querySelector(sel)) { seen.add(name); mark(name) } }
    q('[data-testid="move-button"]', 'card-shown')
    q('[aria-label^="Available now:"]', 'planner-rendered')
    if (!seen.has('loading-shown') && document.body && /Loading your saved planner/.test(document.body.textContent || '')) { seen.add('loading-shown'); mark('loading-shown') }
  }
  new MutationObserver(watch).observe(document, { subtree: true, childList: true, attributes: true })
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) mark('lcp', { at: e.startTime, el: e.element && e.element.tagName }) }).observe({ type: 'largest-contentful-paint', buffered: true })
  } catch { /* not supported */ }
}

async function seedOld(page, state) {
  await page.goto(`${OLD}version.json`)
  await page.evaluate(async (s) => {
    localStorage.setItem('schedule-planner-state-v2', s)
    localStorage.setItem('schedule-planner-v2-initialized', 'true')
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('schedule-planner', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('state')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const tx = req.result.transaction('state', 'readwrite')
        tx.objectStore('state').put(JSON.parse(s), 'app-state-v2')
        tx.objectStore('state').put(true, 'schema-v2-initialized')
        tx.oncomplete = () => { req.result.close(); resolve() }
      }
    })
  }, state)
}

async function oneRun(browser, defaultPolicy) {
  const context = await browser.newContext({ timezoneId: 'UTC', colorScheme: 'dark', reducedMotion: 'reduce' })
  await context.addInitScript(INIT)
  const marks = []
  const onConsole = (msg) => {
    const text = msg.text()
    if (text.startsWith('__mark ')) marks.push(JSON.parse(text.slice(7)))
  }
  context.on('page', (p) => p.on('console', onConsole))
  const page = await context.newPage()
  const p = planner('Timing run', SIZE === 'large' ? 400 : 12, SIZE === 'large' ? 400 : 40)
  p.policy = defaultPolicy
  const state = JSON.stringify(p)
  await seedOld(page, state)
  marks.length = 0
  const t0 = Date.now()
  await page.goto(OLD)
  await page.getByTestId('move-button').waitFor()
  const popupP = page.waitForEvent('popup')
  await page.getByTestId('move-button').click()
  const popup = await popupP
  await page.waitForURL((u) => u.href.startsWith(NEW), { timeout: 60_000 })
  await page.locator('[aria-label^="Available now:"]').first().waitFor({ timeout: 60_000 })
  if (flag('--resources')) {
    const res = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => ({ name: r.name.split('/').pop(), start: Math.round(r.startTime), dur: Math.round(r.duration), transfer: r.transferSize })))
    console.error(JSON.stringify(res))
  }
  await popup.waitForEvent('close', { timeout: 10_000 }).catch(() => {})
  await page.waitForTimeout(300)
  await context.close()
  return { t0, marks, bytes: state.length }
}

function summarize({ marks }) {
  const first = (name, pred = () => true) => marks.find((m) => m.name === name && pred(m))
  const isOld = (m) => m.o === new URL(OLD).origin
  const oldNav = first('nav-start-at', isOld)
  const start = oldNav ? oldNav.extra.t0 : marks[0].t
  const clickM = first('click', (m) => m.extra && m.extra.id === 'move-button')
  const recvNav = marks.find((m) => m.name === 'nav-start-at' && m.o === new URL(NEW).origin && m.t > (clickM ? clickM.t : 0) && m.p.endsWith('migrate.html'))
  const recvMarks = recvNav ? marks.filter((m) => m.o === recvNav.o && m.t >= recvNav.extra.t0 && (m.p.endsWith('migrate.html') || m.p === '/migrate.html')) : []
  const appNav = marks.find((m) => m.name === 'nav-start-at' && m.o === new URL(NEW).origin && !m.p.endsWith('migrate.html') && m.t > (clickM ? clickM.t : 0))
  const rows = [
    ['card shown', first('card-shown', isOld)?.t],
    ['click', clickM?.t],
    ['window.open', first('window-open', isOld)?.t],
    ['receiver nav start', recvNav?.extra.t0],
    ['receiver DOMContentLoaded', recvMarks.find((m) => m.name === 'dcl')?.t],
    ['bridge got ready', first('msg-in', (m) => isOld(m) && m.extra.type === 'sp-move:ready')?.t],
    ['receiver got offer', recvMarks.find((m) => m.name === 'msg-in' && m.extra.type === 'sp-move:offer')?.t],
    ['receiver hash done', recvMarks.find((m) => m.name === 'digest-end')?.t],
    ['receiver last write', [...recvMarks].reverse().find((m) => m.name === 'ls-set')?.t],
    ['bridge got receipt', first('msg-in', (m) => isOld(m) && m.extra.type === 'sp-move:ack')?.t],
    ['receiver got done', recvMarks.find((m) => m.name === 'msg-in' && m.extra.type === 'sp-move:done')?.t],
    ['app nav start', appNav?.extra.t0],
    ['app DOMContentLoaded', appNav && marks.find((m) => m.name === 'dcl' && m.o === appNav.o && m.t > appNav.t)?.t],
    ['app "Loading…" shown', appNav && marks.find((m) => m.name === 'loading-shown' && m.t > appNav.t)?.t],
    ['planner rendered', appNav && marks.find((m) => m.name === 'planner-rendered' && m.t > appNav.t)?.t],
  ]
  return rows.map(([label, t]) => [label, t === undefined ? null : Math.round(t - start)])
}

const median = (xs) => {
  const s = xs.filter((x) => x !== null).sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : null
}

const { defaultPolicy } = await import('../src/lib/defaultPolicy.ts').catch(() => ({ defaultPolicy: undefined }))
const engines = { chromium, firefox, webkit }
const browser = await engines[BROWSER].launch({ args: BROWSER === 'chromium' ? ['--mute-audio'] : [], firefoxUserPrefs: BROWSER === 'firefox' ? { 'media.volume_scale': '0.0' } : undefined })
const all = []
for (let i = 0; i < RUNS; i++) {
  const run = await oneRun(browser, defaultPolicy)
  all.push(summarize(run))
  if (i === 0) console.error(`payload ${run.bytes} chars`)
}
await browser.close()
const labels = all[0].map(([l]) => l)
const table = labels.map((label, i) => ({ stage: label, median_ms_from_bridge_nav: median(all.map((r) => r[i][1])), runs: all.map((r) => r[i][1]).join(' ') }))
if (flag('--json')) console.log(JSON.stringify({ live: LIVE, browser: BROWSER, size: SIZE, table }))
else console.table(table)
