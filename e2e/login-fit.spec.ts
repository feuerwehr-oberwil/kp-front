import { test, expect } from './helpers'

// The login card on small screens (owner, 22.12.2026: «some people might have small phones and do
// it on their browser»): every key stands on the screen without a scroll, also the line after a
// wrong PIN, and the card keeps its top edge and its height over all steps – loading, the names,
// the keys, a wrong PIN. `--pin-step` in 12-login.css is a sum of the PIN step's parts; a part that
// grows without it shows here.

const ROSTER = [
  { id: 'v1', display_name: 'Führungs\u00ADunterstützung', color: '#2f6fb5', role: 'editor' },
  { id: 'v2', display_name: 'Einsatzleiter', color: '#c4161c', role: 'el' },
]
/** What a phone's browser leaves of the screen under its address bar, upright and on its side, a
 *  low window on a computer, and a screen with room to spare. */
const SCREENS = [[320, 454], [320, 568], [375, 553], [390, 664], [390, 844], [460, 320], [568, 280], [568, 300], [667, 331], [844, 340], [1180, 600]] as const

for (const [width, height] of SCREENS) {
  test.describe(() => {
    const phone = width < 1000
    test.use({ viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' })

    test(`the login stands still and fits ${width} × ${height} in every step`, async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'a layout check')
      let answer = () => {}
      const asked = new Promise<void>((resolve) => { answer = resolve })
      await page.route('**/api/auth/roster', async (route) => { await asked; await route.fulfill({ json: ROSTER }) })
      await page.route('**/api/auth/login', (route) => route.fulfill({ status: 401, json: { detail: 'Falsche PIN' } }))
      const card = page.locator('.login-card')
      /** the card's box, and how far the screen has to scroll to show all of it */
      const measure = async () => ({
        card: await card.boundingBox(),
        hidden: await page.locator('.login-gate').evaluate((el) => el.scrollHeight - el.clientHeight),
      })

      await page.goto('/')
      await page.locator('.login-gate .login-state').waitFor()
      await card.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      const loading = await measure()
      expect(loading.hidden).toBe(0)

      answer()
      await page.locator('.roster-tile').first().waitFor()
      expect(await measure()).toEqual(loading)

      await page.locator('.roster-tile').first().click()
      await page.locator('.pin-grid').waitFor()
      expect(await measure()).toEqual(loading)

      for (const digit of '123456') await page.getByRole('button', { name: digit, exact: true }).click()
      await page.getByRole('button', { name: 'Anmelden' }).click()
      await expect(page.locator('.pin-note')).toBeInViewport({ ratio: 1 })
      expect(await measure()).toEqual(loading)
    })
  })
}
