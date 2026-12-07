import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { defaultPolicy } from '../src/lib/defaultPolicy'
import type { AppState } from '../src/lib/types'

export const OLD = 'http://127.0.0.1:4301/schedule-planner/'
export const NEW = 'http://localhost:4302/'
/** A static file on each origin: a same-origin page to seed or read storage
 *  from without running the bridge or the app. */
export const OLD_BLANK = `${OLD}version.json`
export const NEW_BLANK = `${NEW}version.json`
/** A page on a third origin: the same server reached as [::1] is a different
 *  origin from localhost. Its receiver page sends no opener policy, so it can
 *  open windows and keep a link to them, as an arbitrary other site could. */
export const WRONG_ORIGIN_PAGE = 'http://[::1]:4302/migrate.html'

export const V2 = 'schedule-planner-state-v2'
export const V1 = 'schedule-planner-state-v1'
export const MOVED_OUT = 'schedule-planner-moved-out-v1'
export const MOVED_IN = 'schedule-planner-moved-in-v1'
export const NOTICE = 'schedule-planner-move-notice-v1'

export async function setOldSite(request: APIRequestContext, mode: 'app' | 'bridge'): Promise<void> {
  const res = await request.get(`http://127.0.0.1:4301/__mode?set=${mode}`)
  if ((await res.text()) !== mode) throw new Error(`could not switch previous address to ${mode}`)
}

/** Synthetic planner data. `trips` and `noteChars` make it as large as needed. */
export function planner(savedAt: number | undefined, name: string, trips = 2, noteChars = 20, version = 2): AppState {
  const plannedVacations = Array.from({ length: trips }, (_, i) => {
    const day = new Date(Date.UTC(2027, 0, 1) + i * 86_400_000).toISOString().slice(0, 10)
    return {
      id: `trip-${i}`,
      startDate: day,
      endDate: day,
      hoursPerDay: 2,
      hourSource: 'vacation' as const,
      locked: false,
      note: `${name} trip ${i} `.padEnd(noteChars, 'x'),
    }
  })
  return {
    version,
    ...(savedAt === undefined ? {} : { savedAt }),
    theme: 'dark',
    showTour: false,
    profile: {
      displayName: name,
      hireDate: '2023-01-01',
      currentVacationHours: 45.25,
      currentSickHours: 18,
      currentBankHours: 3.5,
      lastPaydayDate: '2026-11-27',
      lastSyncDate: '2026-12-01',
      timezone: 'UTC',
      backupRemindersDisabled: true,
    },
    policy: { ...defaultPolicy, holidays: [...defaultPolicy.holidays] },
    plannedVacations,
    bankHoursLog: [{ id: 'bank-1', date: '2026-11-20', hours: 3.5, note: 'Synthetic extra hours', appliedToBalance: true }],
    catchUpHistory: [],
  }
}

export type Stored = { local: Record<string, string>; idb: Record<string, unknown> }

/** Write localStorage entries and IndexedDB records on the page's origin,
 *  using the app's database schema. */
export async function seed(page: Page, data: Partial<Stored>): Promise<void> {
  await page.evaluate(async ({ local, idb }) => {
    for (const [k, v] of Object.entries(local)) localStorage.setItem(k, v)
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('schedule-planner', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('state')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction('state', 'readwrite')
        for (const [k, v] of Object.entries(idb)) tx.objectStore('state').put(v, k)
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onerror = () => reject(tx.error)
      }
    })
  }, { local: data.local ?? {}, idb: data.idb ?? {} })
}

/** Everything in localStorage and the planner database on the page's origin. */
export async function readAll(page: Page): Promise<Stored> {
  return page.evaluate(async () => {
    const local: Record<string, string> = {}
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!
      local[k] = localStorage.getItem(k)!
    }
    const idb = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const req = indexedDB.open('schedule-planner', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('state')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        const out: Record<string, unknown> = {}
        const tx = db.transaction('state', 'readonly')
        const cur = tx.objectStore('state').openCursor()
        cur.onsuccess = () => {
          const c = cur.result
          if (!c) return
          out[String(c.key)] = c.value
          c.continue()
        }
        tx.oncomplete = () => { db.close(); resolve(out) }
        tx.onerror = () => reject(tx.error)
      }
    })
    return { local, idb }
  })
}

export function withoutKey(local: Record<string, string>, key: string): Record<string, string> {
  const copy = { ...local }
  delete copy[key]
  return copy
}

/** Click "Move my planner" and wait for the receiver window to finish. */
export async function moveAndLand(page: Page, expectedUrl: string): Promise<void> {
  const popupPromise = page.waitForEvent('popup')
  await page.getByTestId('move-button').click()
  const popup = await popupPromise
  await page.waitForURL(expectedUrl)
  // The receiver closes itself once the bridge confirms the receipt.
  await expect.poll(() => popup.isClosed()).toBe(true)
}
