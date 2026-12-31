import { expect, openApp, test } from './helpers'
import { buildingAlreadyRead, retire, seedIncident, signIn } from './perf/harness'
import { PHONE } from './visual/harness'

test.skip(!process.env.E2E_WORKFLOWS, 'Handovers write an Einsatz on a private stack (E2E_WORKFLOWS=1)')

test('Trupps teilen – only an explicit tap confirms the QR on the open KP tablet', async ({ page, openDevice, baseURL }) => {
  if (!baseURL) throw new Error('The station needs a baseURL')
  const station = page.request
  const config = await station.get('/api/config')
  expect(config.ok()).toBeTruthy()
  test.skip((await config.json()).identity?.demoMode === true, 'Never mutate a shared demo')
  await signIn(station)
  const board = await openDevice('Truppüberwachung')
  const phone = board.context()
  const seeded = await seedIncident(station, 'Übung Dachstock')
  try {
    await board.setViewportSize(PHONE.viewport)
    await buildingAlreadyRead(page.context(), seeded)
    await page.context().addCookies([{
      name: 'kp-front-prefs', url: baseURL,
      value: encodeURIComponent(JSON.stringify({ incidentId: seeded.id, incidentChosenAt: Date.now(), mode: 'atemschutz', modeIncidentId: seeded.id, theme: 'day' })),
    }])
    await openApp(page, '/')
    await page.getByRole('button', { name: /Trupps teilen/ }).first().click({ timeout: 12000 })
    await expect(page.getByText('Link aufheben', { exact: true })).toBeVisible()
    const path = `/api/incidents/${seeded.id}/atemschutz-link`
    const { token } = await (await station.get(path)).json()
    await phone.addCookies([{ name: 'kp-front-prefs', url: baseURL, value: encodeURIComponent(JSON.stringify({ theme: 'day' })) }])
    await board.addInitScript(() => {
      Object.defineProperty(navigator, 'wakeLock', { value: {
        request: async () => { throw new DOMException('Battery saver', 'NotAllowedError') },
      } })
    })
    await openApp(board, `/l/${token}`)
    await expect(board.locator('.az-tafel')).toBeVisible()
    const confirm = board.getByRole('button', { name: 'Ich übernehme' })
    await expect(confirm).toBeVisible()
    await expect(board.getByRole('dialog', { name: 'Du überwachst die Trupps unter Atemschutz' })).toBeVisible()
    await expect(page.getByText('Bestätigung ausstehend')).toBeVisible()
    // without a network the button still leads to the board, and the strip says what is open
    await phone.setOffline(true)
    await confirm.click()
    await expect(board.locator('.ml').getByText('Bestätigung unklar – nochmals versuchen')).toBeVisible()
    await expect(board.getByRole('dialog')).toHaveCount(0)
    const contact = board.getByRole('button', { name: 'Kontakt', exact: true })
    // both stay whole under the strip, on the shortest phone too
    for (const viewport of [{ width: 375, height: 553 }, { width: 390, height: 664 }, PHONE.viewport]) {
      await board.setViewportSize(viewport)
      await expect(contact).toBeInViewport({ ratio: 1 })
      await expect(board.getByRole('button', { name: /^Notfall/ })).toBeInViewport({ ratio: 1 })
    }
    await phone.setOffline(false)
    const saved = board.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes('/workspace/trupps') && r.ok())
    await contact.click()
    await saved
    // a Kontakt takes nothing over
    expect((await (await station.get(path)).json()).confirmed_at).toBeFalsy()
    // Only the phone operator can repeat the tap. Reconnection cannot accept a handover.
    await board.reload()
    await expect(confirm).toBeVisible()
    await expect(page.getByText('Bestätigung ausstehend')).toBeVisible()
    expect((await (await station.get(path)).json()).confirmed_at).toBeFalsy()
    await confirm.click()
    // answered: the question goes, the time stands at the KP, and the phone keeps the note
    await expect(confirm).toHaveCount(0)
    await expect(page.getByText(/Übernahme bestätigt · \d\d:\d\d/)).toBeVisible()
    const note = board.getByRole('note').filter({ hasText: 'Bildschirm offen halten – gesperrt kann der Alarm ausbleiben.' })
    await expect(note).toBeVisible()
    await board.evaluate(() => navigator.serviceWorker.ready.then(() => true))
    await board.waitForFunction(() => !!navigator.serviceWorker.controller)
    await phone.setOffline(true)
    await board.reload()
    await expect(board.getByText('Server nicht erreichbar')).toBeVisible()
    const receipt = board.waitForResponse(r => r.request().method() === 'GET' && r.url().endsWith('/confirmation') && r.ok())
    await phone.setOffline(false)
    // the server's receipt answers the reload; nobody is asked a second time
    expect((await (await receipt).json()).confirmed_at).toBeTruthy()
    await expect(note).toBeVisible()
    await expect(confirm).toHaveCount(0)
  } finally {
    await retire(station, seeded.id)
  }
})
