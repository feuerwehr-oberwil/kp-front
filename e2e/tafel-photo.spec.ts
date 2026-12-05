import type { Page } from '@playwright/test'
import { EINSATZ_RAIL, dismissFirstViewGebaeude, ensureIncidentOpen, expect, login, OFFLINE_FETCH_FAILURE, openApp, rememberIncident, test } from './helpers'

// A Tafel photo page reaches a SECOND device and stays there offline (docs/board-templates.md ·
// «Foto-Seiten»): the device keeps the page's rendition in the worker's `tafel-pages` cache as soon
// as the page arrives (lib/useTafelPhotoCache) – before anybody opens it there. So: device A adds
// the page and puts a Trupp on it; device B only loads the Einsatz, goes offline, reloads, and
// only THEN opens the page. Chromium only: Playwright drives service workers there alone.
// The offline Karte's tile failures are expected (smoke.spec · offline journal entries).
test.use({ expectedClientErrors: [OFFLINE_FETCH_FAILURE] })

const PAGE_IMG = '.whiteboard img[src$="/page"]'

/** a real JPEG for the library pick (the server checks the magic bytes) */
async function jpegOf(page: Page): Promise<Buffer> {
  return Buffer.from(await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 640; c.height = 480
    const g = c.getContext('2d')
    if (!g) throw new Error('no 2d canvas')
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 640, 480)
    g.strokeStyle = '#222222'; g.lineWidth = 8; g.strokeRect(40, 40, 560, 400)
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', 0.85))
    if (!blob) throw new Error('no JPEG')
    return Array.from(new Uint8Array(await blob.arrayBuffer()))
  }))
}

const pictureShown = (page: Page) => page.waitForFunction((sel) => {
  const img = document.querySelector<HTMLImageElement>(sel)
  return !!img && img.complete && img.naturalWidth > 0
}, PAGE_IMG, { timeout: 60_000 })

/** this device's worker is in control: a reload is answered by it */
async function workerInControl(page: Page) {
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  if (!await page.evaluate(() => !!navigator.serviceWorker.controller)) await page.reload()
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
}

test('a photo page added on one device opens offline on another, with its Trupp', async ({ page, browser, browserName, baseURL }) => {
  test.skip(browserName !== 'chromium', 'Offline service-worker automation requires Chromium')
  // two devices, two logins, an upload and its rendition
  test.setTimeout(180_000)
  await login(page)
  const config = await page.request.get('/api/config')
  test.skip((await config.json()).identity?.demoMode === true, 'writes a photo and a Tafel page')
  await ensureIncidentOpen(page)
  await dismissFirstViewGebaeude(page)

  // ── device A: the page, and a Trupp on it ──
  await page.getByRole('button', { name: 'Tafel', exact: true }).click()
  await page.getByRole('button', { name: 'Seite hinzufügen' }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: 'Foto aus der Mediathek' }).click()
  await (await chooser).setFiles({ name: 'fluchtplan.jpg', mimeType: 'image/jpeg', buffer: await jpegOf(page) })
  // a picture without a position asks once per device whether to lend it the device's
  // (lib/devicePosition) – before the row is written, so before the page
  await page.getByRole('button', { name: 'Nicht verwenden', exact: true }).click()
  await pictureShown(page)
  const src = await page.locator(PAGE_IMG).getAttribute('src')
  if (!src) throw new Error('the page shows no rendition')
  const strip = page.getByTestId('tafel-strip')
  const title = (await strip.locator('[aria-pressed="true"]').textContent())?.trim() ?? ''
  expect(title).toMatch(/^Foto/)

  await page.getByRole('button', { name: 'Trupp', exact: true }).click()
  const ink = page.locator('.wb-ink').first()
  const box = await ink.boundingBox()
  if (!box) throw new Error('the board is not laid out')
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  // with Trupps registered the board asks which one; any free one will do
  const which = page.getByRole('dialog', { name: 'Welcher Trupp?' })
  if (await which.isVisible().catch(() => false)) await which.locator('button:not(.ip-x):not([disabled])').first().click()
  const chip = page.locator('.wb-resource-name').first()
  await expect(chip).toBeVisible()
  const trupp = (await chip.textContent())?.trim() ?? ''
  expect(trupp).not.toBe('')
  // the page and the Trupp are on the server before device B loads the Einsatz
  await expect(page.locator('.ip-switch-btn')).toHaveAttribute('data-sync', 'synced', { timeout: 30_000 })

  // ── device B: loads the Einsatz, never opens the page while online ──
  const incidentId = await page.evaluate(() => {
    const raw = document.cookie.split('; ').find((c) => c.startsWith('kp-front-prefs='))?.slice('kp-front-prefs='.length)
    const prefs: unknown = raw ? JSON.parse(decodeURIComponent(raw)) : null
    return prefs && typeof prefs === 'object' && 'incidentId' in prefs && typeof prefs.incidentId === 'string' ? prefs.incidentId : null
  })
  if (!incidentId) throw new Error('device A has no Einsatz in its prefs')
  const other = await browser.newContext({ baseURL })
  const b = await other.newPage()
  try {
    await login(b)
    await rememberIncident(b, incidentId)
    await openApp(b, '/')
    await expect(b.locator(EINSATZ_RAIL)).toBeVisible()
    await workerInControl(b)
    await expect(b.locator(EINSATZ_RAIL)).toBeVisible()
    // the rendition is in the worker's cache before anybody opens the page here
    await expect.poll(() => b.evaluate(async (url) => !!(await (await caches.open('tafel-pages')).match(url)), src), { timeout: 60_000 }).toBe(true)

    await other.setOffline(true)
    await b.reload({ waitUntil: 'domcontentloaded' })
    await expect(b.locator(EINSATZ_RAIL)).toBeVisible()
    await dismissFirstViewGebaeude(b)
    await b.getByRole('button', { name: 'Tafel', exact: true }).click()
    await b.getByTestId('tafel-strip').getByRole('button', { name: title, exact: true }).click()
    await pictureShown(b)
    // the chip as this device draws it – by its name, whatever its look
    await expect(b.locator('.whiteboard').getByText(trupp, { exact: true })).toBeVisible()
  } finally {
    await other.setOffline(false)
    await other.close()
  }
})
