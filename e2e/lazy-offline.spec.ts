import { test, expect, login, ensureIncidentOpen, OFFLINE_FETCH_FAILURE } from './helpers'

// The workspace's lazy views (src/workspace/lazySurfaces) open OFFLINE: their chunks come out of
// the service worker's precache, never the network. The record surfaces, the Hilfe and the
// Wiedergabe are opened for real after an offline reload; the Durchhören player needs a recording
// to open, so its chunk and every chunk it imports are checked in the worker's precache (Cache
// Storage, not the HTTP cache), and the chunk is fetched offline. Chromium only: Playwright drives
// service workers there alone.
// The offline Karte's tile failures are expected (smoke.spec · offline journal entries).
test.use({ expectedClientErrors: [OFFLINE_FETCH_FAILURE] })

test('the lazy views open offline, and the Durchhören chunk answers from the precache', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Offline service-worker automation requires Chromium')
  await login(page)
  const config = await page.request.get('/api/config')
  test.skip((await config.json()).identity?.demoMode === true, 'writes two Verlauf rows')
  await ensureIncidentOpen(page)
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  const sw = await (await page.request.get('/sw.js')).text()
  const precached = (name: string) => sw.match(new RegExp(`assets/${name}-[\\w-]+\\.js`))?.[0]
  const player = precached('AudioPlayerSheet')
  expect(precached('ReplayBar'), 'the Wiedergabe chunk is precached').toBeTruthy()
  expect(player, 'the Durchhören chunk is precached').toBeTruthy()

  // two moments: the Verlauf's time strip, where «Wiedergabe starten» stands, needs both
  const field = page.getByPlaceholder('Was ist passiert? Meldung, Beobachtung, Entscheid …')
  const entries = [1, 2].map((n) => `E2E lazy offline ${n} ${Date.now()}`)
  for (const text of entries) {
    await page.getByRole('button', { name: 'Eintrag', exact: true }).click()
    await field.fill(text)
    await page.getByRole('button', { name: 'Erfassen', exact: true }).click()
    await expect(field, 'the composer closes once the row is filed').toBeHidden()
  }

  await context.setOffline(true)
  try {
    await page.reload({ waitUntil: 'domcontentloaded' })
    const rail = page.locator('nav.navrail')
    await expect(rail).toBeVisible()
    await rail.getByRole('button', { name: 'Checkliste', exact: true }).click()
    await expect(page.locator('[class*="cl-surface"]')).toBeVisible()
    for (const name of ['Anwesenheit', 'Material']) {
      await rail.getByRole('button', { name, exact: true }).click()
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    }
    await page.keyboard.press('?')
    await expect(page.getByRole('dialog', { name: 'Was kann KP Front?' })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Verlauf', exact: true }).click()
    // Older rows may already enable replay. Both freshly filed entries must survive the reload.
    const journal = page.getByRole('dialog', { name: 'Verlauf' })
    for (const text of entries) await expect(journal.getByText(text, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Wiedergabe starten' }).click()
    await expect(page.getByRole('region', { name: 'Verlauf-Wiedergabe' })).toBeVisible()
    const notPrecached = await page.evaluate(async (url) => {
      const hit = await caches.match(`/${url}`)
      if (!hit) return [url]
      const deps = new Set([...(await hit.text()).matchAll(/from\s*"\.\/([^"]+\.js)"/g)].map((m) => `assets/${m[1]}`))
      const out: string[] = []
      for (const d of deps) if (!(await caches.match(`/${d}`))) out.push(d)
      return out
    }, player)
    expect(notPrecached, 'the Durchhören chunk and its imports are precached').toEqual([])
    const ok = await page.evaluate((url) => fetch(`/${url}`).then((r) => r.ok, () => false), player)
    expect(ok, 'the Durchhören chunk answers offline').toBe(true)
  } finally {
    await context.setOffline(false)
  }
})

test.describe(() => {
  // a service worker's requests do not pass page.route
  test.use({ serviceWorkers: 'block' })

  test('a lazy view whose stylesheet failed once gets its layout after all', async ({ page }) => {
    let asked = 0
    await page.route(/assets\/AnwesenheitView-[^/]+\.css/, (route) => (++asked === 1 ? route.abort() : route.continue()))
    await login(page)
    await ensureIncidentOpen(page)
    await expect.poll(() => asked, 'the idle warm-up fails, and the stylesheet asks again').toBe(2)
    await page.locator('nav.navrail').getByRole('button', { name: 'Anwesenheit', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Anwesenheit', exact: true })).toBeVisible()
    expect(await page.evaluate(() => [...document.styleSheets].some((s) => s.href?.includes('AnwesenheitView')))).toBe(true)
  })
})
