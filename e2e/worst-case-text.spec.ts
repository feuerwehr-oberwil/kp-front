import { readFileSync } from 'node:fs'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { EINSATZ_RAIL, dismissFirstViewGebaeude, expect, login, openApp, rememberIncident, test } from './helpers'

// Worst-case text never runs out of its box (design pass D, 18.11.2026). The other overflow checks
// look at the page's `scrollWidth` with demo names, so a name clipped INSIDE an `overflow: hidden`
// card – «Schönenberger-Vo…» under the clock, a ▸ cut off its chip, a title under the ✕ – passed
// them all. This seeds the longest REALISTIC strings through the API, the same boundary real data
// comes through, and checks at ELEMENT level on a phone (390) and the tablet (1180):
//   - the Trupp card: a crew name wider than its column wraps inside the card and never under the
//     clock; the «bei ‹Host›» chip and the Auftrag · Ziel chip stay in the card, the ▸ in its chip;
//   - the Anwesenheit: «Nachname Vorname» takes two lines before its «…» (one line cut the first name);
//   - the Einsatz menu: a 100-char ALL-CAPS title takes two lines, its Übung tag stays in the row;
//   - the context panel: «Angehörigensammelstelle» wraps at its seams, never under the ✕;
//   - the Tafel's «Erste Führung» on an iPad (768 and 1180): a word and a «Wann» stay on one line.
// Not covered here: the Checkliste runner head (its long title needs a station template) and the
// Rapport's fr/it key column (a locale switch) – both stay with the unit and visual checks.
//
// It opens an Übung of its own and archives it again afterwards. Red on db6e7c4d (before the
// design pass) for the crew line, the docked chip, the Anwesenheit and the launcher.
//
// ⚠️ OPT-IN (E2E_WORKFLOWS=1), chromium only: it writes an Einsatz – never against a station in use.

test.skip(!process.env.E2E_WORKFLOWS, 'workflow e2e is opt-in (E2E_WORKFLOWS=1): it opens an Einsatz — run it on a private stack')

/** The longest values that turn up in the field: Divera's ALL-CAPS Stichwort lines, double names,
 *  a Hydrant described by where it stands. Each is plausible, none is random filler. */
const WORST = {
  title: 'BRAND MEHRFAMILIENHAUS PERSONEN IN NOTLAGE RAUCHENTWICKLUNG TREPPENHAUS DACHGESCHOSS HINTERHAUS 3OG',
  leader: 'Schönenberger-Vonlanthen Jean-Christophe',
  crew: ['Wiśniewska-Kowalczyk Aleksandra', 'Bartholomew-Fitzgerald Maximilian'],
  host: 'Hydrant Hauptstrasse gegenüber Gemeindeverwaltung Oberdorf',
  ziel: 'Dachgeschoss Westflügel, Wohnung 4.12 hinter der Brandschutztür',
  people: ['Schönenberger-Vonlanthen Jean-Christophe', 'Schönenberger-Vonlanthen Anna-Barbara'],
} as const
const CENTER: [number, number] = [7.570345, 47.523718]
/** the chips' `title`s: seed data in copy · atemschutz `dockedAt` («bei «{host}»») and the
 *  Auftrag · Ziel line – what the copy guard (e2eSelectors.test) cannot read as one literal */
const DOCKED_TITLE = `bei «${WORST.host}»`
const AUFTRAG_TITLE = `Löschen · ${WORST.ziel}`

/** An Übung carrying every worst case at once: one Trupp inside with the long crew, Ziel and a
 *  marker docked to an Angehörigensammelstelle named like a real Hydrant spot, two present people
 *  who differ only in their first names. */
async function seed(api: APIRequestContext): Promise<string> {
  const created = await api.post('/api/incidents', { data: { title: WORST.title, is_exercise: true, lat: CENTER[1], lng: CENTER[0] } })
  expect(created.status(), `creating the Übung: ${await created.text()}`).toBe(201)
  const id = (await created.json() as { id: string }).id
  const now = Date.now()
  const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const host = { id: 'wc-host', kind: 'symbol', layer: 'taktisch', coord: CENTER, symbol: 'ZS Angehoerigensammelstelle', label: WORST.host }
  const team = { id: 'wc-team', kind: 'team', layer: 'taktisch', coord: CENTER, label: WORST.leader, truppId: 'wc-tr', dockedTo: host.id }
  const trupp = {
    id: 'wc-tr', no: 1, order: 1, name: WORST.leader, members: [...WORST.crew], auftrag: 'loeschen', ziel: WORST.ziel, funkkanal: 11,
    entryPressureBar: 300, entryTime: iso(8), lastContactTime: iso(1), lastPressureBar: 270, lastPressureTime: iso(1), lowestBar: 270,
    readings: [{ t: iso(8), bar: 300, kind: 'entry' }, { t: iso(1), bar: 270, kind: 'pressure' }], status: 'aktiv', entityId: team.id,
  }
  const attendance = Object.fromEntries(WORST.people.map((name, i) => [`wc-p${i}`, {
    status: 'present', checkedInAt: iso(20), displayNameSnapshot: name, intervals: [{ from: iso(20) }],
  }]))
  const cur = await (await api.get(`/api/incidents/${id}/workspace`)).json() as { workspace?: Record<string, unknown>; workspace_rev?: number }
  const entities = [host, team]
  const workspace = { ...cur.workspace, entities, objects: entities.map((entity) => ({ id: entity.id, entity })), trupps: [trupp], attendance }
  const put = await api.put(`/api/incidents/${id}/workspace`, { data: { workspace, base_rev: cur.workspace_rev ?? 0 } })
  expect(put.ok(), `seeding the workspace: ${put.status()}`).toBe(true)
  return id
}

/** Put the seeded Trupp an HOUR and more under air – the foot's longest time, «1:11:00 h». */
async function goneLong(api: APIRequestContext, id: string, minAgo = 71) {
  const cur = await (await api.get(`/api/incidents/${id}/workspace`)).json() as { workspace: { trupps: { readings: { t: string }[] }[] }; workspace_rev: number }
  const t = new Date(Date.now() - minAgo * 60_000).toISOString()
  const [tr] = cur.workspace.trupps
  const trupps = [{ ...tr, entryTime: t, readings: [{ ...tr.readings[0], t }, ...tr.readings.slice(1)] }]
  const put = await api.put(`/api/incidents/${id}/workspace`, { data: { workspace: { ...cur.workspace, trupps }, base_rev: cur.workspace_rev } })
  expect(put.ok(), `an hour under air: ${put.status()}`).toBe(true)
}

type Box = { x: number; y: number; width: number; height: number }
const inside = (inner: Box, outer: Box) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1
  && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1

async function boxOf(el: Locator, what: string): Promise<Box> {
  const box = await el.boundingBox()
  if (!box) throw new Error(`${what} is not on screen`)
  return box
}

/** Wait until the open Trupp card stands still, before its boxes are read one by one. On a phone
 *  it fades in (Atemschutz.module.css · az-cardOpen, 170ms, a transform) while the list
 *  smooth-scrolls to it (AtemschutzView · `port.scrollTo`): boxes read during that come from
 *  different frames and disagree – a flake under CPU load. Its animations finished, then its box
 *  the same three frames running (at most ~5 s, then the reads report what they see). */
async function settled(card: Locator) {
  await card.evaluate(async (el) => {
    await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined)))
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()))
    const key = () => JSON.stringify(el.getBoundingClientRect())
    for (let i = 0, last = '', same = 0; same < 2 && i < 300; i++) {
      await frame()
      const now = key()
      same = now === last ? same + 1 : 0
      last = now
    }
  })
}

/** Every box of `parts` stands inside `container` – its text clipped by nothing. */
async function expectInside(parts: Locator, container: Locator, what: string) {
  const outer = await boxOf(container, what)
  const n = await parts.count()
  expect(n, `${what}: something to check`).toBeGreaterThan(0)
  for (let i = 0; i < n; i++) {
    const box = await boxOf(parts.nth(i), `${what} ${i + 1}`)
    expect(inside(box, outer), `${what} ${i + 1} stands inside its box: ${JSON.stringify(box)} in ${JSON.stringify(outer)}`).toBe(true)
  }
}

/** The element shows ALL of its text: nothing scrolled out sideways, nor below its last line. */
async function expectWhole(el: Locator, what: string) {
  const m = await el.evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth, sh: e.scrollHeight, ch: e.clientHeight }))
  expect(m.sw, `${what}: no text past its right edge`).toBeLessThanOrEqual(m.cw + 1)
  expect(m.sh, `${what}: no line cut off below`).toBeLessThanOrEqual(m.ch + 1)
}

/** Open the Einsatz the cookie names, and put its first-view Gebäude card away. */
async function openEinsatz(page: Page) {
  await openApp(page, '/')
  await expect(page.locator(EINSATZ_RAIL)).toBeVisible()
  await dismissFirstViewGebaeude(page)
}

/** A clamped name uses BOTH of its lines before its «…» and never runs out sideways – the one-line
 *  ellipsis kept «Schönenberger-Vonl…» and cut the first name, which tells two of them apart. */
async function expectTwoLines(el: Locator, what: string) {
  const m = await el.evaluate((e) => {
    const cs = getComputedStyle(e)
    return { sw: e.scrollWidth, cw: e.clientWidth, sh: e.scrollHeight, ch: e.clientHeight, lh: parseFloat(cs.lineHeight) || 1.2 * parseFloat(cs.fontSize) }
  })
  expect(m.sw, `${what}: no text past its right edge`).toBeLessThanOrEqual(m.cw + 1)
  if (m.sh > m.ch + 1) expect(m.ch, `${what}: two lines before the «…»`).toBeGreaterThanOrEqual(1.8 * m.lh)
}

/** Pick a surface on the rail. On a phone the Anwesenheit sits behind the «Rapport» tile, the
 *  group's door: the first tap in an Einsatz offers the group's pages, later a second tap does. */
async function go(page: Page, name: string) {
  const rail = page.locator(EINSATZ_RAIL)
  const direct = rail.getByRole('button', { name, exact: true })
  if (await direct.isVisible()) return direct.click()
  const group = rail.getByRole('button', { name: /^Rapport(?: ·|$)/ })
  await group.click()
  const heading = page.getByRole('heading', { name, exact: true })
  const row = page.getByRole('dialog').getByRole('option', { name: new RegExp(`^${name}`) })
  if (!(await row.waitFor({ timeout: 3000 }).then(() => true, () => false))) {
    if (await heading.isVisible()) return
    await group.click()
  }
  await row.click()
  await expect(heading).toBeVisible()
}

for (const device of [
  { name: 'phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { name: 'tablet', viewport: { width: 1180, height: 820 }, hasTouch: true },
] as const) {
  test.describe(`worst-case text on the ${device.name}`, () => {
    const { name: _name, ...use } = device
    test.use({ ...use, serviceWorkers: 'block' })
    let incidentId = ''

    test.beforeEach(async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'runs on chromium only')
      const config = await page.request.get('/api/config')
      test.skip(config.ok() && (await config.json()).identity?.demoMode === true, 'opens Einsätze — never against a shared demo')
      await login(page)
      incidentId = await seed(page.request)
      // remembered as the Einsatz picked by hand (lib/prefs), so the open lands in it
      await rememberIncident(page, incidentId)
    })

    test.afterEach(async ({ page }) => {
      if (incidentId) await page.request.patch(`/api/incidents/${incidentId}`, { data: { is_archived: true } })
      incidentId = ''
    })

    if (device.name === 'phone') test('the phone Trupp footer keeps its text legible and the Ziel action fits inside the field', async ({ page }) => {
      await openEinsatz(page)
      await go(page, 'Trupps')
      await page.getByText(WORST.leader, { exact: true }).filter({ visible: true }).first().click()
      const foot = page.locator('[data-az-foot]')
      // The word «drin», the time, and the chevron all use the same ink in either theme.
      const inks = await foot.locator('i, b, svg.chev').evaluateAll((els) => els.map((el) => getComputedStyle(el).color))
      expect(inks.length).toBeGreaterThan(2)
      expect(new Set(inks).size).toBe(1)
      await page.getByRole('button', { name: 'Trupp anmelden', exact: true }).first().click()
      const form = page.getByRole('dialog', { name: 'Trupp anmelden' })
      const ziel = await boxOf(form.getByLabel('Ziel', { exact: true }), 'Ziel')
      const pick = await boxOf(form.getByRole('button', { name: 'Karte', exact: true }), 'Karte')
      expect(Math.abs(ziel.x + ziel.width - pick.x)).toBeLessThanOrEqual(1)
      expect(pick.x + pick.width).toBeLessThanOrEqual(device.viewport.width)
    })

    test(`the Trupp card keeps a long crew, host and Ziel inside it (${device.name})`, async ({ page }) => {
      await openEinsatz(page)
      await go(page, 'Trupps')
      const card = page.locator('[class*="trowCard"]').filter({ hasText: WORST.crew[0] })
      // the phone's closed row shows no crew: open it by its name
      if (!await card.isVisible()) await page.getByText(WORST.leader, { exact: true }).filter({ visible: true }).first().click()
      await expect(card).toBeVisible()
      await settled(card)
      await expectInside(card.locator('[class*="crewName"]'), card, 'a crew name')
      const clock = card.locator('[class*="trowClockVal"]').first()
      if (await clock.isVisible()) {
        const c = await boxOf(clock, 'the clock')
        for (const n of await card.locator('[class*="crewName"]').all()) {
          expect(overlaps(await boxOf(n, 'a crew name'), c), 'a crew name never runs under the clock').toBe(false)
        }
      }
      const docked = card.getByTitle(DOCKED_TITLE)
      await expectInside(docked, card, 'the «bei ‹Host›» chip')
      await expectInside(docked.locator(':scope > svg'), docked, 'the ▸ of the «bei ‹Host›» chip')
      await expectInside(card.getByTitle(AUFTRAG_TITLE), card, 'the Auftrag · Ziel chip')
    })

    // Sol review, PR #702: on a narrow foot «Schätzung ≈ 263 bar» was clipped (phone, room kept for
    // «Eintrag»), and the ⌄ followed the flex box – between the two lines – not the last value.
    // …and a VIEWER's card the same (owner pick B, Üben feedback 27.11.2026): «drin 8:00 · 270 bar ·
    // ≈ 263 bar» wrapped on a tablet, so a viewer's foot is the editor's «drin · ≈ bar». The session
    // reads as a viewer through its `/api/auth/me` (the seed needs the editor's login).
    for (const viewer of [false, true]) test(`the Trupp card foot cuts no value and ends in its ⌄${viewer ? ', a viewer\'s too' : ''} (${device.name})`, async ({ page }) => {
      if (viewer) {
        await page.route('**/api/auth/me', async (route) => {
          const response = await route.fetch()
          await route.fulfill({ response, json: { ...await response.json() as object, role: 'viewer' } })
        })
      }
      await openEinsatz(page)
      await go(page, 'Trupps')
      const card = page.locator('[class*="trowCard"]').filter({ hasText: WORST.crew[0] })
      if (!await card.isVisible()) await page.getByText(WORST.leader, { exact: true }).filter({ visible: true }).first().click()
      const line = card.locator('[class*="metaLine"]')
      await expect(line).toBeVisible()
      // a viewer's card for sure, not the editor's drawn from the cached role while the patched
      // `/api/auth/me` is on its way (Sol review): it has no «Raus melden»
      if (viewer) await expect(card.getByRole('button', { name: 'Raus melden' })).toHaveCount(0)
      await settled(card)
      const items = line.locator(':scope > span')
      // no value cut at its right edge (the ⌄'s 28px box overhangs its line by design, so not the height)
      for (let i = 0; i < await items.count(); i++) {
        const m = await items.nth(i).evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth }))
        expect(m.sw, `foot value ${i + 1}: no text past its right edge`).toBeLessThanOrEqual(m.cw + 1)
      }
      // the last value's figure («≈ 263 bar»), and the ⌄ centred on ITS line, right after it
      const value = await boxOf(items.last().locator('b'), 'the last foot value')
      const chev = await boxOf(card.locator('[class*="logChev"]'), 'the ⌄')
      const mid = chev.y + chev.height / 2
      expect(mid > value.y && mid < value.y + value.height, 'the ⌄ on the last value\'s line, not between two').toBe(true)
      expect(chev.x, 'the ⌄ stands after the last value').toBeGreaterThanOrEqual(value.x)
      // ONE line beside «⋯ Mehr» (Üben feedback 27.11.2026: «two rows of text … feels like an afterthought»)
      const tops = await line.evaluate((l) => new Set([...l.querySelectorAll(':is(i, b)')].map((e) => Math.round(e.getBoundingClientRect().top))).size)
      expect(tops, 'the foot is one line').toBe(1)
      // the measured Druck stays in the Verlauf: «drin 8:00 · ≈ 263 bar», no «270 bar» item between
      if (viewer) {
        await expect(items).toHaveCount(2)
        await expect(items.last()).toHaveText(/^≈ \d+ bar$/)
      }
    })

    // Sol review 2, PR #702: with the room kept for «Eintrag» (the FAB guard, `data-az-fab-foot`) a
    // 360 / 375 phone broke «Schätzung ≈ 270 bar ⌄» between word and value – three lines, the foot
    // 44 → 51. Two lines max on those, the foot its 44px row, with an hour-long time; ONE line on the
    // 390 phone («drin 1:11:00 · ≈ … bar», Üben feedback 27.11.2026).
    test(`the Trupp card foot keeps two lines beside «Eintrag», an hour under air (${device.name})`, async ({ page }) => {
      test.skip(device.name !== 'phone', 'the FAB guard is the phone\'s')
      await goneLong(page.request, incidentId)
      for (const width of [360, 375, 390]) {
        await page.setViewportSize({ width, height: 844 })
        await openEinsatz(page)
        await go(page, 'Trupps')
        const card = page.locator('[class*="trowCard"]').filter({ hasText: WORST.crew[0] })
        if (!await card.isVisible()) await page.getByText(WORST.leader, { exact: true }).filter({ visible: true }).first().click()
        const line = card.locator('[class*="metaLine"]')
        await expect(line).toContainText(/\d+:\d{2}:\d{2}/)
        // the guard as the parking effect sets it while the row stands under the FAB – set and read
        // in one frame, so no re-measure can take it off in between
        const m = await card.locator('[data-az-foot]').evaluate((row) => {
          row.setAttribute('data-az-fab-foot', '')
          const tops = new Set([...row.querySelectorAll('[class*="metaLine"] :is(i, b)')].map((e) => Math.round(e.getBoundingClientRect().top)))
          return { lines: tops.size, row: row.getBoundingClientRect().height, tap: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tap')), pad: getComputedStyle(row).paddingRight }
        })
        expect(m.pad, `${width}: the FAB guard holds the row`).not.toBe('0px')
        expect(m.lines, `${width}: «drin 1:11:00 · ≈ … bar ⌄» on ${width < 390 ? 'two lines at most' : 'one line'}`).toBeLessThanOrEqual(width < 390 ? 2 : 1)
        expect(m.row, `${width}: the foot stays its ${m.tap}px row`).toBeLessThanOrEqual(m.tap + 0.5)
      }
    })

    test(`the Anwesenheit gives «Nachname Vorname» two lines (${device.name})`, async ({ page }) => {
      await openEinsatz(page)
      await go(page, 'Anwesenheit')
      for (const who of WORST.people) {
        const name = page.locator('[class*="name"]').getByText(who, { exact: true }).filter({ visible: true }).first()
        await expect(name).toBeVisible()
        await expectTwoLines(name, who)
      }
    })

    test(`the Einsatz menu gives a long title two lines and keeps the Übung tag (${device.name})`, async ({ page }) => {
      // by its route: the Karte home, whose menu lists the open Einsätze (AppMenuRows)
      await openApp(page, '/karte')
      await page.locator('[data-karte-menu]').click()
      const row = page.locator('.ip-menu-row').filter({ hasText: WORST.title }).first()
      await expect(row).toBeVisible()
      const title = row.locator('.ip-menu-title')
      await expectTwoLines(title, 'the Einsatz title')
      await expectInside(row.locator('.ip-badge'), row, 'the Übung tag')
    })

    test(`the context panel breaks a long compound before the ✕ (${device.name})`, async ({ page }) => {
      await openEinsatz(page)
      await go(page, 'Karte')
      // the host's glyph: the top-centre of its marker (its caption hangs under it)
      const marker = await boxOf(page.locator('.maplibregl-marker > .marker').filter({ hasText: 'Gemeindeverwaltung' }).first(), 'the host marker')
      const head = page.locator('.ctx-head').filter({ hasText: /Angehörigen/ })
      await page.mouse.click(marker.x + marker.width / 2, marker.y + 18)
      // a first-view Gebäude card that opened late is a layer: it takes the first tap
      if (!await head.waitFor({ timeout: 2500 }).then(() => true, () => false)) await page.mouse.click(marker.x + marker.width / 2, marker.y + 18)
      await expect(head).toBeVisible()
      const title = head.locator('.ctx-title-ro')
      await expectWhole(title, 'the panel title')
      const t = await boxOf(title, 'the panel title')
      expect(overlaps(t, await boxOf(head.locator('.ctx-x'), 'the ✕')), 'the title never runs under the ✕').toBe(false)
    })
  })
}

/** An Übung whose Tafel holds «Erste Führung» (the bundled FKS page) with one word per cell. */
async function seedErsteFuehrung(api: APIRequestContext): Promise<string> {
  const tpl = JSON.parse(readFileSync('src/data/boardTemplates/fks-erste-fuehrung.json', 'utf8')) as { id: string; version: number; title: unknown; pages: { id: string; sections: { id: string; columns?: { id: string }[] }[] }[] }
  const ef = tpl.pages.find((p) => p.id === 'ef')
  // a station's own template may start a table with the time, where the row's grip stands
  ef?.sections.find((s) => s.id === 'verbindungen')?.columns?.sort((a, b) => Number(b.id === 'wann') - Number(a.id === 'wann'))
  const created = await api.post('/api/incidents', { data: { title: 'Zimmerbrand', is_exercise: true, lat: CENTER[1], lng: CENTER[0] } })
  expect(created.status(), `creating the Übung: ${await created.text()}`).toBe(201)
  const id = (await created.json() as { id: string }).id
  const form = {
    v: 1, tpl: { id: tpl.id, version: tpl.version, title: tpl.title }, page: ef, at: new Date().toISOString(),
    values: {
      problem: { lines: { front: [{ id: 'wc-l1', text: 'Zimmerbrand', trend: 'up' }], ordnung: [{ id: 'wc-l2', text: 'Schaulustige', trend: 'same' }] } },
      massnahmen: { rows: [{ id: 'wc-r1', cells: { was: 'Brandbekämpfung', wer: 'Müller', wann: '23:35' } }] },
      verbindungen: { rows: [{ id: 'wc-v1', cells: { wann: '23:35' } }, { id: 'wc-v2', cells: { wann: '23:36' } }, { id: 'wc-v3', cells: { wann: 'nach Eintreffen' } }] },
    },
  }
  const cur = await (await api.get(`/api/incidents/${id}/workspace`)).json() as { workspace?: { board?: Record<string, unknown> }; workspace_rev?: number }
  const workspace = { ...cur.workspace, board: { ...cur.workspace?.board, tafel: [{ id: 'wc-ef', kind: 'form', form }] } }
  const put = await api.put(`/api/incidents/${id}/workspace`, { data: { workspace, base_rev: cur.workspace_rev ?? 0 } })
  expect(put.ok(), `seeding the workspace: ${put.status()}`).toBe(true)
  return id
}

test.describe('the Tafel page on an iPad', () => {
  test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true, serviceWorkers: 'block' })

  test('«Erste Führung» keeps a word and a time on one line, in one column upright and two across', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'runs on chromium only')
    const config = await page.request.get('/api/config')
    test.skip(config.ok() && (await config.json()).identity?.demoMode === true, 'opens Einsätze — never against a shared demo')
    await login(page)
    const id = await seedErsteFuehrung(page.request)
    try {
      await rememberIncident(page, id)
      await openEinsatz(page)
      await go(page, 'Tafel')
      await page.getByTestId('tafel-strip').getByRole('button', { name: 'Erste Führung', exact: true }).click()
      const form = page.getByTestId('tafel-page')
      for (const [width, height, columns] of [[768, 1024, 1], [1180, 820, 2]] as const) {
        await page.setViewportSize({ width, height })
        const at = async (sec: string) => (await boxOf(form.locator(`[data-sec="${sec}"]`), sec)).x
        await expect.poll(async () => (await at('lagekarte') > await at('problem') ? 2 : 1), `columns at ${width}`).toBe(columns)
        // every written cell shows all of it, a word or a time on one line (in syllables or in two
        // it is taller); an older page's words in a «Wann» may wrap
        const cells = form.locator('textarea').filter({ hasText: /./ })
        await expect(cells).toHaveCount(8)
        for (const cell of await cells.all()) {
          const value = await cell.inputValue()
          await expect.poll(() => cell.evaluate((e: HTMLTextAreaElement) => ({ cut: e.scrollWidth > e.clientWidth, oneLine: e.scrollHeight <= 48 })), `«${value}» at ${width}`)
            .toEqual({ cut: false, oneLine: !value.includes(' ') })
        }
      }
    } finally {
      await page.request.patch(`/api/incidents/${id}`, { data: { is_archived: true } })
    }
  })
})
