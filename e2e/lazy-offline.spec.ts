import { test, expect, login, ensureIncidentOpen, OFFLINE_FETCH_FAILURE } from './helpers'

// The workspace's lazy views (src/workspace/lazySurfaces) open OFFLINE: their chunks come out of
// the service worker's precache, never the network. The Wiedergabe is opened for real after an
// offline reload; the Durchhören player needs a recording to open, so its chunk is fetched
// through the worker instead. Chromium only: Playwright drives service workers there alone.
// The offline Karte's tile failures are expected (smoke.spec · offline journal entries).
test.use({ expectedClientErrors: [OFFLINE_FETCH_FAILURE] })

test('the Wiedergabe opens offline, and the Durchhören chunk answers from the precache', async ({ page, context, browserName }) => {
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
  for (const n of [1, 2]) {
    await page.getByRole('button', { name: 'Eintrag', exact: true }).click()
    await page.getByPlaceholder('Was ist passiert? Meldung, Beobachtung, Entscheid …').fill(`E2E lazy offline ${n} ${Date.now()}`)
    await page.getByRole('button', { name: 'Erfassen', exact: true }).click()
  }

  await context.setOffline(true)
  try {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('nav.navrail')).toBeVisible()
    await page.getByRole('button', { name: 'Verlauf', exact: true }).click()
    await page.getByRole('button', { name: 'Wiedergabe starten' }).click()
    await expect(page.getByRole('region', { name: 'Verlauf-Wiedergabe' })).toBeVisible()
    const ok = await page.evaluate((url) => fetch(`/${url}`).then((r) => r.ok, () => false), player)
    expect(ok, 'the Durchhören chunk answers offline').toBe(true)
  } finally {
    await context.setOffline(false)
  }
})
