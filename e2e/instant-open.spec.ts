import { test, expect, type Page } from '@playwright/test'
import { defaultPolicy } from '../src/lib/defaultPolicy'
import type { AppState } from '../src/lib/types'

// Opening a saved planner renders from the local copy at once and checks
// IndexedDB in the background. Every record here is synthetic and lives only
// in the test's disposable browser context.

const NOW = new Date('2026-09-30T15:00:00Z')
const LOCAL_KEY = 'schedule-planner-state-v2'

const fixture = (savedAt: number, bankHours: number, extra: Partial<AppState> = {}): AppState => ({
  version: 2,
  savedAt,
  theme: 'dark',
  showTour: false,
  profile: {
    displayName: 'Synthetic user',
    hireDate: '2023-01-01',
    currentVacationHours: 45.25,
    currentSickHours: 18,
    currentBankHours: bankHours,
    lastPaydayDate: '2026-09-25',
    lastSyncDate: '2026-09-30',
    timezone: 'UTC',
    backupRemindersDisabled: true,
  },
  policy: { ...defaultPolicy, holidays: [...defaultPolicy.holidays] },
  plannedVacations: [],
  bankHoursLog: [],
  catchUpHistory: [],
  ...extra,
})

/** Runs before the app on every load. Records whether the loading card ever
 *  appeared, and, when asked by a one-shot flag, holds the app's IndexedDB
 *  open until the test calls window.__releaseIdb(). */
function instrument() {
  const w = window as unknown as { __sawLoadingCard: boolean; __releaseIdb?: () => void }
  w.__sawLoadingCard = false
  new MutationObserver(() => {
    if (document.body && /Loading your saved planner/.test(document.body.textContent || '')) w.__sawLoadingCard = true
  }).observe(document, { subtree: true, childList: true, characterData: true })
  if (localStorage.getItem('e2e-hold-idb') !== '1') return
  localStorage.removeItem('e2e-hold-idb')
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  w.__releaseIdb = release
  const open = IDBFactory.prototype.open
  IDBFactory.prototype.open = function (this: IDBFactory, ...args: [string, number?]) {
    const fake: Record<string, unknown> = { onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null }
    let real: IDBOpenDBRequest | null = null
    Object.defineProperty(fake, 'result', { get: () => real!.result })
    Object.defineProperty(fake, 'error', { get: () => real!.error })
    void gate.then(() => {
      real = open.apply(this, args)
      for (const type of ['upgradeneeded', 'success', 'error', 'blocked']) {
        real.addEventListener(type, (event) => {
          const handler = fake[`on${type}`]
          if (typeof handler === 'function') handler.call(fake, event)
        })
      }
    })
    return fake as unknown as IDBOpenDBRequest
  }
}

async function seed(page: Page, local: string | null, idb: unknown, holdIdb = false) {
  await page.evaluate(
    async ({ local, idb, holdIdb, key }) => {
      if (local !== null) localStorage.setItem(key, local)
      localStorage.setItem('schedule-planner-v2-initialized', 'true')
      if (holdIdb) localStorage.setItem('e2e-hold-idb', '1')
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('schedule-planner', 1)
        request.onupgradeneeded = () => request.result.createObjectStore('state')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('state', 'readwrite')
          if (idb !== null) tx.objectStore('state').put(idb, 'app-state-v2')
          tx.objectStore('state').put(true, 'schema-v2-initialized')
          tx.oncomplete = () => { db.close(); resolve() }
          tx.onerror = () => reject(tx.error)
        }
      })
    },
    { local, idb, holdIdb, key: LOCAL_KEY },
  )
}

async function readStores(page: Page) {
  return page.evaluate(async (key) => {
    const idb = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const request = indexedDB.open('schedule-planner', 1)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const store = db.transaction('state', 'readonly').objectStore('state')
        const out: Record<string, unknown> = {}
        const cursor = store.openCursor()
        cursor.onsuccess = () => {
          const c = cursor.result
          if (c) { out[String(c.key)] = c.value; c.continue() } else { db.close(); resolve(out) }
        }
        cursor.onerror = () => reject(cursor.error)
      }
    })
    const local: Record<string, string> = {}
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!
      if (k.startsWith(key)) local[k] = localStorage.getItem(k)!
    }
    return { idb, local }
  }, LOCAL_KEY)
}

async function openApp(page: Page) {
  await page.clock.install({ time: NOW })
  await page.addInitScript(instrument)
  await page.goto('./')
  // Let the empty-storage load finish (setup screen) before seeding, or it
  // can pick up the seed half-way and save it.
  await expect(page.getByRole('heading', { name: 'Schedule Planner', exact: true })).toBeVisible()
}

const bank = (page: Page, hours: string) => page.getByRole('button', { name: new RegExp(`Bank hours: ${hours} hours`) }).first()
const sawLoadingCard = (page: Page) => page.evaluate(() => (window as unknown as { __sawLoadingCard: boolean }).__sawLoadingCard)

test('a saved planner opens without the loading card, even while IndexedDB is still unanswered', async ({ page }) => {
  await openApp(page)
  const state = fixture(100, 3.5)
  await seed(page, JSON.stringify(state), state, true)
  await page.reload()
  await expect(bank(page, '3.50')).toBeVisible()
  expect(await sawLoadingCard(page)).toBe(false)
  // Nothing is written while the check is pending.
  expect((await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).savedAt, LOCAL_KEY))).toBe(100)
  await page.evaluate(() => (window as unknown as { __releaseIdb: () => void }).__releaseIdb())
  await expect.poll(async () => ((await readStores(page)).idb['app-state-v2'] as AppState).savedAt).toBeGreaterThan(100)
})

test('a strictly newer IndexedDB copy replaces an older local copy', async ({ page }) => {
  await openApp(page)
  await seed(page, JSON.stringify(fixture(100, 3.5)), fixture(200, 6))
  await page.reload()
  await expect(bank(page, '6')).toBeVisible()
  await expect.poll(async () => JSON.parse((await readStores(page)).local[LOCAL_KEY]).profile.currentBankHours).toBe(6)
  expect(await sawLoadingCard(page)).toBe(false)
})

test('an edit made before a newer IndexedDB copy turns up is kept, and so is that copy', async ({ page }) => {
  await openApp(page)
  const newer = fixture(200, 6)
  await seed(page, JSON.stringify(fixture(100, 3.5)), newer, true)
  await page.reload()
  await bank(page, '3.50').click()
  await page.getByPlaceholder('Hours', { exact: true }).fill('1')
  await page.getByPlaceholder('Hours', { exact: true }).press('Enter')
  await expect(bank(page, '4.50')).toBeVisible()
  await page.evaluate(() => (window as unknown as { __releaseIdb: () => void }).__releaseIdb())
  await expect(page.getByText(/A newer saved copy turned up after you started editing/)).toBeVisible()
  await expect(bank(page, '4.50')).toBeVisible()
  await expect.poll(async () => ((await readStores(page)).idb['app-state-v2'] as AppState).profile.currentBankHours).toBe(4.5)
  const { idb, local } = await readStores(page)
  const recovery = Object.entries(idb).filter(([k]) => k.startsWith('app-state-v2-recovery-')).map(([, v]) => v)
  expect(recovery).toEqual([newer])
  expect(JSON.parse(local[LOCAL_KEY]).profile.currentBankHours).toBe(4.5)
})

test('a corrupt local copy still opens the good IndexedDB copy and keeps the corrupt bytes', async ({ page }) => {
  await openApp(page)
  await seed(page, '{"version":2,"broken', fixture(200, 6))
  await page.reload()
  await expect(bank(page, '6')).toBeVisible()
  const { local } = await readStores(page)
  expect(Object.entries(local).find(([k]) => k.startsWith(`${LOCAL_KEY}-recovery-`))?.[1]).toBe('{"version":2,"broken')
  expect(JSON.parse(local[LOCAL_KEY]).profile.currentBankHours).toBe(6)
})

test('a newer-version IndexedDB copy still blocks, and neither store is overwritten', async ({ page }) => {
  await openApp(page)
  const localRaw = JSON.stringify(fixture(100, 3.5))
  const future = { ...fixture(200, 6), version: 3 }
  await seed(page, localRaw, future)
  await page.reload()
  await expect(page.getByText('Your saved planner needs attention')).toBeVisible()
  await expect(page.getByText(/newer Schedule Planner version/)).toBeVisible()
  await page.waitForTimeout(500)
  const { idb, local } = await readStores(page)
  expect(idb['app-state-v2']).toEqual(future)
  expect(local[LOCAL_KEY]).toBe(localRaw)
})

test('a save from another tab during the background check is taken, not lost', async ({ context }) => {
  const first = await context.newPage()
  await openApp(first)
  const state = fixture(100, 3.5)
  await seed(first, JSON.stringify(state), state)
  await first.reload()
  await expect(bank(first, '3.50')).toBeVisible()

  const second = await context.newPage()
  await second.clock.install({ time: NOW })
  await second.addInitScript(instrument)
  await first.evaluate(() => localStorage.setItem('e2e-hold-idb', '1'))
  await second.goto('./')
  await expect(bank(second, '3.50')).toBeVisible()

  await bank(first, '3.50').click()
  await first.getByPlaceholder('Hours', { exact: true }).fill('1')
  await first.getByPlaceholder('Hours', { exact: true }).press('Enter')
  await expect(bank(first, '4.50')).toBeVisible()
  await expect(bank(second, '4.50')).toBeVisible()

  await second.evaluate(() => (window as unknown as { __releaseIdb: () => void }).__releaseIdb())
  await second.waitForTimeout(500)
  await expect(bank(second, '4.50')).toBeVisible()
  const { idb, local } = await readStores(second)
  expect(JSON.parse(local[LOCAL_KEY]).profile.currentBankHours).toBe(4.5)
  expect((idb['app-state-v2'] as AppState).profile.currentBankHours).toBe(4.5)
  expect(await sawLoadingCard(second)).toBe(false)
})
