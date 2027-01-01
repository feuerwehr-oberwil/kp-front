import type { Page } from '@playwright/test'
import { EINSATZ_RAIL, dismissFirstViewGebaeude, expect, login, openApp, rememberIncident, test } from './helpers'

// On a phone a line being drawn has ONE tool row: its options stand in the tool bar's place, on the
// Karte and on a plan (styles/15-mobile · «ONE tool row»), «Fertig» joins once there is something to
// keep, and the tool bar is back when the line is finished or cancelled. jsdom lays nothing out, so
// only a browser sees which bar stands where.
//
// ⚠️ OPT-IN (E2E_WORKFLOWS=1), chromium only: it writes an Einsatz – never against a station in use.
test.skip(!process.env.E2E_WORKFLOWS, 'workflow e2e is opt-in (E2E_WORKFLOWS=1): it opens an Einsatz — run it on a private stack')
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })

let incidentId = ''

test.beforeEach(async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'runs on chromium only')
  await login(page)
  const created = await page.request.post('/api/incidents', { data: { title: 'E2E Werkzeugzeile', lat: 47.523718, lng: 7.570345 } })
  expect(created.status(), 'creating the Einsatz').toBe(201)
  incidentId = (await created.json() as { id: string }).id
  await rememberIncident(page, incidentId)
  await openApp(page, '/')
  await expect(page.locator(EINSATZ_RAIL)).toBeVisible()
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible()
  await dismissFirstViewGebaeude(page)
})

test.afterEach(async ({ page }) => {
  if (incidentId) await page.request.patch(`/api/incidents/${incidentId}`, { data: { is_archived: true } })
  incidentId = ''
})

async function tap(page: Page, x: number, y: number) {
  await page.touchscreen.tap(x, y)
  await page.waitForTimeout(300) // two taps closer together than this read as a double tap
}

/** Draws a Punkte line on the surface whose tool bar is `bar`, and checks the row at every step. */
async function oneRow(page: Page, bar: string) {
  const tools = page.locator(bar), dock = page.locator('.wb-dock')
  const slot = await tools.boundingBox()
  await page.getByRole('button', { name: /^Hinzufügen/ }).first().tap()
  await page.getByRole('button', { name: 'Linie', exact: true }).first().tap()
  await expect(tools, 'the tool bar makes room').toBeHidden()
  expect((await dock.boundingBox())?.y, 'the options stand in the tool bar’s place').toBeCloseTo(slot?.y ?? NaN, 0)

  await dock.getByRole('button', { name: 'Punkte', exact: true }).tap()
  const done = dock.getByRole('button', { name: 'Fertig', exact: true })
  await expect(done, 'nothing to keep yet').toBeHidden()
  await tap(page, 120, 330)
  await expect(done, 'one point is no line').toBeHidden()
  await tap(page, 220, 420)
  await expect(done).toBeVisible()
  const x = async (word: string) => (await dock.getByText(word, { exact: true }).boundingBox())?.x ?? NaN
  expect(await x('Fertig'), '«Fertig» stands after «Info» …').toBeGreaterThan(await x('Info'))
  expect(await x('Abbrechen'), '… beside «Abbrechen»').toBeGreaterThan(await x('Fertig'))
  // the whole row fits: no tile under the sticky «Abbrechen»
  expect(await dock.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await done.tap()
  await expect(dock).toHaveCount(0)
}

test('the Karte has one tool row while a Linie is drawn', async ({ page }) => {
  await oneRow(page, '.tool-rail')
  await page.keyboard.press('Escape') // the finished line is selected, its sheet over the bars
  await expect(page.locator('.tool-rail')).toBeVisible()
})

test('a plan has the same one tool row', async ({ page }) => {
  await page.locator(EINSATZ_RAIL).getByRole('button', { name: /^Pläne/ }).tap()
  await page.getByText('Tafel', { exact: true }).last().tap() // every Einsatz has one
  await expect(page.locator('.whiteboard')).toBeVisible()
  await oneRow(page, '.wb-tools')
  await page.keyboard.press('Escape')
  await expect(page.locator('.wb-tools')).toBeVisible()
})
