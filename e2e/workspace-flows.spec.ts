import type { Page } from '@playwright/test'
import { test, expect, ensureIncidentOpen, expectNoCrash, login } from './helpers'

// Workflow e2e for the workspace split (23.09.2026): the handful of end-to-end paths that cross
// the seams the IncidentWorkspace / Whiteboard extractions cut along — a gesture's one undo
// step, the one timeline across surfaces, the keyboard routing, the one Abschluss confirm, and
// the replay lock. The jsdom suite pins each seam from the inside
// (src/IncidentWorkspace.harness.*.test.tsx, src/components/Whiteboard.test.tsx); this drives the
// built app through them.
//
// ⚠️ OPT-IN (E2E_WORKFLOWS=1), chromium only. Every flow WRITES to the open incident (lines,
// cordons, Flächen — each left in place or taken back by ↶), so it must never run against a
// shared demo (skipped there regardless) or a station in use. Verified green 3× in a row on
// 23.09.2026 against a PRIVATE throwaway stack; to run it the same way:
//   docker run -d --rm --name kp-e2e-db -e POSTGRES_USER=kpfront -e POSTGRES_PASSWORD=kpfront \
//     -e POSTGRES_DB=kpfront -p 5442:5432 postgres:16 -c fsync=off
//   cd backend && export DATABASE_URL=postgresql+asyncpg://kpfront:kpfront@localhost:5442/kpfront \
//     SECRET_KEY=<any 32+ chars> MEDIA_STORAGE_DIR=/tmp/kp-e2e-storage COOKIE_SECURE=false
//   uv run alembic upgrade head && uv run uvicorn app.main:app --port 8095   # seeds «fu», PIN 000000
//   VITE_API_PROXY=http://localhost:8095 pnpm dev --port 5195 --strictPort
//   E2E_WORKFLOWS=1 E2E_BASE_URL=http://localhost:5195 pnpm test:e2e e2e/workspace-flows.spec.ts --project chromium
// The backend also serves a `pnpm build` from ../dist, so E2E_BASE_URL=http://localhost:8095 runs
// the same flows (and smoke.spec, whose offline case needs the service worker a dev server does
// not register) against the built app. Then stop both processes and `docker stop kp-e2e-db`.
// CI enables the flag against its disposable image container. Local runs remain opt-in so
// pointing the suite at a shared deployment cannot accidentally run these mutations.

test.skip(!process.env.E2E_WORKFLOWS, 'workflow e2e is opt-in (E2E_WORKFLOWS=1): it writes to the open incident — run it on a private stack')

// `page.route` does not see every request of a page the service worker controls: the stand-in answer
// is then skipped and the real server answers. No flow here needs the worker.
test.use({ serviceWorkers: 'block' })

test.beforeEach(async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'workflow e2e runs on chromium only')
  const config = await page.request.get('/api/config')
  test.skip(config.ok() && (await config.json()).identity?.demoMode === true, 'mutates the incident — never against a shared demo')
  await login(page)
  await ensureIncidentOpen(page)
})

const undoBtn = (page: Page) => page.locator('.tb-act-history').first()
const redoBtn = (page: Page) => page.locator('.tb-act-history').nth(1)
const surface = (page: Page) => page.locator('.app')

/** a freehand Linie across the middle of the Karte (the line tool starts in Freihand) */
async function drawMapLine(page: Page) {
  await page.getByRole('button', { name: 'Karte', exact: true }).click()
  const canvas = page.locator('canvas.maplibregl-canvas').first()
  await expect(canvas).toBeVisible()
  // the timeline lives in the page session: a fresh load starts with nothing to take back, so
  // every ↶ state asserted after this is the flow's own
  await expect(undoBtn(page)).toBeDisabled()
  await page.keyboard.press('l')
  const box = (await canvas.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x - 120, y)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) await page.mouse.move(x - 120 + i * 20, y + (i % 2) * 6)
  await page.mouse.up()
}

test('F1 · Karte: a drawn Linie is one step on the header pair — ↶ takes it, ↷ gives it back', async ({ page }) => {
  await drawMapLine(page)
  await expect(undoBtn(page)).toBeEnabled()
  await undoBtn(page).click()
  // exactly ONE step: after it, nothing is left to take back
  await expect(undoBtn(page)).toBeDisabled()
  await expect(redoBtn(page)).toBeEnabled()
  await redoBtn(page).click()
  await expect(undoBtn(page)).toBeEnabled()
  await expect(redoBtn(page)).toBeDisabled()
  await expectNoCrash(page, 'Karte after ↶↷')
})

test('F2 · Tafel: a Fläche from three taps, saved when it is left open, is one ↶', async ({ page }) => {
  await page.getByRole('button', { name: 'Tafel', exact: true }).click()
  const board = page.locator('.whiteboard').first()
  await expect(board).toBeVisible()
  await expect(undoBtn(page)).toBeDisabled()
  await page.getByRole('button', { name: 'Fläche', exact: true }).click()
  const ink = page.locator('.wb-ink').first()
  const box = (await ink.boundingBox())!
  for (const [fx, fy] of [[0.3, 0.3], [0.7, 0.3], [0.5, 0.7]]) {
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy)
    await page.waitForTimeout(400) // apart in time, like a person's taps
  }
  // three vertex grips on the draft; leaving it asks, and «Speichern» commits it (27.10.2026)
  await expect(page.getByRole('button', { name: 'Eckpunkt ziehen – gedrückt halten entfernt ihn' })).toHaveCount(3)
  await page.getByRole('button', { name: 'Auswahl', exact: true }).click()
  const ask = page.getByRole('alertdialog')
  await expect(ask.getByText('Fläche noch offen')).toBeVisible()
  await ask.getByRole('button', { name: 'Speichern', exact: true }).click()
  await expect(undoBtn(page)).toBeEnabled()
  // one ↶ takes the whole Fläche, and it was the only step
  await undoBtn(page).click()
  await expect(undoBtn(page)).toBeDisabled()
  await expectNoCrash(page, 'Tafel')
})

test('F3 · one timeline: ⌘Z takes back the Tafel step first, then the Karte line', async ({ page }) => {
  await drawMapLine(page)
  await page.getByRole('button', { name: 'Tafel', exact: true }).click()
  await expect(page.locator('.whiteboard').first()).toBeVisible()
  await page.getByRole('button', { name: 'Absperrkreis', exact: true }).click()
  const ink = page.locator('.wb-ink').first()
  const box = (await ink.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2) // a tap drops a default cordon
  const rings = page.locator('.wb-ink-svg circle')
  await expect(rings.first()).toBeVisible()
  const before = await rings.count()
  // back on the Karte and home again: the plan's stack lives above the unmounting board
  await page.getByRole('button', { name: 'Karte', exact: true }).click()
  await page.getByRole('button', { name: 'Tafel', exact: true }).click()
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => rings.count()).toBeLessThan(before)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(undoBtn(page)).toBeDisabled()
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(undoBtn(page)).toBeEnabled()
})

test('F4 · keyboard: K / C / A / R switch surfaces; an open Hilfe leaves the keys alone', async ({ page }) => {
  await page.getByRole('button', { name: 'Karte', exact: true }).click()
  for (const [k, m] of [['c', 'checklists'], ['a', 'atemschutz'], ['r', 'rapport'], ['k', 'map']] as const) {
    await page.keyboard.press(k)
    await expect(surface(page)).toHaveClass(new RegExp(`mode-${m}\\b`))
  }
  await page.keyboard.press('?')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('c')
  await expect(surface(page)).toHaveClass(/mode-map\b/)
  await page.keyboard.press('Escape')
})

test('F5 · Abschluss from the Einsatz menu: the confirm names the open points, «Zurück» leaves the Einsatz open', async ({ page }) => {
  await page.locator('.ip-switch-btn').click()
  await page.getByRole('button', { name: 'Einsatz abschliessen' }).click()
  const ask = page.getByRole('alertdialog')
  await expect(ask).toBeVisible()
  await expect(ask).toContainText('Einsatz abschliessen')
  await ask.getByRole('button', { name: 'Zurück', exact: true }).click()
  await expect(ask).toHaveCount(0)
  await expect(page.locator('nav.navrail')).toBeVisible()
  await expect(page.getByText('Einsatz abgeschlossen')).toHaveCount(0)
})

test('closing another Einsatz from the list retries an unreadable crew roster before offering the ordinary close', async ({ page }, testInfo) => {
  const title = `Abschlussübung ${new Date().toISOString().slice(11, 19)}`
  const created = await page.request.post('/api/incidents', { data: { title, is_exercise: true } })
  expect(created.status()).toBe(201)
  const { id } = await created.json()
  try {
    await page.route(`**/api/incidents/${id}/workspace*`, (route) => route.fulfill({ status: 503 }), { times: 1 })
    await page.locator('.ip-switch-btn').click()
    await page.getByRole('button', { name: 'Alle Einsätze', exact: true }).click()
    const list = page.getByRole('dialog', { name: 'Einsätze' })
    await list.getByRole('textbox', { name: 'Einsatz suchen …' }).fill(title)
    await list.getByRole('button', { name: 'Abschliessen', exact: true }).click()
    const ask = page.getByRole('alertdialog')
    await expect(ask).toContainText('Truppstatus unbekannt')
    await expect(ask).toContainText(title)
    const retry = ask.getByRole('button', { name: 'Truppstatus erneut prüfen' })
    await expect(retry).toBeFocused()
    const screenshot = testInfo.outputPath('crew-status.png')
    await ask.screenshot({ path: screenshot })
    await testInfo.attach('Truppstatus unbekannt', { path: screenshot, contentType: 'image/png' })
    await retry.press('Enter')
    await expect(ask).toContainText('Einsatz abschliessen')
    await expect(ask).toContainText(title)
    await ask.getByRole('button', { name: 'Abbrechen', exact: true }).click()
    expect((await (await page.request.get(`/api/incidents/${id}`)).json()).is_archived).toBe(false)
  } finally {
    await page.request.patch(`/api/incidents/${id}`, { data: { is_archived: true } })
  }
})

test('«Zurück» out of a closed Einsatz lands in the one being worked, live again – tapped twice on a slow network too', async ({ page }) => {
  const title = `Alte Übung ${new Date().toISOString().slice(11, 19)}`
  const { id } = await (await page.request.post('/api/incidents', { data: { title, is_exercise: true } })).json()
  await page.request.patch(`/api/incidents/${id}`, { data: { is_archived: true } })
  const card = page.locator('.ip-switch-btn')
  const worked = (await card.innerText()).split('\n')[0]

  await card.click()
  await page.getByRole('button', { name: 'Alle Einsätze', exact: true }).click()
  const list = page.getByRole('dialog', { name: 'Einsätze' })
  await list.getByRole('textbox', { name: 'Einsatz suchen …' }).fill(title)
  await list.getByText(title).click()
  await expect(card).toContainText(title)
  await expect(undoBtn(page)).toHaveCount(0) // read-only

  // the Einsatz being worked is asked for once; its answer waits until the second tap is in
  let asked = 0
  let answer = () => {}
  const waiting = new Promise<void>((resolve) => { answer = resolve })
  await page.route(/\/api\/incidents\/[0-9a-f-]{36}$/, async (route) => {
    if (++asked > 1) return route.abort()
    await waiting
    await route.continue()
  })
  const back = async () => {
    await card.click()
    await page.getByRole('button', { name: 'Zurück', exact: true }).click()
  }
  await back()
  await expect.poll(() => asked).toBe(1)
  await back()
  answer()
  await expect(card).toContainText(worked)
  await expect(undoBtn(page)).toBeVisible()
  await expect(list).toHaveCount(0)
  expect(asked).toBe(1)
})

test('F7 · replay locks the drawing tools and «Zurück zu Live» hands them back', async ({ page }) => {
  await drawMapLine(page) // something for the replay to show
  await page.getByRole('button', { name: 'Verlauf', exact: true }).click()
  await page.getByRole('button', { name: 'Wiedergabe starten' }).click()
  await expect(page.getByText('VERLAUF · WIEDERGABE')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Linie', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Zurück zu Live' }).click()
  await expect(page.getByRole('button', { name: 'Linie', exact: true })).toBeVisible()
})

test('F8 · Meldungen back to back: no pill, never anything over the next «Erfassen»', async ({ page }) => {
  // the perf journeys' finding (05.10.2026): each Meldung stacked another pill, the column grew
  // up from the foot of the screen and on a landscape iPad reached the composer's «Erfassen» —
  // the next tap dismissed a toast instead of filing the entry. Since the toast diet (17.11.2026)
  // a plain Meldung raises no toast at all: the composer closing is the confirmation
  // (useJournalWriters · addJournal).
  await page.setViewportSize({ width: 1024, height: 768 })
  const field = page.getByPlaceholder('Was ist passiert? Meldung, Beobachtung, Entscheid …')
  const erfassen = page.getByRole('button', { name: 'Erfassen', exact: true })
  for (let i = 1; i <= 5; i++) {
    await page.getByRole('button', { name: 'Eintrag', exact: true }).click()
    await field.fill(`E2E Meldung ${i}`)
    // what a raw tap on the centre of «Erfassen» hits right now — not after a wait
    const hitsButton = await erfassen.evaluate((btn) => {
      const b = btn.getBoundingClientRect()
      const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
      return !!hit && (hit === btn || btn.contains(hit))
    })
    expect(hitsButton, `Meldung ${i}: something lies over «Erfassen»`).toBe(true)
    await erfassen.click()
    await expect(field).toBeHidden()
    expect(await page.locator('.toaster .toast').count(), `Meldung ${i}: pills on screen`).toBe(0)
  }
})

test('F9 · split view at 2560: a page opens beside the Karte, the edge moves freely, «Karte» closes the page', async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 })
  const rail = page.locator('.navrail')
  await rail.getByRole('button', { name: 'Karte', exact: true }).click()
  const map = page.locator('.app > .maplibregl-map')
  const mapLeft = () => map.evaluate((el) => Math.round(el.getBoundingClientRect().left))
  const edge = page.getByRole('separator', { name: 'Trennung zwischen Seite und Karte' })
  await expect(edge).toBeHidden()

  await rail.getByRole('button', { name: /^Material/ }).click()
  await expect(edge).toHaveAttribute('aria-valuenow', '1040')
  await expect(surface(page)).toHaveClass(/mode-mittel/)
  await expect(map).toBeVisible()
  expect(await mapLeft()).toBe(1040)

  await page.mouse.move(1040, 700)
  await page.mouse.down()
  await page.mouse.move(1500, 700, { steps: 5 })
  expect(await mapLeft()).toBe(1270) // held at its size, it slides by half the way
  await page.mouse.up()
  await expect(edge).toHaveAttribute('aria-valuenow', '1500')
  expect(await mapLeft()).toBe(1500)
  await edge.press('Enter')
  await expect(edge).toHaveAttribute('aria-valuenow', '1280')

  await rail.getByRole('button', { name: 'Karte', exact: true }).click()
  await expect(edge).toBeHidden()
  await expect(surface(page)).toHaveClass(/mode-map/)
  expect(await mapLeft()).toBe(0)
  await expectNoCrash(page, 'split view')
})
