import { test, expect } from '@playwright/test'
import {
  MOVED_IN,
  MOVED_OUT,
  NEW,
  NEW_BLANK,
  WRONG_ORIGIN_PAGE,
  NOTICE,
  OLD,
  OLD_BLANK,
  V1,
  V2,
  moveAndLand,
  planner,
  readAll,
  seed,
  setOldSite,
  withoutKey,
} from './helpers'

// Every test gets a fresh browser context, so both origins start empty.
test.beforeEach(async ({ request }) => {
  await setOldSite(request, 'bridge')
})

const recoveryCopies = (local: Record<string, string>) =>
  Object.entries(local).filter(([k]) => k.startsWith(`${V2}-recovery-`) && k.includes('-moved-'))

test('a visitor with no saved data goes straight to the same page at the permanent address', async ({ page }) => {
  await page.goto(`${OLD}some/deep/link?view=month&year=2027#day-2027-01-04`)
  await page.waitForURL(`${NEW}some/deep/link?view=month&year=2027#day-2027-01-04`)
  await expect(page.getByTestId('move-button')).toHaveCount(0)
})

test('moves a planner from both stores, lands on the same page, and leaves the old data untouched', async ({ page }) => {
  const localCopy = planner(200, 'Newest in localStorage')
  const idbCopy = planner(100, 'Older in IndexedDB')
  await page.goto(OLD_BLANK)
  await seed(page, {
    local: {
      [V2]: JSON.stringify(localCopy),
      'schedule-planner-v2-initialized': 'true',
      [V1]: JSON.stringify(planner(50, 'Legacy original', 2, 20, 1)),
      'schedule-planner-changelog-seen': 'cl-42',
      'schedule-planner-last-export': '2026-11-01T00:00:00.000Z',
      [`${V2}-recovery-1-abc`]: '{"damaged":true}',
      'some-other-site-key': 'must not travel',
    },
    idb: { 'app-state-v2': idbCopy, 'schema-v2-initialized': true, 'app-state-v2-recovery-1-x': { damaged: true } },
  })
  const before = await readAll(page)

  await page.goto(`${OLD}?view=month#day-2027-01-04`)
  await expect(page.getByTestId('move-button')).toBeVisible()
  await moveAndLand(page, `${NEW}?view=month#day-2027-01-04`)

  // The app at the permanent address opens straight onto the moved planner.
  await expect(page.getByLabel(/Available now:/)).toBeVisible()
  const after = await readAll(page)
  expect(JSON.parse(after.local[V2]).profile.displayName).toBe('Newest in localStorage')
  expect((after.idb['app-state-v2'] as { profile: { displayName: string } }).profile.displayName).toBe('Newest in localStorage')
  expect(after.local['schedule-planner-changelog-seen']).toBe('cl-42')
  expect(after.local['schedule-planner-last-export']).toBe('2026-11-01T00:00:00.000Z')
  expect(after.local[`${V2}-recovery-1-abc`]).toBe('{"damaged":true}')
  expect(after.idb['app-state-v2-recovery-1-x']).toEqual({ damaged: true })
  expect(after.local['some-other-site-key']).toBeUndefined()
  expect(JSON.parse(after.local[MOVED_IN])).toHaveLength(1)
  expect(Object.keys(after.idb).filter((k) => k.startsWith('moved-snapshot-'))).toHaveLength(1)
  expect(recoveryCopies(after.local)).toHaveLength(0)

  // The previous address still holds every byte; only the move note was added.
  await page.goto(OLD_BLANK)
  const oldAfter = await readAll(page)
  expect(withoutKey(oldAfter.local, MOVED_OUT)).toEqual(before.local)
  expect(oldAfter.idb).toEqual(before.idb)
  expect(JSON.parse(oldAfter.local[MOVED_OUT]).outcome).toBe('moved')
})

test('returning to the previous address later goes straight through without moving twice', async ({ page }) => {
  await page.goto(OLD_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(300, 'Returning user')) } })
  await page.goto(OLD)
  await moveAndLand(page, NEW)

  await page.goto(`${OLD}?from=old-bookmark`)
  await page.waitForURL(`${NEW}?from=old-bookmark`)
  await page.goto(NEW_BLANK)
  const after = await readAll(page)
  expect(JSON.parse(after.local[MOVED_IN])).toHaveLength(1)
  expect(recoveryCopies(after.local)).toHaveLength(0)
  expect(JSON.parse(after.local[V2]).profile.displayName).toBe('Returning user')
})

test('a planner saved only by an older app version is moved and upgraded', async ({ page }) => {
  await page.goto(OLD_BLANK)
  await seed(page, {
    local: { 'leave-lens-state-v1': JSON.stringify(planner(10, 'Oldest key', 2, 20, 1)) },
    idb: { 'app-state': planner(20, 'Legacy IndexedDB', 2, 20, 1) },
  })
  await page.goto(OLD)
  await moveAndLand(page, NEW)
  await expect(page.getByLabel(/Available now:/)).toBeVisible()
  const after = await readAll(page)
  const live = JSON.parse(after.local[V2])
  expect(live.profile.displayName).toBe('Legacy IndexedDB')
  expect(live.version).toBe(2)
  // The legacy originals travel too (inert beside the upgraded copy).
  expect(after.local['leave-lens-state-v1']).toBeDefined()
  expect(after.idb['app-state']).toBeDefined()
})

test('IndexedDB failing at the old address still moves a planner kept in localStorage', async ({ page }) => {
  // The app treats IndexedDB as optional and keeps a full copy in
  // localStorage, so a planner can live there alone while IndexedDB is broken
  // (Safari's lost connection, Chromium's backing-store error, Firefox with
  // IndexedDB disabled). `seed` also creates the database, as the app would.
  await page.goto(OLD_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(700, 'Only in localStorage')) } })
  const oldOrigin = new URL(OLD).origin
  await page.addInitScript((origin) => {
    if (location.origin !== origin) return
    IDBFactory.prototype.open = function () {
      throw new DOMException('Internal error opening backing store', 'UnknownError')
    }
  }, oldOrigin)
  await page.goto(OLD)
  await expect(page.getByTestId('move-button')).toBeVisible()
  await moveAndLand(page, NEW)
  await expect(page.getByLabel(/Available now:/)).toBeVisible()
  const after = await readAll(page)
  expect(JSON.parse(after.local[V2]).profile.displayName).toBe('Only in localStorage')
  expect(JSON.parse(after.local[MOVED_IN])).toHaveLength(1)
})

test('a large planner, far beyond what fits in a URL, moves intact', async ({ page }) => {
  const big = planner(400, 'Large planner', 2000, 600)
  const text = JSON.stringify(big)
  expect(text.length).toBeGreaterThan(1_200_000)
  await page.goto(OLD_BLANK)
  await seed(page, { local: { [V2]: text } })
  await page.goto(OLD)
  await moveAndLand(page, NEW)
  await page.goto(NEW_BLANK)
  const after = await readAll(page)
  const live = JSON.parse(after.local[V2])
  // The app may already have opened and backfilled `kind` (its normal
  // migration) by the time this reads, so compare with that applied.
  const withKind = (list: { kind?: string }[]) => list.map((v) => ({ ...v, kind: v.kind ?? 'planned' }))
  expect(withKind(live.plannedVacations)).toEqual(withKind(big.plannedVacations))
  expect(live.profile.displayName).toBe('Large planner')
  // Byte-exact proof: the receiver's committed copy holds the original string.
  const archives = Object.entries(after.idb).filter(([k]) => k.startsWith('moved-snapshot-'))
  expect(archives).toHaveLength(1)
  expect(JSON.parse(archives[0][1] as string).local[V2]).toBe(text)
})

test('a newer planner already at the permanent address is never overwritten', async ({ page }) => {
  await page.goto(NEW_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(900, 'Newer here')) } })
  await page.goto(OLD_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(100, 'Older arriving')) } })
  await page.goto(OLD)
  await moveAndLand(page, NEW)
  // The user is told once, with the other copy offered as a download.
  await expect(page.getByRole('button', { name: 'Download that copy' })).toBeVisible()
  const after = await readAll(page)
  expect(JSON.parse(after.local[V2]).profile.displayName).toBe('Newer here')
  const copies = recoveryCopies(after.local)
  expect(copies).toHaveLength(1)
  expect(JSON.parse(copies[0][1]).profile.displayName).toBe('Older arriving')
  expect(after.local[NOTICE]).toBeUndefined() // shown once, then cleared
})

test('an older planner at the permanent address is replaced and kept as a copy', async ({ page }) => {
  await page.goto(NEW_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(100, 'Older here')) } })
  await page.goto(OLD_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(900, 'Newer arriving')) } })
  await page.goto(OLD)
  await moveAndLand(page, NEW)
  await page.goto(NEW_BLANK)
  const after = await readAll(page)
  expect(JSON.parse(after.local[V2]).profile.displayName).toBe('Newer arriving')
  const copies = recoveryCopies(after.local)
  expect(copies).toHaveLength(1)
  expect(JSON.parse(copies[0][1]).profile.displayName).toBe('Older here')
})

test('near the storage quota the live planner lands first and nothing is lost', async ({ page }) => {
  // Each origin holds about 5.24 million characters of localStorage in all
  // three engines. A 3-million-character supporting entry on each side fits
  // where it was made but not both together at the permanent address.
  const bulk = (tag: string) => tag.padEnd(3_000_000, 'q')
  const hereCopy = `${V2}-recovery-5-here`
  const thereCopy = `${V2}-recovery-9-there`
  await page.goto(NEW_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(100, 'Older here')), [hereCopy]: bulk('here') } })
  await page.goto(OLD_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(900, 'Newer arriving')), [thereCopy]: bulk('there') } })
  await page.goto(OLD)
  await moveAndLand(page, NEW)
  await page.goto(NEW_BLANK)
  const after = await readAll(page)
  expect(JSON.parse(after.local[V2]).profile.displayName).toBe('Newer arriving')
  expect(recoveryCopies(after.local).map(([, v]) => JSON.parse(v).profile.displayName)).toEqual(['Older here'])
  expect(after.local[hereCopy]).toBe(bulk('here'))
  // The entry that did not fit is not dropped: it is in the verbatim copy.
  expect(after.local[thereCopy]).toBeUndefined()
  const archives = Object.entries(after.idb).filter(([k]) => k.startsWith('moved-snapshot-'))
  expect(archives).toHaveLength(1)
  expect(JSON.parse(archives[0][1] as string).local[thereCopy]).toBe(bulk('there'))
})

test('the receipt counts what the permanent address stored, not what the offer claimed', async ({ page }) => {
  await page.goto(OLD_BLANK)
  const payload = JSON.stringify({
    format: 'schedule-planner-move',
    idb: { 'app-state-v2-recovery-1-x': { damaged: true } },
    local: {
      'schedule-planner-changelog-seen': 'cl-1',
      [V2]: JSON.stringify(planner(100, 'Counted')),
    },
    v: 1,
  })
  const ack = await page.evaluate(async ({ newOrigin, payload }) => {
    const bytes = new TextEncoder().encode(payload)
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
    const nonce = 'c'.repeat(32)
    const popup = window.open(`${newOrigin}/migrate.html#nonce=${nonce}`, 'counts', 'popup')!
    return new Promise<unknown>((resolve) => {
      window.addEventListener('message', (e) => {
        if (e.source !== popup || !e.data) return
        if (e.data.type === 'sp-move:ready') {
          // Deliberately wrong counts: an echoing receiver would repeat them.
          popup.postMessage({ type: 'sp-move:offer', nonce, payload, hash, counts: { local: 99, idb: 99 } }, newOrigin)
        } else if (e.data.type === 'sp-move:ack' || e.data.type === 'sp-move:error') {
          popup.postMessage({ type: 'sp-move:done', nonce }, newOrigin)
          resolve(e.data)
        }
      })
    })
  }, { newOrigin: new URL(NEW).origin, payload })
  expect(ack).toMatchObject({ type: 'sp-move:ack', outcome: 'moved', counts: { local: 2, idb: 1 } })
})

test('recovery copies left after a reset at the old address are moved, not left behind', async ({ page }) => {
  const copy = JSON.stringify(planner(400, 'Kept before reset'))
  await page.goto(OLD_BLANK)
  await seed(page, {
    local: { 'schedule-planner-v2-initialized': 'true', [`${V2}-recovery-1-abc`]: copy },
    idb: { 'app-state-v2-recovery-1-x': { damaged: true } },
  })
  await page.goto(OLD)
  await expect(page.getByTestId('move-button')).toBeVisible()
  await moveAndLand(page, NEW)
  await page.goto(NEW_BLANK)
  const after = await readAll(page)
  expect(after.local[`${V2}-recovery-1-abc`]).toBe(copy)
  expect(after.idb['app-state-v2-recovery-1-x']).toEqual({ damaged: true })
  expect(after.local[V2]).toBeUndefined()
  // Offered once: the next visit goes straight through.
  await page.goto(OLD)
  await page.waitForURL(NEW)
})

test('a bridge build served on the permanent address never redirects to itself', async ({ page, context }) => {
  // Serve the bridge build on the permanent origin, as a mistaken deploy would.
  const oldRoot = `${new URL(OLD).origin}/`
  await context.route((url) => url.origin === new URL(NEW).origin && (url.pathname === '/' || url.pathname.startsWith('/schedule-planner/')), async (route) => {
    const url = new URL(route.request().url())
    const from = url.pathname === '/' ? OLD : `${oldRoot}${url.pathname.slice(1)}`
    await route.fulfill({ response: await route.fetch({ url: from }) })
  })
  let navigations = 0
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigations++
  })
  await page.goto(NEW)
  await expect(page.getByTestId('bridge-misplaced')).toBeVisible()
  await page.waitForTimeout(1500)
  expect(page.url()).toBe(NEW)
  expect(navigations).toBe(1)
})

test('an interrupted move can be retried and never touches the old data', async ({ page, context }) => {
  await page.goto(OLD_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(500, 'Interrupted user')) } })
  const before = await readAll(page)

  // The permanent address is unreachable: the moving window can't load.
  await context.route(`${NEW}migrate.html*`, (route) => route.abort())
  await page.goto(OLD)
  const popupPromise = page.waitForEvent('popup')
  await page.getByTestId('move-button').click()
  const popup = await popupPromise
  await popup.close()
  await expect(page.getByTestId('move-status')).toHaveAttribute('data-state', 'error')
  await expect(page.getByTestId('move-status')).toContainText('still saved here')
  expect(page.url()).toContain(OLD)

  // Back online: the same button finishes the move.
  await context.unroute(`${NEW}migrate.html*`)
  await moveAndLand(page, NEW)
  await page.goto(OLD_BLANK)
  const oldAfter = await readAll(page)
  expect(withoutKey(oldAfter.local, MOVED_OUT)).toEqual(before.local)
})

test('a blocked pop-up explains itself and keeps the data', async ({ page }) => {
  await page.goto(OLD_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(500, 'Blocked user')) } })
  await page.addInitScript(() => {
    window.open = () => null
  })
  await page.goto(OLD)
  await page.getByTestId('move-button').click()
  await expect(page.getByTestId('move-status')).toContainText('pop-ups')
  await expect(page.getByTestId('move-backup')).toBeVisible()
})

test('a stale tab of the old app that keeps saving is picked up on the next visit', async ({ page, context, request }) => {
  await page.goto(OLD_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(100, 'Before the switch')) } })
  await setOldSite(request, 'app')
  const stale = await context.newPage()
  await stale.goto(OLD)
  await expect(stale.getByLabel(/Available now:/)).toBeVisible()

  await setOldSite(request, 'bridge')
  await page.goto(OLD)
  await moveAndLand(page, NEW)
  await expect(page.getByLabel(/Available now:/)).toBeVisible()

  // The stale tab saves again after the move (as the old app would), later
  // than anything saved at the permanent address so far.
  await stale.evaluate((state) => {
    localStorage.setItem('schedule-planner-state-v2', JSON.stringify(state))
  }, planner(Date.now() + 60_000, 'Saved by the stale tab'))
  await stale.close()

  await page.goto(OLD)
  await expect(page.getByTestId('move-button')).toBeVisible()
  await moveAndLand(page, NEW)
  await page.goto(NEW_BLANK)
  const after = await readAll(page)
  expect(JSON.parse(after.local[V2]).profile.displayName).toBe('Saved by the stale tab')
  expect(JSON.parse(after.local[MOVED_IN])).toHaveLength(2)
  const copies = recoveryCopies(after.local)
  expect(copies.map(([, v]) => JSON.parse(v).profile.displayName)).toEqual(['Before the switch'])
})

test('data that changes while it is being moved is sent again so the receipt matches', async ({ page }) => {
  await page.goto(OLD_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(100, 'First version')) } })
  const changed = planner(200, 'Changed mid-move')
  // Another tab saving at the worst moment: right as the first receipt lands.
  await page.addInitScript((state) => {
    let done = false
    window.addEventListener('message', (e) => {
      if (!done && e.data && e.data.type === 'sp-move:ack') {
        done = true
        localStorage.setItem('schedule-planner-state-v2', JSON.stringify(state))
      }
    })
  }, changed)
  await page.goto(OLD)
  await moveAndLand(page, NEW)
  await page.goto(NEW_BLANK)
  const after = await readAll(page)
  expect(JSON.parse(after.local[V2]).profile.displayName).toBe('Changed mid-move')
  // The note on the previous address matches what is there now: no re-offer.
  await page.goto(OLD)
  await page.waitForURL(NEW)
})

test('the bridge never runs inside a frame', async ({ page }) => {
  // A neutral host page (pages on the permanent address refuse to frame
  // anything under their own policy).
  await page.setContent(`<iframe name="embedded" src="${OLD}"></iframe>`)
  const frame = page.frameLocator('iframe[name="embedded"]')
  await expect(frame.getByRole('link', { name: 'Open Schedule Planner' })).toBeVisible()
  expect(page.url()).toBe('about:blank')
})

test('the receiver accepts nothing without its opener, its nonce and the exact origin', async ({ page }) => {
  // Opened directly: nothing to do.
  await page.goto(`${NEW}migrate.html#nonce=${'a'.repeat(32)}`)
  await expect(page.getByText('There is nothing to move in this window.')).toBeVisible()
  expect(page.url()).toBe(`${NEW}migrate.html`)

  // Opened by a page of the permanent address itself: its
  // Cross-Origin-Opener-Policy cuts the link, so the receiver has no opener.
  await page.goto(NEW_BLANK)
  const ownPopupPromise = page.waitForEvent('popup')
  await page.evaluate(() => { window.open('/migrate.html#nonce=' + 'c'.repeat(32), 'own', 'popup') })
  const ownPopup = await ownPopupPromise
  await expect(ownPopup.getByText('There is nothing to move in this window.')).toBeVisible()
  await ownPopup.close()

  // Opened by a page on a third origin (no opener policy), which then sends a
  // forged offer: the receiver hears it but ignores it.
  await page.goto(WRONG_ORIGIN_PAGE)
  const popupPromise = page.waitForEvent('popup')
  await page.evaluate((url) => {
    ;(window as unknown as { w: Window | null }).w = window.open(url, 'x', 'popup')
  }, `${NEW}migrate.html#nonce=${'b'.repeat(32)}`)
  const popup = await popupPromise
  await popup.waitForLoadState()
  await page.evaluate(() => {
    const w = (window as unknown as { w: Window }).w
    w.postMessage({
      type: 'sp-move:offer',
      nonce: 'b'.repeat(32),
      payload: '{"format":"schedule-planner-move","idb":{},"local":{"schedule-planner-state-v2":"{}"},"v":1}',
      hash: '0'.repeat(64),
      counts: { local: 1, idb: 0 },
    }, '*')
  })
  await expect(popup.getByTestId('move-status')).toHaveText('Waiting for your planner…')
  await page.goto(NEW_BLANK)
  const after = await readAll(page)
  expect(after.local[V2]).toBeUndefined()
  expect(Object.keys(after.idb).filter((k) => k.startsWith('moved-snapshot-'))).toHaveLength(0)
})
