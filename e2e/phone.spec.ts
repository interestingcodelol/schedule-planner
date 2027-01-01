import { test, expect, type Locator, type Page } from '@playwright/test'
import { defaultPolicy } from '../src/lib/defaultPolicy'
import type { AppState } from '../src/lib/types'

/** What a thumb does on a phone: swipe, slide, tap, type and go back. */

const plan: AppState = {
  profile: {
    displayName: 'Sam', hireDate: '2022-03-14', currentVacationHours: 88, currentSickHours: 24, currentBankHours: 4.75,
    lastPaydayDate: '2027-01-01', lastSyncDate: '2027-01-04', payoutsSettledThrough: '2027-01-04', timezone: 'UTC', backupRemindersDisabled: true,
  },
  policy: { ...defaultPolicy },
  plannedVacations: [
    { id: 'ski', startDate: '2027-02-16', endDate: '2027-02-19', hourSource: 'vacation', note: 'Ski week', locked: false, kind: 'planned' },
    { id: 'pt', startDate: '2027-05-17', endDate: '2027-05-28', hourSource: 'vacation', note: 'Portugal', locked: false, kind: 'planned' },
  ],
  bankHoursLog: [], theme: 'dark', showTour: false, version: 2,
}

test.beforeEach(async ({ page }, info) => {
  test.skip(!/mobile|iphone/.test(info.project.name), 'Phones only')
  await page.clock.install({ time: new Date('2027-01-05T12:00:00Z') })
  await page.addInitScript((state) => {
    if (!localStorage.getItem('schedule-planner-state-v2')) localStorage.setItem('schedule-planner-state-v2', JSON.stringify(state))
    localStorage.setItem('schedule-planner-changelog-seen', '2099-01-01')
  }, plan)
  await page.goto('/')
  await expect(page.getByLabel('Available now: 116.75 hours')).toBeVisible()
})

/** A finger from one point to another. Made by hand, so it is the same in
 *  Chromium and in Safari's engine. */
const drag = (on: Locator, by: { x?: number; y?: number }, ms = 120) =>
  on.evaluate(async (el, { x = 0, y = 0, ms }) => {
    const b = el.getBoundingClientRect()
    const from = { x: b.left + b.width / 2, y: b.top + Math.min(b.height / 2, 24) }
    const send = (type: string, k: number) => {
      const e = new Event(type, { bubbles: true, cancelable: true })
      const touch = { clientX: from.x + x * k, clientY: from.y + y * k, identifier: 1, target: el }
      Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [touch] })
      el.dispatchEvent(e)
    }
    send('touchstart', 0)
    for (let i = 1; i <= 8; i++) {
      await new Promise((r) => setTimeout(r, ms / 8))
      send('touchmove', i / 8)
    }
    send('touchend', 1)
  }, { ...by, ms })

const fits = async (page: Page, what: string) => {
  const wide = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth])
  expect(wide[0], `${what} is wider than the screen`).toBeLessThanOrEqual(wide[1] + 1)
}

test('the calendar turns with a swipe and leaves the page alone otherwise', async ({ page }) => {
  const days = page.locator('.month-days')
  await days.scrollIntoViewIfNeeded()
  // Days of another month and days gone by stay faint, before and after.
  await expect(days.getByLabel(/^January 4, 2027/)).toHaveCSS('opacity', '0.5')
  await expect(days.getByLabel(/^February 1, 2027/)).toHaveCSS('opacity', '0.08')
  await drag(days, { x: -180 })
  await expect(page.getByRole('heading', { name: 'February 2027' })).toBeVisible()
  await expect(days.getByLabel(/^January 31, 2027/)).toHaveCSS('opacity', '0.08')
  await expect(days.getByLabel(/^February 1, 2027/)).toHaveCSS('opacity', '1')
  // What a small day has no room for is said underneath.
  await expect(page.getByText('Feb 12: 4.94 hours paid out')).toBeVisible()
  await expect(page.getByText("Feb 15: Presidents' Day")).toBeVisible()
  await drag(days, { x: 180 })
  await expect(page.getByRole('heading', { name: 'January 2027' })).toBeVisible()
  await drag(days, { y: -160 })
  await expect(page.getByRole('heading', { name: 'January 2027' })).toBeVisible()
  // A swipe never opens a day.
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('every panel comes up from the bottom, fits, and closes by swipe, Done and Back', async ({ page }, info) => {
  const panels: [string, () => Promise<void>][] = [
    ['Upcoming', () => page.getByRole('button', { name: 'View upcoming events' }).click()],
    ['Settings', () => page.getByRole('button', { name: 'Open settings' }).click()],
    ['Plan with chat', () => page.getByRole('button', { name: 'Plan time off with the assistant' }).click()],
    ['Bank hours', () => page.getByRole('button', { name: /^Bank hours/ }).click()],
  ]
  for (const [name, open] of panels) {
    const panel = page.getByRole('dialog', { name, exact: true })
    for (const way of ['swipe', 'Done', 'Back'] as const) {
      await open()
      await expect(panel).toBeVisible()
      await expect(async () => {
        const box = (await panel.boundingBox())!
        expect(Math.round(box.y + box.height)).toBe(page.viewportSize()!.height)
        expect(box.y).toBeGreaterThan(20)
      }).toPass({ timeout: 3000 })
      await fits(page, name)
      if (way === 'swipe') {
        await page.screenshot({ path: info.outputPath(`${name}.png`) })
        await drag(panel.getByRole('heading', { name, exact: true }), { y: 420 })
      } else if (way === 'Done') await panel.getByRole('button', { name: 'Done', exact: true }).click()
      else await page.goBack()
      await expect(panel, `${name}, closed by ${way}`).toHaveCount(0)
      await expect(page.getByLabel('Available now: 116.75 hours')).toBeVisible()
    }
  }
  // Nothing stays locked behind a closed panel.
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('')
})

test('a day is added with two taps and taken back with one', async ({ page }, info) => {
  await page.getByRole('button', { name: /^January 12, 2027/ }).click()
  const day = page.getByRole('dialog', { name: 'Plan time off for January 12' })
  await expect(day.getByText('Yes, you can')).toBeVisible()
  await page.screenshot({ path: info.outputPath('day.png') })
  await day.getByRole('button', { name: 'Add to calendar' }).click()
  await expect(day).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^January 12, 2027.*planned time off/ })).toBeVisible()
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByRole('button', { name: /^January 12, 2027.*planned time off/ })).toHaveCount(0)
})

test('sliding over the hours ahead tells each day, without moving the page', async ({ page }) => {
  const slider = page.getByRole('slider', { name: 'Vacation hours, day by day' })
  await slider.scrollIntoViewIfNeeded()
  const before = await page.evaluate(() => scrollY)
  const told = await slider.evaluate(async (el) => {
    const b = el.getBoundingClientRect()
    const send = (type: string, x: number) =>
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 5, isPrimary: true, clientX: x, clientY: b.top + 60 }))
    send('pointerdown', b.left + 30)
    const seen: string[] = []
    for (let x = 30; x < b.width - 30; x += 12) {
      send('pointermove', b.left + x)
      await new Promise((r) => setTimeout(r, 20))
      seen.push(el.getAttribute('aria-valuetext') ?? '')
    }
    send('pointerup', b.left + b.width - 30)
    return seen
  })
  expect(new Set(told).size).toBeGreaterThan(10)
  expect(told.some((t) => /after Portugal/.test(t))).toBe(true)
  expect(await page.evaluate(() => scrollY)).toBe(before)
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('')
})

test('what you tap is big enough, and no field makes an iPhone zoom', async ({ page }) => {
  const small = (where: Locator) =>
    where.evaluateAll((els) =>
      els.filter((e) => {
        const b = e.getBoundingClientRect()
        return b.width > 0 && b.height > 0 && !e.hasAttribute('disabled') && (b.height < 36 || b.width < 36)
      }).map((e) => `${e.getAttribute('aria-label') || e.textContent?.trim()} ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`))
  const tiny = (where: Locator) =>
    where.evaluateAll((els) => els.filter((e) => e.getClientRects().length && (e as HTMLInputElement).type !== 'checkbox' && parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.outerHTML.slice(0, 120)))
  expect.soft(await small(page.locator('button'))).toEqual([])
  expect.soft(await tiny(page.locator('input, select, textarea'))).toEqual([])
  await page.getByRole('button', { name: 'Open settings' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  for (const tab of await settings.getByRole('tab').all()) {
    await tab.click()
    expect.soft(await small(settings.locator('button')), await tab.textContent() ?? '').toEqual([])
    expect.soft(await tiny(settings.locator('input, select, textarea')), await tab.textContent() ?? '').toEqual([])
    await fits(page, `Settings, ${await tab.textContent()}`)
  }
})

test('it opens without a signal once it was open with one', async ({ page, context }, info) => {
  test.skip(/iphone/.test(info.project.name), 'Offline pages need a real Safari')
  await page.evaluate(() => navigator.serviceWorker.ready)
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).length)).toBeGreaterThan(0)
  const missing: string[] = []
  page.on('requestfailed', (r) => missing.push(r.url()))
  await context.setOffline(true)
  await page.goto('/')
  await expect(page.getByLabel('Available now: 116.75 hours')).toBeVisible()
  expect(missing.filter((u) => u.includes('/assets/'))).toEqual([])
  await context.setOffline(false)
})
