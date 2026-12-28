import type { Page } from '@playwright/test'
import { test, expect, openApp } from './helpers'

// Regression guard for a stacking-order bug that made EVERY row action in the admin
// unreachable (shipped in v0.6.0): the kebab (⋮) menu opened, Base UI portalled its popup to
// <body>, and the popup painted BEHIND the admin shell (`.adm` is position:fixed, z-index:100).
// Nothing was visible and nothing was clickable — Bearbeiten, Rolle ändern, Deaktivieren and
// PIN zurücksetzen were all dead on «Logins» and on «Personal».
//
// A screenshot cannot catch this and neither can jsdom (it has no compositor), so the check is
// the one that found it: open the menu, then ask the browser what is ACTUALLY on top at the
// popup's centre. If it is anything but the popup itself, the menu is unclickable.
//
// Runs against the same live stack as the smoke (see playwright.config.ts) and needs the
// deployment's admin secret, since the admin is gated on it alone.
const ADMIN_SECRET = process.env.E2E_ADMIN_SECRET

/** Opens the Verwaltung with the deployment ADMIN_SECRET (no kiosk login needed). */
async function signIn(page: Page) {
  await openApp(page, '/admin')
  await page.locator('#adm-secret').fill(ADMIN_SECRET ?? '')
  await page.locator('form.adm-denied-card button[type=submit]').click()
}

test.describe('admin row action menu', () => {
  test.skip(!ADMIN_SECRET, 'set E2E_ADMIN_SECRET to the deployment ADMIN_SECRET to run this')

  test('the row menu is on top and its actions fire', async ({ page }) => {
    await signIn(page)
    await expect(page.locator('.adm')).toBeVisible()

    await page.getByRole('link', { name: 'Leute' }).click()
    await page.getByRole('link', { name: 'Logins' }).click()
    await expect(page).toHaveURL(/\/admin\/leute\/mitglieder$/)
    // Deep links must boot the admin gate and page after a real network reload too.
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Logins' })).toBeVisible()
    const kebab = page.locator('.adm-menu-btn').first()
    await expect(kebab, 'seeded members should render at least one row').toBeVisible()
    await kebab.click()

    const popup = page.locator('.adm-menu-list')
    await expect(popup).toBeVisible()

    // The actual defect: hit-testing. `toBeVisible()` stays true for a popup that is painted
    // under an opaque surface, so ask who owns the pixel at the popup's centre.
    const onTop = await popup.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return { inside: !!hit && el.contains(hit), hit: hit ? `${hit.tagName}.${hit.className}` : 'null' }
    })
    expect(onTop.inside, `the open menu is covered by ${onTop.hit} — it paints behind the admin shell`).toBe(true)

    // …and a row action really fires (Playwright's own hit-target check re-proves the above).
    await page.getByRole('menuitem', { name: 'Bearbeiten' }).click()
    await expect(page.locator('.adm-members-editbox')).toBeVisible()
  })

  // The card around it cut the open list off, so «Lesen und ändern» could not be picked (28.12.).
  test('the access list of a new agent key is reachable in the last row of its card', async ({ page }) => {
    await signIn(page)
    await page.getByRole('link', { name: 'Verbindungen' }).click()

    const name = `e2e ${Date.now()}`
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
    const access = page.getByRole('button', { name: 'Zugriff' })
    await access.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await access.click()
    const change = page.getByRole('option', { name: 'Lesen und ändern' })
    // before the click: Playwright scrolls a clipped option into view, a person cannot
    const reachable = await change.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    })
    expect(reachable, 'the open list is cut off').toBe(true)
    await change.click()
    await page.getByRole('button', { name: 'Schlüssel erstellen' }).click()

    await expect(page.getByText('Schlüssel erstellt', { exact: true })).toBeVisible()
    await expect(page.locator('.job-row', { hasText: name })).toContainText('Lesen und ändern')
  })
})
