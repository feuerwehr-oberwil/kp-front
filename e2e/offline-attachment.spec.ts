import { randomUUID } from 'node:crypto'
import { dismissFirstViewGebaeude, expect, OFFLINE_FETCH_FAILURE, openApp, test } from './helpers'
import { isolateFromOutside, retire, signIn } from './perf/harness'
import { PHONE } from './visual/harness'

// Lose the reply after the real server commits. A fresh page must reuse the receipt and keep
// both original files readable, even though the device never saw the first success.
test.skip(!process.env.E2E_WORKFLOWS, 'Creates an Übung on a disposable stack (E2E_WORKFLOWS=1)')
test.use({ expectedClientErrors: [OFFLINE_FETCH_FAILURE], viewport: PHONE.viewport })

test('an offline Übung survives a lost Beilage reply as one PDF and one ZIP', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('The station needs a baseURL')
  const station = page.request
  const config = await station.get('/api/config')
  expect(config.ok()).toBeTruthy()
  test.skip((await config.json()).identity?.demoMode === true, 'Never mutate a shared demo')
  await signIn(station)
  await isolateFromOutside(context, baseURL, [])
  await context.addCookies([{
    name: 'kp-front-prefs', url: baseURL, value: encodeURIComponent(JSON.stringify({ deviceNameAsked: true })),
  }])

  const id = randomUUID()
  const address = `E2E-Übungsweg ${id.slice(0, 8)}`
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  try {
    await openApp(page, '/karte')
    await page.locator('[data-karte-menu]').click()
    await button('Einsatz eröffnen').click()
    await button('Übung').click()
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    await context.setOffline(true)
    await page.locator('[aria-labelledby=einsatz-address-label]').fill(address)
    await page.getByPlaceholder('z. B. Gebäudebrand Schulhaus').fill('Brand Dachstock')
    await button('Übung eröffnen').click()

    await button('Eintrag').click()
    const sheet = page.locator('.journal-composer')
    await sheet.getByRole('textbox').fill('Hydrant 12 beim Eingang')
    await sheet.locator('input[type=file]:not([capture])').setInputFiles({
      name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF'),
    })
    await expect(sheet.locator('.jc-file')).toBeVisible()
    await button('Erfassen').click()
    await expect(sheet).toBeHidden()

    // Only the browser is offline. The KP records the same exercise independently.
    const created = await station.post('/api/incidents', { data: { id, title: 'Brand im Dach', address, is_exercise: true } })
    expect(created.ok()).toBeTruthy()
    await context.setOffline(false)
    await button('Zuordnung prüfen').click()
    await expect(page.locator('.ip-switch-btn').first()).toHaveAccessibleName(/Brand im Dach/)
    await dismissFirstViewGebaeude(page)
    await button('Klären').click()

    let receipt: unknown
    await page.route('**/offline-attachment', async (route) => {
      const committed = await route.fetch()
      expect(committed.status()).toBe(201)
      receipt = await committed.json()
      await route.fulfill({ status: 504, json: { detail: 'lost reply' } })
    }, { times: 1 })
    await button('Original als Beilage sichern').click()
    await expect(button('Beilage erneut senden')).toBeVisible()
    expect(receipt).toMatchObject({ incident_id: id })
    const originals = async () => {
      const journal = await station.get(`/api/incidents/${id}/journal`)
      expect(journal.ok()).toBeTruthy()
      return (await journal.json()).entries.filter((entry: { row: { files?: unknown[] } }) => entry.row.files?.length)
    }
    const filed = await originals()
    expect(filed).toHaveLength(1)

    await page.reload()
    await button('Klären').click()
    const retry = page.waitForResponse('**/offline-attachment')
    await button('Beilage erneut senden').click()
    const response = await retry
    expect(response.status()).toBe(201)
    expect(await response.json()).toEqual(receipt)
    expect(await originals()).toEqual(filed)
    await expect(button('Klären')).toHaveCount(0)

    await page.reload()
    await button('Verlauf').click()
    const files = page.locator('.jr-file')
    await expect(files).toHaveCount(2)
    const signatures = []
    for (const link of await files.all()) {
      const url = await link.getAttribute('href')
      if (!url?.startsWith('/api/media/')) throw new Error('Missing original on the server')
      const file = await station.get(url)
      expect(file.ok()).toBeTruthy()
      signatures.push((await file.body()).subarray(0, 4).toString('ascii'))
    }
    expect(signatures).toEqual(['%PDF', 'PK\x03\x04'])
  } finally {
    await context.setOffline(false)
    await retire(station, id)
  }
})
