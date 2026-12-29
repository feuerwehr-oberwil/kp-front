import { request as apiRequest, type Browser, type Page, type Request } from '@playwright/test'
import { expect, test } from './helpers'
import { guardClientErrors, type ClientErrorSink } from './guard'
import type { Prefs } from '../src/lib/prefs'
import type { RosterEntry } from '../src/lib/auth'
import type { CapturePerson } from '../src/lib/captureClient'
import type { IncidentMeta } from '../src/lib/incidents'
import type { VehicleInventory } from '../src/lib/inventory'
import type { ReportMeta } from '../src/lib/workspace'
import type { AttendanceEntry, MittelEntry } from '../src/types'
import { seedIncident, signIn, waitForWorkspace } from './perf/harness'
import { crewAlarm, crewMe, FOR_OFFICERS, onPhone, openCrew, type CrewStation } from './visual/crew'
import { closeFrozen, frozenContext, mapDrawn, openIncident, openKarte, PHONE, retireIncident, settled, SHOT, startClock, TABLET, type Surface } from './visual/harness'

// Screenshot regression tests — a handful of frozen states, compared pixel by pixel against the
// baselines in e2e/visual/baseline/. They catch what no assertion names: a merged visual pass that
// a later merge silently undid (#231, 26.09.2026), a token that changed under a surface, a bar
// that moved. Determinism lives in visual/harness.ts; the rules for accepting a new baseline in
// docs/testing/visual-regression.md · «Accepting a baseline».
//
// ⚠️ OPT-IN (VISUAL=1): CI's «Visual» job sets it on a fresh stack. It writes Einsätze.

test.skip(!process.env.VISUAL, 'screenshot tests are opt-in (VISUAL=1) — run `just visual`')
// a retry that passes would hide a flaky shot, and a flaky shot is a bug of this file
test.describe.configure({ retries: 0 })

/** `surface`: where the app opens – a surface of the seeded Einsatz, or 'karte' for «Karte & Objekte»,
 *  the home outside an Einsatz (no Einsatz is seeded then). */
interface State { name: string; device: typeof TABLET | typeof PHONE; surface: Surface | 'karte'; theme?: 'day' | 'night'; then?: (page: Page) => Promise<void>
  /** more device prefs for the Karte (lib/prefs) – the Einsatz states open with the defaults */
  prefs?: Partial<Prefs> }

const rapportOpen = async (page: Page) => { await page.locator('.report-preflight-body').waitFor() }
/** the Trupps board's «Trupp anmelden» sheet – the one bottom sheet a phone opens most */
const truppAnmelden = async (page: Page) => {
  await page.getByRole('button', { name: 'Trupp anmelden', exact: true }).click()
  await page.getByRole('dialog', { name: 'Trupp anmelden' }).waitFor()
}

/** the same sheet for a Trupp that is out: the last sortie as a list (TruppAnswers) */
const truppWieder = async (page: Page) => {
  const reenter = page.getByRole('button', { name: 'Wieder in den Einsatz', exact: true })
  if (!await reenter.first().isVisible()) await page.getByRole('button', { name: /Draussen/ }).first().click()
  await reenter.first().click()
  await page.getByRole('dialog', { name: /: wieder in den Einsatz$/ }).waitFor()
}

/** Ten minutes past SHOT: the fat incident's Trupps inside are überfällig (5 min + 60 s Nachfrist),
 *  so the Atemschutz alarm row stands. The wall clock only moves forward, as it does in the field. */
const overdue = async (page: Page) => {
  await page.clock.setFixedTime(SHOT + 10 * 60_000)
  await page.locator('.ml-row.t-alarm.sub2').first().waitFor()
}

/** Every message of the strip put aside into the sign in the top bar (lib/meldungenFold). */
const aside = async (page: Page) => {
  await page.getByRole('button', { name: 'Meldungen verkleinern' }).click()
  await page.locator('.tb-sign').waitFor()
  await page.locator('.ml').waitFor({ state: 'detached' })
}

/** The link is gone and nothing waits to be sent. Settled first, so no save is in flight. Every /api
 *  request fails, the harness's canned answers too (perf/harness · isolateFromOutside): any answer
 *  counts as reach (lib/connectivity). */
const cutLink = async (page: Page) => {
  await settled(page)
  await page.route('**/api/**', (route) => route.abort('internetdisconnected'))
  await page.context().setOffline(true)
  await page.locator('.ip-switch-btn .ip-sync-word').waitFor()
}

/** A frozen device whose client errors fail the state (e2e/guard.ts): a screen can look right while
 *  the app reports an error behind it. Playwright's own `context` is never used here, so every state
 *  opens its device through this. */
const openFrozen = async (browser: Browser, baseURL: string, state: { name: string; device: typeof TABLET | typeof PHONE }, sink: ClientErrorSink) => {
  const context = await frozenContext(browser, baseURL, state.device)
  guardClientErrors(context, state.name, sink)
  return context
}

/** «Geräte» (owner picks 22.12.2026): the tool list of one vehicle and its photo, both invented and
 *  canned – the stack has none. The page is loaded again, so that it finds them. */
const RW: VehicleInventory = {
  schema: 'vehicle-inventory/1', id: 'rw', label: 'RW', sides: [{ id: 'links', label: 'Links', w: 1200, h: 560 }],
  places: [
    { label: 'Links, Rolladen vorne', side: 'links', frame: [0.293, 0.282, 0.192, 0.414], items: [{ label: 'Tauchpumpe', qty: '2' }, { label: 'Behälter mit: Spreizerketten / Haken', qty: '1' }] },
    { label: 'Links, Rolladen Mitte', side: 'links', frame: [0.505, 0.282, 0.192, 0.414], items: [{ label: 'Spreizer', qty: '1', at: [0.597, 0.448] }, { label: 'Hydraulikaggregat', qty: '1' }, { label: 'Unterbaumaterial', qty: 'div.' }] },
    { label: 'Heck', items: [{ label: 'Spreizer klein (Akku)', qty: '1' }] },
  ],
}
const RW_LEFT = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="560" viewBox="0 0 1200 560">
<path fill="#cfd4da" d="M0 0h1200v560H0z"/><path fill="#8f969e" d="M0 455h1200v105H0z"/>
<path fill="#c3161c" d="M70 215 118 118H1130V438H70z"/><path fill="#1d222a" d="M96 214 134 138H214V262H96zM232 138h84v124h-84z"/>
<path fill="#e9ecef" d="M340 118h790v20H340zM70 410h1060v28H70z"/>
<g fill="#1d222a"><path d="M352 158h230v232H352z"/><path d="M606 158h230v232H606z"/><path d="M860 158h250v232H860z"/></g>
<g fill="#77808b"><path d="M352 270h230v6H352zM606 282h230v6H606zM860 232h250v6H860zM860 310h250v6H860z"/></g>
<g fill="#5b86b3"><path d="M366 214h62v56h-62zM436 214h62v56h-62zM506 214h62v56h-62z"/></g><g fill="#d9b23a"><path d="M368 306h94v84h-94zM474 326h94v64h-94z"/></g>
<g fill="#e2641b"><path d="M640 252 690 216h46l58 24-58 12 58 18-58 12h-46z"/></g><g fill="#9aa3ad"><path d="M618 318h96v72h-96zM726 338h98v52h-98z"/></g>
<g fill="none" stroke="#d8d2bd" stroke-width="12"><circle cx="906" cy="200" r="22"/><circle cx="984" cy="200" r="22"/><circle cx="1062" cy="200" r="22"/><circle cx="906" cy="276" r="22"/><circle cx="984" cy="276" r="22"/></g>
<path fill="#3f8f5b" d="M874 336h100v54H874zM988 336h108v54H988z"/>
<g fill="#15181d" stroke="#aab1b9" stroke-width="16"><circle cx="196" cy="446" r="54"/><circle cx="846" cy="446" r="54"/><circle cx="984" cy="446" r="54"/></g></svg>`
const toolSearch = async (page: Page) => {
  const context = page.context()
  await context.route(/\/api\/reference$/, (route) => route.fulfill({ json: ['rw', 'rw:links'].map((id) => ({ id: `inventory:${id}`, kind: 'inventory', source_type: 'uploaded', current_version: 1, updated_at: new Date(SHOT).toISOString() })) }))
  await context.route(/\/api\/reference\/inventory%3Arw\?/, (route) => route.fulfill({ json: RW }))
  await context.route(/\/api\/reference\/inventory%3Arw%3Alinks\?/, (route) => route.fulfill({ contentType: 'image/svg+xml', body: RW_LEFT }))
  await settled(page) // the opening is saved before the page goes
  await page.reload()
  await waitForWorkspace(page)
  await page.getByPlaceholder('Suchen …').fill('spreiz')
  await page.getByText('Auf den Fahrzeugen').waitFor()
}
const toolPlace = async (page: Page) => {
  await toolSearch(page)
  await page.getByText('Spreizer', { exact: true }).click()
  await page.getByRole('button', { name: 'Als Material erfassen' }).waitFor()
}
/** «Geräte» from the menu, a compartment open and its tool pointed at. */
const toolSheet = async (page: Page) => {
  await toolSearch(page)
  await page.locator('.ip-switch-btn').first().click()
  await page.getByText('Geräte', { exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Geräte' })
  await sheet.getByRole('button', { name: /^Links, Rolladen Mitte/ }).first().click()
  await sheet.getByText('Spreizer', { exact: true }).click()
}

const STATES: State[] = [
  { name: 'lage-tablet', device: TABLET, surface: 'map', then: mapDrawn },
  { name: 'lage-tablet-night', device: TABLET, surface: 'map', theme: 'night', then: mapDrawn },
  { name: 'lage-phone', device: PHONE, surface: 'map', then: mapDrawn },
  // the Gebäude sheet the fat incident annotates (Plan surface, Lage ↔ Plan parity)
  { name: 'plan-tablet', device: TABLET, surface: 'plans', then: async (page) => { await page.locator('.whiteboard').first().waitFor() } },
  { name: 'trupps-tablet', device: TABLET, surface: 'atemschutz' },
  // the bar offline: amber, the word under the name, every button where it was (owner, 22.12.2026)
  { name: 'trupps-offline-tablet', device: TABLET, surface: 'atemschutz', then: cutLink },
  { name: 'trupps-phone', device: PHONE, surface: 'atemschutz' },
  { name: 'verlauf-phone', device: PHONE, surface: 'map', then: async (page) => {
    // TopBar's Verlauf toggle — named «Verlauf – 6 Pendenzen offen» while Pendenzen are open, so found by its role
    await page.locator('button.tb-act[aria-expanded]').first().click()
    await page.locator('.journal-drawer').waitFor()
  } },
  { name: 'rapport-tablet', device: TABLET, surface: 'rapport', then: rapportOpen },
  // night on a phone, an open sheet in both themes, an editor: a token that breaks one of them
  // changes none of the states above (UI sweep 09.11.2026)
  { name: 'trupps-phone-night', device: PHONE, surface: 'atemschutz', theme: 'night' },
  { name: 'rapport-phone-night', device: PHONE, surface: 'rapport', theme: 'night', then: rapportOpen },
  // the Beteiligte rows under the fold: Kontaktperson and Verursacher (25.11.2026), each with its
  // Telefon and «Entfällt» – the two states above stop at the Kurzbericht
  { name: 'rapport-beteiligte-phone', device: PHONE, surface: 'rapport', then: async (page) => {
    await rapportOpen(page)
    await page.locator('[data-sync="verursacher"]').scrollIntoViewIfNeeded()
  } },
  // the Einsatz menu while the link is gone and nothing waits to be sent: «Offline» in the head
  // and the card (sweep 03.12.2026), never «✓ Synchronisiert»
  { name: 'einsatz-menu-offline-phone', device: PHONE, surface: 'atemschutz', then: async (page) => {
    await cutLink(page)
    await page.locator('.ip-switch-btn').click()
    await page.locator('.ip-card-pill.ip-status-offline').waitFor()
  } },
  { name: 'trupp-anmelden-phone', device: PHONE, surface: 'atemschutz', then: truppAnmelden },
  { name: 'trupp-anmelden-phone-night', device: PHONE, surface: 'atemschutz', theme: 'night', then: truppAnmelden },
  { name: 'trupp-wieder-phone', device: PHONE, surface: 'atemschutz', then: truppWieder },
  { name: 'symbol-editor-tablet', device: TABLET, surface: 'map', then: async (page) => {
    await mapDrawn(page)
    // the first symbol the fat incident places; a tap on it opens its editor
    await page.locator('.maplibregl-marker > .marker:not(.marker-note):not(.marker-shape)').first().click()
    await page.locator('.ctx-caprow:visible').first().waitFor()
    await mapDrawn(page)
  } },
  { name: 'geraete-suche-phone', device: PHONE, surface: 'mittel', then: toolSearch },
  { name: 'geraet-ort-phone', device: PHONE, surface: 'mittel', then: toolPlace },
  { name: 'geraet-ort-tablet', device: TABLET, surface: 'mittel', then: toolPlace },
  { name: 'geraete-phone', device: PHONE, surface: 'mittel', then: toolSheet },
  { name: 'geraete-tablet', device: TABLET, surface: 'mittel', then: toolSheet },
  // «Karte & Objekte» – where every launch without an Einsatz lands
  { name: 'karte-home-tablet', device: TABLET, surface: 'karte', then: mapDrawn },
  { name: 'karte-home-phone', device: PHONE, surface: 'karte', then: mapDrawn },
  // «Beschriftung» off: every bar and floating square a glyph only (owner, 01.12.2026: «Punkt
  // setzen» and «Ansichten» kept their words)
  // the Atemschutz alarm during a replay of the RUNNING Einsatz: its row stays, marked «Jetzt»
  // (full sweep 03.12.2026)
  { name: 'alarm-replay-phone', device: PHONE, surface: 'map', then: async (page) => {
    await overdue(page)
    // the «Überfällig» line in the Verlauf is delivered first: a replay holds the outbox (the
    // head would stay «pending»), and the shot is of the replay, not of that wait
    await settled(page)
    await page.locator('button.tb-act[aria-expanded]').first().click()
    await page.getByRole('button', { name: 'Wiedergabe starten' }).click()
    await page.locator('.ml-row.t-alarm.sub2', { hasText: 'Jetzt' }).waitFor()
    // the scrubber's range and clocks come from the server's own event times (real ones, not
    // SHOT): blanked, so the shot is the same every run – the banner and the caption stay
    await page.addStyleTag({ content: '[role="region"][aria-label="Verlauf-Wiedergabe"] > :nth-child(2) { visibility: hidden; }' })
    await mapDrawn(page)
  } },
  // …and on a phone held sideways: the compact row, «Zum Trupp» on the title's line
  { name: 'alarm-karte-phone-landscape', device: PHONE, surface: 'map', then: async (page) => {
    await page.setViewportSize({ width: 844, height: 390 })
    await overdue(page)
    await mapDrawn(page)
  } },
  // the messages put aside (owner's picks 24.12.2026): the missing Sicherungstrupp on the phone, an
  // Atemschutz alarm with it on the tablet
  { name: 'meldungen-aside-phone', device: PHONE, surface: 'map', then: async (page) => { await mapDrawn(page); await aside(page) } },
  { name: 'meldungen-aside-tablet', device: TABLET, surface: 'map', then: async (page) => { await mapDrawn(page); await overdue(page); await aside(page) } },
  { name: 'karte-home-phone-bare', device: PHONE, surface: 'karte', prefs: { railLabels: 'off', railLabelsChosen: true }, then: mapDrawn },
  // the PDF ▾ menu open: its last row «Karte herunterladen (GeoJSON)» (full sweep 03.12.2026)
  { name: 'rapport-pdf-menu-tablet', device: TABLET, surface: 'rapport', then: async (page) => {
    await rapportOpen(page)
    await page.getByRole('button', { name: 'Weitere Druckoptionen' }).click()
    // the menu scrolls inside itself: the new row is its last
    await page.getByRole('menuitem', { name: 'Karte herunterladen (GeoJSON)' }).scrollIntoViewIfNeeded()
  } },
  // «Karte & Objekte» opened in front of the running Einsatz: «Kein Sicherungstrupp» stands
  // over it like the alarm (sweep follow-up 05.12.2026). No station objects, no registers – the
  // outside world stays out of the shot, as in openKarte.
  { name: 'safety-cover-phone', device: PHONE, surface: 'map', then: async (page) => {
    const context = page.context()
    await context.route('**/api/reference/objects*', (route) => route.fulfill({ json: { generatedAt: new Date(SHOT).toISOString(), objects: [] } }))
    for (const set of ['houses', 'underground']) await context.route(`**/api/reference/${set}*`, (route) => route.fulfill({ json: { enabled: false } }))
    await mapDrawn(page)
    await page.locator('.ip-switch-btn').click()
    await page.getByRole('button', { name: /Einsatz verlassen/ }).click()
    // (no question for the device's name: an Einsatz is running)
    await page.locator('.ml-row', { hasText: 'Kein Sicherungstrupp' }).waitFor()
    await mapDrawn(page)
  } },
]

for (const state of STATES) {
  test(state.name, async ({ browser, baseURL, clientErrorSink }) => {
    const context = await openFrozen(browser, baseURL!, state, clientErrorSink)
    const page = await context.newPage()
    const seeded = state.surface === 'karte' ? null : await openIncident(page, baseURL!, { surface: state.surface, theme: state.theme })
    try {
      if (state.surface === 'karte') await openKarte(page, state.theme, state.prefs)
      await state.then?.(page)
      await settled(page)
      await expect(page).toHaveScreenshot(`${state.name}.png`)
    } finally {
      await closeFrozen(context)
      if (seeded) await retireIncident(baseURL!, seeded.id)
    }
  })
}

/** The member's part on their own phone (docs/crew.md), on a canned station with a stand-in phone. */
const tap = (name: string | RegExp) => (page: Page) => page.getByRole('button', { name }).first().click()
const NAMES = ['Brunner Luca', 'Frei Jonas', 'Graf Mia', 'Huber Nina', 'Keller Sven', 'Meier Anna', 'Roth Elia', 'Suter Lena', 'Zbinden Pascal']
const CREW_STATES: { name: string; path?: string; station?: CrewStation; then?: (page: Page) => Promise<void> }[] = [
  { name: 'crew-home-phone' },
  // the phone does not ring: said on top, with what is missing
  { name: 'crew-home-silent-day-phone', station: { theme: 'day', phone: { state: { checks: { notifications: true, loud: false, battery: false, location: true } } } } },
  // the member's own switch, and an iPhone that rings only with its sound on
  { name: 'crew-home-muted-phone', station: { phone: { state: { muted: true } } } },
  { name: 'crew-home-iphone-phone', station: { phone: { ios: true, state: { checks: { notifications: true, loud: false, battery: true, location: true } } } } },
  { name: 'crew-alarm-phone', station: { alarms: [crewAlarm()], phone: { alarms: [onPhone(crewAlarm())] } } },
  { name: 'crew-alarm-day-phone', station: { theme: 'day', alarms: [crewAlarm()] } },
  // the names of who comes are an officer's; the crew sees counts and a larger map
  { name: 'crew-coming-phone', station: { alarms: [crewAlarm()] }, then: tap(/Ich komme in/) },
  { name: 'crew-coming-officer-phone', station: { me: crewMe({ officer: true }), alarms: [crewAlarm({ coming: NAMES.slice(0, 5), counts: { coming: 5, not_coming: 2, open: 15 }, ...FOR_OFFICERS })] }, then: tap(/Ich komme in/) },
  { name: 'crew-away-phone', then: tap('Abwesend …') },
  { name: 'crew-setup-phone', path: '/crew#einladung-einladung-einladung', station: { signedOut: true, phone: { state: { checks: { notifications: false, loud: false, battery: false, location: false } } } }, then: tap('Anmelden') },
  { name: 'crew-settings-phone', then: tap('Einstellungen') },
  { name: 'crew-area-phone', then: async (page) => { await tap('Einstellungen')(page); await tap('Gebiet anpassen')(page); await page.locator('canvas.maplibregl-canvas').waitFor() } },
]

for (const state of CREW_STATES) {
  test(state.name, async ({ browser, baseURL, clientErrorSink }) => {
    if (!baseURL) throw new Error('the visual project sets baseURL')
    const context = await openFrozen(browser, baseURL, { name: state.name, device: PHONE }, clientErrorSink)
    const page = await context.newPage()
    try {
      await startClock(page)
      const unplanned = await openCrew(page, state.path ?? '/crew', state.station)
      await page.locator('main').first().waitFor()
      await state.then?.(page)
      await settled(page)
      await expect(page).toHaveScreenshot(`${state.name}.png`)
      expect(unplanned).toEqual([])
    } finally {
      await closeFrozen(context)
    }
  })
}

/** The signed-out login. `roster` replaces the stack's own: `login-phone` serves a long one-word
 *  account name with a soft hyphen that wraps at the compound («Führungs-/unterstützung») instead of «…unterstützu…», and a role account named
 *  after its role, whose tile drops the tag that would repeat it (sweep 03.12.2026). */
const LOGIN_ROSTER: RosterEntry[] = [
  { id: 'v1', display_name: 'Führungs\u00ADunterstützung', color: '#2f6fb5', role: 'editor' },
  { id: 'v2', display_name: 'Einsatzleiter', color: '#c4161c', role: 'el' },
  { id: 'v3', display_name: 'Keller Anna', color: null, role: 'viewer' },
]
/** `pinWrong`: the PIN pad after one wrong PIN – the error and «PIN vergessen? …» under the keys
 *  (hunt 11.12.2026, kp-front-3). The login answers 401 from a route; nothing reaches the stack. */
const LOGINS: { name: string; device: typeof TABLET | typeof PHONE; roster?: RosterEntry[]; pinWrong?: boolean }[] = [
  { name: 'kiosk-tablet', device: TABLET },
  { name: 'login-phone', device: PHONE, roster: LOGIN_ROSTER },
  { name: 'login-pin-wrong-phone', device: PHONE, roster: LOGIN_ROSTER, pinWrong: true },
]

for (const login of LOGINS) {
  test(login.name, async ({ browser, baseURL, clientErrorSink }) => {
    const context = await openFrozen(browser, baseURL!, login, clientErrorSink)
    const page = await context.newPage()
    const roster = login.roster
    if (roster) await page.route('**/api/auth/roster', (route) => route.fulfill({ json: roster }))
    await startClock(page)
    await page.goto('/')
    await page.locator('.roster-tile').first().waitFor()
    if (login.pinWrong) {
      await page.route('**/api/auth/login', (route) => route.fulfill({ status: 401, json: { detail: 'Falsche PIN' } }))
      await page.locator('.roster-tile').last().click()
      for (const d of '123456') await page.getByRole('button', { name: d, exact: true }).click()
      await page.getByRole('button', { name: 'Anmelden' }).click()
      await page.locator('.pin-note').waitFor()
    }
    await settled(page)
    await expect(page).toHaveScreenshot(`${login.name}.png`)
    await closeFrozen(context)
  })
}

/** The Atemschutz-Link Tafel on a phone while the link is gone and nothing waits to be sent: its
 *  own sync line says «Offline · 19:05», never «✓ 19:05» (sweep 03.12.2026, the Einsatz card's
 *  rule). The station mints the link; a fresh context opens it as the person it was handed to.
 *  Synced first, so no save is in flight; then every /api request fails, as in
 *  `einsatz-menu-offline-phone`. */
test('trupps-link-offline-phone', async ({ browser, baseURL, clientErrorSink }) => {
  if (!baseURL) throw new Error('the visual project sets baseURL')
  const station = await apiRequest.newContext({ baseURL })
  await signIn(station)
  const seeded = await seedIncident(station, 'Brand Mehrfamilienhaus Hauptstrasse', SHOT)
  const minted = await station.post(`/api/incidents/${seeded.id}/atemschutz-link`)
  if (!minted.ok()) throw new Error(`mint the Atemschutz-Link: HTTP ${minted.status()}`)
  const { token } = await minted.json() as { token: string }
  await station.dispose()
  const context = await openFrozen(browser, baseURL, { name: 'trupps-link-offline-phone', device: PHONE }, clientErrorSink)
  const page = await context.newPage()
  try {
    await context.addCookies([{ name: 'kp-front-prefs', url: baseURL, value: encodeURIComponent(JSON.stringify({ theme: 'day' })) }])
    // the long polls are left out: they end with the cut, not with an answer
    const unanswered = new Set<Request>()
    page.on('request', (r) => { if (r.url().includes('/api/') && !r.url().includes('wait=1')) unanswered.add(r) })
    page.on('requestfinished', (r) => { unanswered.delete(r) })
    page.on('requestfailed', (r) => { unanswered.delete(r) })
    await startClock(page)
    await page.goto(`/l/${token}`)
    await page.locator('.az-syncline .az-sync-quiet').waitFor({ timeout: 60_000 })
    await settled(page)
    await page.getByRole('button', { name: 'Übernahme bestätigen' }).waitFor()
    await page.route('**/api/**', (route) => route.abort('internetdisconnected'))
    // an answer that lands after the cut reads as «online» again (lib/connectivity)
    await expect.poll(() => unanswered.size).toBe(0)
    await context.setOffline(true)
    // the network's «Offline», not a failed save's «… auf diesem Gerät gespeichert»
    await expect(page.locator('.az-syncline .ip-offline-chip')).toHaveAttribute('title', 'Offline · Synchronisiert um 19:05')
    await settled(page)
    await expect(page).toHaveScreenshot('trupps-link-offline-phone.png')
  } finally {
    await closeFrozen(context)
    await retireIncident(baseURL, seeded.id)
  }
})

/** A picture for «Foto aus der Mediathek», drawn in the page: the same bytes every run (an
 *  escape plan's walls, doors and green arrows on white). */
async function escapePlanJpeg(page: Page): Promise<Buffer> {
  return Buffer.from(await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 1200; c.height = 900
    const g = c.getContext('2d')
    if (!g) throw new Error('no 2d canvas')
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 1200, 900)
    g.strokeStyle = '#222222'; g.lineWidth = 14
    g.strokeRect(80, 80, 1040, 740); g.strokeRect(80, 80, 480, 360); g.strokeRect(640, 80, 480, 360)
    g.fillStyle = '#1f9d55'
    for (const [x, y] of [[300, 600], [860, 600]]) { g.beginPath(); g.moveTo(x, y - 40); g.lineTo(x + 90, y); g.lineTo(x, y + 40); g.fill() }
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', 0.85))
    if (!blob) throw new Error('no JPEG')
    return Array.from(new Uint8Array(await blob.arrayBuffer()))
  }))
}

/** A Tafel photo page (sweep 03.12.2026, finding 16): the fat incident's Tafel, «+ Seite › Foto
 *  aus der Mediathek», the server's rendition under the board and the strip on «Foto». The Tafel
 *  is opened through the device's prefs (lib/prefs · activePlanId), as a reload would land on it. */
for (const [name, device] of [['tafel-foto-tablet', TABLET], ['tafel-foto-phone', PHONE]] as const) {
  test(name, async ({ browser, baseURL, clientErrorSink }) => {
    if (!baseURL) throw new Error('the visual project sets baseURL')
    const context = await openFrozen(browser, baseURL, { name, device }, clientErrorSink)
    const page = await context.newPage()
    const seeded = await openIncident(page, baseURL, { surface: 'plans' })
    try {
      const raw = (await context.cookies(baseURL)).find((c) => c.name === 'kp-front-prefs')?.value
      const prefs: Record<string, unknown> = raw ? JSON.parse(decodeURIComponent(raw)) : {}
      await context.addCookies([{ name: 'kp-front-prefs', url: baseURL, value: encodeURIComponent(JSON.stringify({ ...prefs, activePlanId: 'tafel' })) }])
      await page.reload()
      await page.getByTestId('tafel-strip').waitFor()
      await page.getByRole('button', { name: 'Seite hinzufügen' }).click()
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('menuitem', { name: 'Foto aus der Mediathek' }).click()
      await (await chooser).setFiles({ name: 'fluchtplan.jpg', mimeType: 'image/jpeg', buffer: await escapePlanJpeg(page) })
      // the page shows «wird hochgeladen» until the upload lands, then the rendition
      await page.waitForFunction(() => {
        const img = document.querySelector<HTMLImageElement>('.whiteboard img[src$="/page"]')
        return !!img && img.complete && img.naturalWidth > 0
      }, undefined, { timeout: 60_000 })
      await settled(page)
      await expect(page).toHaveScreenshot(`${name}.png`)
    } finally {
      await closeFrozen(context)
      await retireIncident(baseURL, seeded.id)
    }
  })
}

// ── The Erfassungs-Poster (/e/<token>) ───────────────────────────────────────────────────────
// The form a crew opens from the QR poster at the Magazin door. Nothing reaches the stack: every
// /api/capture request is answered from here (page.route), so the token, the Einsatz, the roster
// and the workspace are fictional and the same every run. A write – a save, a Verlaufszeile, a
// photo, a print or its prewarm – is never answered: it is recorded and fails the state, and so
// does a read this file does not know.

/** a token that matches the page's pattern (CaptureApp · tokenFromPath) and no poster */
const CAPTURE_TOKEN = 'visualPoster0token'
/** 18:42 – the Alarm, 23 minutes before SHOT */
const CAPTURE_ALARM = SHOT - 23 * 60_000
const at = (min: number) => new Date(CAPTURE_ALARM + min * 60_000).toISOString()

const CAPTURE_INCIDENT = {
  id: '00000000-0000-4000-8000-0000000000e1', title: 'Wasser im Keller', address: 'Dorfstrasse 8, 9999 Musterdorf',
  divera_id: null, type: null, priority: null, lat: null, lng: null, source_ref: null, auto_opened: true, closed_at: null, report_done_at: null, created_by: null,
  status: 'in_arbeit', source: 'divera', started_at: at(0), is_archived: false, is_exercise: false, workspace_rev: 7,
  // the KP tablet has the Einsatz open: «KP-Tablet aktiv» in the head, printing here is optional
  editor_opened_at: at(4), created_at: at(0), updated_at: at(22),
} satisfies IncidentMeta

/** the Mannschaft as the server sorts it; one long double name that has to wrap or ellipsize
 *  beside its state chip and time at 390 px */
const CAPTURE_ROSTER: CapturePerson[] = [
  { id: 'p1', display_name: 'Bach Lea' },
  { id: 'p2', display_name: 'Bieri Luca' },
  { id: 'p3', display_name: 'Frei Anna' },
  { id: 'p4', display_name: 'Graf Simon' },
  { id: 'p5', display_name: 'Huber Leon' },
  { id: 'p6', display_name: 'Keller Nora' },
  { id: 'p7', display_name: 'Vonlanthen-Zurkinden Maximiliane' },
  { id: 'p8', display_name: 'Weber Jonas' },
]

const present = (name: string, ort: 'station' | 'scene', from: number): AttendanceEntry =>
  ({ status: 'present', checkedInAt: at(from), displayNameSnapshot: name, intervals: [{ from: at(from) }], ort, source: 'capture' })

/** every state a row can show: nobody yet (Bach, Graf, Weber), im Magazin, vor Ort, gegangen, the
 *  long name vor Ort, and a Gast who is on no Mannschaftsliste */
const CAPTURE_ATTENDANCE: Record<string, AttendanceEntry> = {
  p2: present('Bieri Luca', 'station', 0),
  p3: present('Frei Anna', 'scene', 0),
  p5: { status: 'left', checkedInAt: at(0), leftAt: at(15), displayNameSnapshot: 'Huber Leon', intervals: [{ from: at(0), to: at(15) }], source: 'capture' },
  p6: present('Keller Nora', 'scene', 6),
  p7: present('Vonlanthen-Zurkinden Maximiliane', 'scene', 0),
  g1: present('Brunner Reto', 'scene', 13),
}

const CAPTURE_MITTEL: MittelEntry[] = [{ id: 'm1', label: 'Ölbindemittel', unit: 'Sack', menge: 2, at: at(10) }]

/** Einsatzleiter and Kontaktperson given; Kurzbericht, Einsatzende and Rückmeldung ELZ still open –
 *  the three «noch offen» the Abschluss names */
const CAPTURE_META: ReportMeta = { einsatzleiter: 'Keller Nora', kontaktperson: 'Roth Stefan (Hauswart)', alarmiertAt: at(0) }

/**
 * Answer every /api/capture request of the poster page. `refused` collects what must never be
 * sent from a screenshot – any write, and any read this file does not know – each answered 503.
 */
async function cannedCapture(page: Page): Promise<string[]> {
  const refused: string[] = []
  const workspace = { attendance: CAPTURE_ATTENDANCE, mittel: CAPTURE_MITTEL, reportMeta: CAPTURE_META }
  const incident = `/api/capture/incidents/${CAPTURE_INCIDENT.id}`
  const reads: Record<string, unknown> = {
    '/api/capture/incidents': [CAPTURE_INCIDENT],
    '/api/capture/roster': CAPTURE_ROSTER,
    '/api/capture/config': {},
    // a printer that is there and online, so «Drucken» stands beside «Rapport-PDF»
    '/api/capture/print/status': { available: true, online: true },
    [`${incident}/status`]: { kp_active: true },
    [`${incident}/workspace`]: { workspace, workspace_rev: CAPTURE_INCIDENT.workspace_rev },
    [`${incident}/journal`]: { entries: [], latest_seq: 0 },
    [`${incident}/verify`]: { intact: true, broken_at_seq: null, count: 0 },
  }
  await page.route('**/api/capture/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() === 'GET' && path in reads) return route.fulfill({ json: reads[path] })
    refused.push(`${req.method()} ${path}`)
    return route.fulfill({ status: 503, json: { detail: 'screenshot test: not answered' } })
  })
  return refused
}

const captureAbschluss = async (page: Page) => {
  await page.locator('.cv-tab[data-page="abschluss"]').click()
  await page.locator('.cv-abschluss').waitFor({ state: 'visible' })
}

const CAPTURES: { name: string; device: typeof TABLET | typeof PHONE; then?: (page: Page) => Promise<void> }[] = [
  // the first screen after the scan: the Anwesenheit with every row state
  { name: 'capture-anwesenheit-phone', device: PHONE },
  // the same on a tablet: the side column with the open count and PDF / Drucken
  { name: 'capture-anwesenheit-tablet', device: TABLET },
  { name: 'capture-abschluss-phone', device: PHONE, then: captureAbschluss },
]

for (const capture of CAPTURES) {
  test(capture.name, async ({ browser, baseURL, clientErrorSink }) => {
    if (!baseURL) throw new Error('the visual project sets baseURL')
    const context = await openFrozen(browser, baseURL, capture, clientErrorSink)
    const page = await context.newPage()
    try {
      await context.addCookies([{ name: 'kp-front-prefs', url: baseURL, value: encodeURIComponent(JSON.stringify({ theme: 'day' })) }])
      const refused = await cannedCapture(page)
      await startClock(page)
      await page.goto(`/e/${CAPTURE_TOKEN}`)
      // the single running Einsatz opens by itself (lib/captureClient · autoOpenTarget)
      await page.locator('.cv-shell .cv-head').waitFor({ timeout: 60_000 })
      await expect(page.locator('.cv-people .cv-person-row')).toHaveCount(CAPTURE_ROSTER.length + 1)
      await capture.then?.(page)
      await settled(page)
      expect(refused, 'a screenshot state sent a capture write or an unknown read').toEqual([])
      await expect(page).toHaveScreenshot(`${capture.name}.png`)
    } finally {
      await closeFrozen(context)
    }
  })
}
