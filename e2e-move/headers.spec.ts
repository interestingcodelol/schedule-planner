import { test, expect, type BrowserContext } from '@playwright/test'
import { NEW, OLD, OLD_BLANK, V2, moveAndLand, planner, seed, setOldSite } from './helpers'

// The permanent address's stand-in serves the built _headers file (see
// serve.mjs), and the bridge build carries its own <meta> policy, so these
// runs use the production policies on both sides.

/** Record every CSP violation on every page of the context, including pages
 *  that navigate away before the test can look at them. */
async function watchViolations(context: BrowserContext): Promise<string[]> {
  const seen: string[] = []
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      console.error(`__csp ${e.violatedDirective} ${e.blockedURI} at ${location.href}`)
    })
  })
  const listen = (page: import('@playwright/test').Page) =>
    page.on('console', (m) => {
      if (m.text().startsWith('__csp ')) seen.push(m.text())
    })
  context.pages().forEach(listen)
  context.on('page', listen)
  return seen
}

test.beforeEach(async ({ request }) => {
  await setOldSite(request, 'bridge')
})

test('the permanent address sends the hardening headers, with the receiver kept linkable', async ({
  request,
}) => {
  const app = await request.get(NEW)
  expect(app.headers()['cross-origin-opener-policy']).toBe('same-origin')
  expect(app.headers()['content-security-policy']).toContain("script-src 'self'")
  expect(app.headers()['cache-control']).toBe('no-cache')
  const receiver = await request.get(`${NEW}migrate.html`)
  expect(receiver.headers()['cross-origin-opener-policy']).toBe('unsafe-none')
  expect(receiver.headers()['x-frame-options']).toBe('DENY')
  const html = await app.text()
  const script = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1]
  expect(script).toBeTruthy()
  expect((await request.get(`${NEW}${script!.slice(1)}`)).headers()['cache-control']).toBe(
    'public, max-age=31536000, immutable',
  )
})

test('the receiver page is styled under its hashed policy and reports no violation', async ({
  page,
  context,
}) => {
  const violations = await watchViolations(context)
  await page.goto(`${NEW}migrate.html`)
  await expect(page.getByText('There is nothing to move in this window.')).toBeVisible()
  // The card's inline <style> applied: the policy accepted its hash.
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    'rgb(11, 17, 32)',
  )
  expect(violations).toEqual([])
})

test('a full move and the planner that opens afterwards run with no policy violation on either address', async ({
  page,
  context,
}) => {
  const violations = await watchViolations(context)
  await page.goto(OLD_BLANK)
  await seed(page, { local: { [V2]: JSON.stringify(planner(400, 'Policy check')) } })
  await page.goto(OLD)
  await expect(page.getByTestId('move-button')).toBeVisible()
  // The bridge's own policy is in force: its styled card proves the hash.
  expect(
    await page.evaluate(() =>
      document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'),
    ),
  ).toContain("connect-src 'none'")
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    'rgb(11, 17, 32)',
  )
  await moveAndLand(page, NEW)
  await expect(page.getByLabel(/Available now:/)).toBeVisible()
  // Settings is loaded on demand: its chunk must load under the policy too.
  await page.getByRole('button', { name: 'Open settings' }).click()
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  expect(violations).toEqual([])
})
