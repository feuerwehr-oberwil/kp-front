import { test, expect } from './helpers'

// The login card on small screens (owner, 22.12.2026: «some people might have small phones and do
// it on their browser»): every key stands on the screen without a scroll, also the line after a
// wrong PIN, and the card's top edge stands still from the names to the keys. `--pin-step` in
// 12-login.css is a sum of the PIN step's parts; a part that grows without it shows here.

const ROSTER = [
  { id: 'v1', display_name: 'Führungs\u00ADunterstützung', color: '#2f6fb5', role: 'editor' },
  { id: 'v2', display_name: 'Einsatzleiter', color: '#c4161c', role: 'el' },
]
/** What a phone's browser leaves of the screen under its address bar, upright and on its side, and
 *  a low window on a computer. */
const SCREENS = [[320, 568], [375, 553], [390, 664], [667, 331], [844, 340], [1180, 600]] as const

for (const [width, height] of SCREENS) {
  test(`the login fits ${width} × ${height} in every step`, async ({ browser, baseURL, browserName }) => {
    test.skip(browserName !== 'chromium', 'a layout check')
    const phone = width < 1000
    const context = await browser.newContext({ baseURL, viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' })
    const page = await context.newPage()
    await page.route('**/api/auth/roster', (route) => route.fulfill({ json: ROSTER }))
    await page.route('**/api/auth/login', (route) => route.fulfill({ status: 401, json: { detail: 'Falsche PIN' } }))
    const gate = page.locator('.login-gate')
    /** the card's top edge, and how far the screen has to scroll to show all of it */
    const measure = async () => ({
      top: (await page.locator('.login-card').boundingBox())?.y,
      hidden: await gate.evaluate((el) => el.scrollHeight - el.clientHeight),
    })

    await page.goto('/')
    await page.locator('.roster-tile').first().waitFor()
    await page.locator('.login-card').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const names = await measure()
    expect(names.hidden).toBe(0)

    await page.locator('.roster-tile').first().click()
    await page.locator('.pin-grid').waitFor()
    expect(await measure()).toEqual(names)

    for (const digit of '123456') await page.getByRole('button', { name: digit, exact: true }).click()
    await page.getByRole('button', { name: 'Anmelden' }).click()
    await expect(page.locator('.pin-note')).toBeInViewport({ ratio: 1 })
    expect(await measure()).toEqual(names)
    await context.close()
  })
}
