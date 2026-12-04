// @vitest-environment jsdom
//
// System & Wartung. Two things are pinned here.
//
// «Systemzustand» — the page's single primary status surface. Server, Datenbank, Umgebung,
// Release, Commit and Branch answer one question («läuft der Server, und welcher Stand?») and
// therefore live in one place, with two rules that were real bugs: a badge inside an already
// labelled cell is dot + state only, and the raw env string never reaches the UI.
//
// The SharePoint card. What it pins is the one thing this connector's UI exists for: an
// operator can SEE that it stopped. Everything else on the page is a number; this card is a
// promise that silence has a colour.
//
//   1. an unconfigured station reads «nicht eingerichtet» — a card that renders nothing looks
//      exactly like a card whose fetch failed, and the difference matters here;
//   2. the last SUCCESSFUL sync is the column, not the last run — a green tick standing over a
//      week of 401s is the failure the whole card is against;
//   3. an expiring Azure client secret is a warning weeks ahead, and an expired one is red.

import { render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiGet = vi.fn()
const apiPost = vi.fn()

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../lib/api')>('../lib/api')
  // ⚠️ The ARGUMENT LIST verbatim, not a fixed arity: the SharePoint sync's timeout bound is
  // behaviour under test below, and a mock that swallowed the extra arguments is what let the
  // 20 s default sit on this call unnoticed. Spreading also keeps the two-argument callers
  // (the probe) recording two arguments, so their assertions stay readable.
  return {
    ...actual,
    apiGet: (p: string) => apiGet(p),
    apiPost: (...args: Parameters<typeof actual.apiPost>) => apiPost(...args),
  }
})

// The page reads the config draft for the one thing it shows out of the document itself: the
// configured SharePoint folders. A box, so a test can put a document in it.
const { draft } = vi.hoisted(() => ({ draft: { value: {} as Record<string, unknown> } }))
vi.mock('./ConfigContext', () => ({ useConfig: () => ({ draft: draft.value }) }))
vi.mock('./SetupChecklist', () => ({ SetupChecklist: () => null }))

import { SystemView } from './SystemView'
import { ApiError, CONNECTOR_TIMEOUT_MS } from '../lib/api'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'

const C = appConfig.copy.admin.system

interface Area {
  area: string; path: string; site: string | null
  status: string; detail: string | null; objectsWithoutCoordinates: number
  imported: number; skipped: number; missing: number
  lastRunAt: string | null; lastSuccessAt: string | null
}

const area = (over: Partial<Area>): Area => ({
  area: 'plans', path: 'kp-data/plans', site: 'https://x.sharepoint.com/sites/kp',
  status: 'ok', detail: null, objectsWithoutCoordinates: 0, imported: 3, skipped: 1, missing: 0,
  lastRunAt: '2026-09-09T08:00:00Z', lastSuccessAt: '2026-09-09T08:00:00Z', ...over,
})

const SYSTEM = {
  version: { release: '0.10.0', commit: 'abcdef1234', branch: null, env: 'production' },
  database: { ok: true },
  counts: { incidents: 1, incidents_open: 0, personnel_active: 2, users: 3, reference_datasets: 4 },
  storage: null,
  integrations: null,
  connectors: [],
  monitoring: { heartbeatConfigured: true },
}

function serve(sharepoint: unknown, system: unknown = SYSTEM, progress: unknown = { running: false }) {
  apiGet.mockImplementation((p: string) =>
    Promise.resolve(
      p.startsWith('/api/sharepoint/status') ? sharepoint
      : p.startsWith('/api/sharepoint/progress') ? progress
      : system))
}

const NO_SHAREPOINT = { configured: false, credentials: false, intervalMinutes: 60, secretExpiresInDays: null, areas: [] }

beforeEach(() => { apiGet.mockReset(); apiPost.mockReset(); draft.value = {} })
afterEach(cleanup)

describe('a station that has not set the connector up', () => {
  it('says so instead of drawing an empty card', async () => {
    serve({ configured: false, credentials: false, intervalMinutes: 60, secretExpiresInDays: null, areas: [] })
    render(<SystemView />)

    expect(await screen.findByText(C.spNotSetUp)).toBeTruthy()
    expect(screen.getByText(C.spNotSetUpHint)).toBeTruthy()
  })

  it('tells a station whose keys work but whose folders are missing which half is missing', async () => {
    serve({ configured: false, credentials: true, intervalMinutes: 60, secretExpiresInDays: null, areas: [] })
    render(<SystemView />)

    expect(await screen.findByText(C.spNoSources)).toBeTruthy()
  })
})

describe('«Systemzustand» — the one primary status surface', () => {
  const noSharePoint = { configured: false, credentials: false, intervalMinutes: 60, secretExpiresInDays: null, areas: [] }

  it('states Server, Datenbank and Umgebung exactly once each', async () => {
    serve(noSharePoint)
    render(<SystemView />)

    await screen.findByText(C.reachable)
    // Each label is a cell label; no badge repeats it, and no second card restates the fact.
    expect(screen.getAllByText(C.server)).toHaveLength(1)
    expect(screen.getAllByText(C.database)).toHaveLength(1)
    expect(screen.getAllByText(C.environment)).toHaveLength(1)
    expect(screen.getAllByText(C.ok)).toHaveLength(1)
    expect(screen.getAllByText(C.production)).toHaveLength(1)
  })

  it('never shows the raw env string', async () => {
    serve(noSharePoint)
    render(<SystemView />)

    await screen.findByText(C.production)
    expect(screen.queryByText('production')).toBeNull()
  })

  it('carries the version facts in the SAME surface as the server state', async () => {
    // The point of the merge: «läuft der Server, und welcher Stand läuft da» is one question,
    // and it used to be answered by a strip plus a separate Version card further down.
    serve(noSharePoint)
    render(<SystemView />)

    const cell = (await screen.findByText(C.release)).closest('div')!
    const surface = cell.parentElement!
    for (const label of [C.server, C.database, C.environment, C.release, C.commit, C.branch]) {
      expect(within(surface).getByText(label)).toBeTruthy()
    }
    expect(within(surface).getByText('v0.10.0')).toBeTruthy()
    // Short hash in the cell, the full one on hover — forty characters would push the label out.
    expect(within(surface).getByText('abcdef1')).toBeTruthy()
    expect(screen.queryByText('abcdef1234')).toBeNull()
    // No branch reported → a dash, not an empty cell.
    expect(within(surface).getAllByText('—')).toHaveLength(1)
  })

  it('says «nicht verfügbar» in every version cell when the server reports no version', async () => {
    apiGet.mockImplementation((p: string) =>
      Promise.resolve(p.startsWith('/api/sharepoint/status') ? noSharePoint : { ...SYSTEM, version: null }))
    render(<SystemView />)

    const surface = (await screen.findByText(C.release)).closest('div')!.parentElement!
    // Release, Commit and Branch each say it — three dashes would read as three empty fields.
    expect(within(surface).getAllByText(C.notAvailable)).toHaveLength(3)
    // …and an unknown env is «Entwicklung», never a green «Produktion» by default.
    expect(within(surface).getByText(C.development)).toBeTruthy()
  })
})

// Sweep 25.11.2026: a failed login-lock read answered [], so it read as «nobody is locked».
describe('the login-lock card', () => {
  it('says «nicht verfügbar» when the server could not read the locks', async () => {
    serve(NO_SHAREPOINT, { ...SYSTEM, loginLocks: null })
    render(<SystemView />)

    const card = (await screen.findByRole('heading', { name: new RegExp(C.loginLocksTitle) })).closest('section')!
    expect(within(card).getByText(C.notAvailable)).toBeTruthy()
  })

  it('stays away while nobody is locked', async () => {
    serve(NO_SHAREPOINT, { ...SYSTEM, loginLocks: [] })
    render(<SystemView />)

    await screen.findByText(C.reachable)
    expect(screen.queryByText(C.loginLocksTitle)).toBeNull()
  })
})

// ⚠️ «Stand 05:49:20 PM» stood over a German page on every tablet left on en-US, because the
// toolbar formatted its clock with the BROWSER's locale while every other time in the Verwaltung
// is de-CH (ui · fmtDate / fmtDateTime / fmtRelTime).
describe('the toolbar', () => {
  it('states the Stand in the Verwaltung’s own 24-hour locale', async () => {
    serve(NO_SHAREPOINT)
    render(<SystemView />)

    const stand = await screen.findByText(/^Stand \d/)
    expect(stand.textContent).toMatch(/^Stand \d{2}:\d{2}:\d{2}$/)
  })
})

describe('the per-area read-out', () => {
  it('leads with the last SUCCESSFUL sync, not the last attempt', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: 400,
      areas: [
        area({}),
        area({
          area: 'geodata', path: 'gis', status: 'auth_failed', imported: 0, skipped: 0,
          detail: 'AADSTS7000222: client secret keys are expired.',
          lastRunAt: '2026-09-09T09:00:00Z', lastSuccessAt: '2026-08-02T08:00:00Z',
        }),
      ],
    })
    render(<SystemView />)

    // The name is the row's title only — the badge beside it is dot + state — so the folder
    // path is the anchor.
    expect(await screen.findByText('kp-data/plans')).toBeTruthy()
    // The failing area shows the tenant's own sentence — «AADSTS…» is the searchable half.
    expect(screen.getByText(/AADSTS7000222/)).toBeTruthy()
    expect(screen.getByText(C.spStates.auth_failed!)).toBeTruthy()
    // …and its «zuletzt erfolgreich» is the old date, not today's failed run.
    expect(screen.getByText(/02\.08\.2026/)).toBeTruthy()
  })

  it('reads a refusal as a protection, not as an error', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null,
      areas: [area({ status: 'refused', detail: 'the folder listed no usable files' })],
    })
    render(<SystemView />)

    expect(await screen.findByText(C.spStates.refused!)).toBeTruthy()
  })

  // every plan arrived, so the run is `ok` – but plans under an object without coordinates
  // surface at no Einsatz, and the card has to say so (and what fixes it)
  it('says how many objects carry plans but no coordinates', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null,
      areas: [area({ objectsWithoutCoordinates: 2 })],
    })
    render(<SystemView />)

    expect(await screen.findByText(fillTemplate(C.spNoCoords, { count: '2' }))).toBeTruthy()
  })
})

describe('the Azure client secret', () => {
  it('is counted down weeks before it lapses', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: 21,
      areas: [area({})],
    })
    render(<SystemView />)

    // the badge's own sentence – a bare /21/ also matches the clock after 21:00
    expect(await screen.findByText(fillTemplate(appConfig.copy.admin.system.spSecretExpires, { days: '21' }))).toBeTruthy()
  })

  it('says the connector has stopped once it has expired', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: -3,
      areas: [area({ status: 'auth_failed' })],
    })
    render(<SystemView />)

    expect(await screen.findByText(C.spSecretExpired)).toBeTruthy()
  })

  it('stays quiet while the date is comfortably away', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: 400,
      areas: [area({})],
    })
    render(<SystemView />)

    await screen.findByText('kp-data/plans')
    expect(screen.queryByText(C.spSecretExpired)).toBeNull()
    expect(screen.queryByText(/400/)).toBeNull()
  })
})

describe('running it by hand', () => {
  it('triggers a sync and re-reads the state afterwards', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null,
      areas: [area({})],
    })
    apiPost.mockResolvedValue({ status: 'ok', areas: {} })
    render(<SystemView />)

    fireEvent.click(await screen.findByRole('button', { name: C.spSyncNow }))

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/api/sharepoint/sync', {}, undefined, CONNECTOR_TIMEOUT_MS),
    )
    await waitFor(() => expect(screen.getByText(C.spSynced)).toBeTruthy())
    // Re-read: the whole point of the button is finding out whether it works NOW.
    expect(apiGet.mock.calls.filter(([p]) => p === '/api/sharepoint/status')).toHaveLength(2)
  })

  // The POST answers only when the LAST area is done — up to five minutes — so the card polls
  // the note the run keeps in the server's memory (16.09.2026).
  it('shows how far the running pull has got', async () => {
    serve(
      { configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null, areas: [area({})] },
      SYSTEM,
      { running: true, area: 'plans', areasDone: 0, areasTotal: 2, done: 12, total: 43 },
    )
    render(<SystemView />)

    const bar = await screen.findByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBe('12')
    expect(bar.getAttribute('aria-valuemax')).toBe('43')
    expect(screen.getByText(/12 von 43 Dateien/)).toBeTruthy()
    expect(screen.getByText(/Bereich 1 von 2/)).toBeTruthy()
    expect(screen.getByText('28 %')).toBeTruthy()
  })

  // ⚠️ Not only while THIS device is syncing: the nightly run goes through the same function, and
  // a card that looks idle while the plans are being replaced under it is the old picture.
  it('shows the nightly run without anybody pressing the button', async () => {
    serve(
      { configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null, areas: [area({})] },
      SYSTEM,
      { running: true, area: 'geodata', areasDone: 1, areasTotal: 2, done: 0, total: 0 },
    )
    render(<SystemView />)

    // no file count yet: Shell trail runs without claiming a fraction
    const bar = await screen.findByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBeNull()
    // …and it says WHICH area, even without a count («Geodaten» also names a row in the table)
    expect(document.querySelector('.adm-progress-label')?.textContent).toContain('Geodaten')
  })

  it('draws no bar while nothing is running', async () => {
    serve({ configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null, areas: [area({})] })
    render(<SystemView />)

    await screen.findByRole('button', { name: C.spSyncNow })
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('says «fehlgeschlagen» rather than silently doing nothing', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null,
      areas: [area({})],
    })
    apiPost.mockRejectedValue(new Error('nope'))
    render(<SystemView />)

    fireEvent.click(await screen.findByRole('button', { name: C.spSyncNow }))

    expect(await screen.findByText(C.spSyncFailed)).toBeTruthy()
  })

  it('does not call a timeout a failure — the run is still going', async () => {
    // ⚠️ The FWO case, 16.09.2026: a sync carrying one new 11 MB Modul 6 ran 60 s, the client
    // bound cut it at 20 s, and the Verwaltung was told «Abgleich fehlgeschlagen» over a run
    // that imported the sheet correctly. OUR clock running out says nothing about the server's.
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null,
      areas: [area({})],
    })
    const timedOut = new ApiError(0, 'Zeitüberschreitung')
    timedOut.timedOut = true
    apiPost.mockRejectedValue(timedOut)
    render(<SystemView />)

    fireEvent.click(await screen.findByRole('button', { name: C.spSyncNow }))

    expect(await screen.findByText(C.spSyncStillRunning)).toBeTruthy()
    expect(screen.queryByText(C.spSyncFailed)).toBeNull()
  })

  it('re-reads the card even when the call did not come back', async () => {
    // The row is the honest answer, and it was left standing on the PREVIOUS run's counts —
    // green — beside a red chip saying the opposite. The reload belongs in `finally`.
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null,
      areas: [area({})],
    })
    apiPost.mockRejectedValue(new Error('nope'))
    render(<SystemView />)

    fireEvent.click(await screen.findByRole('button', { name: C.spSyncNow }))

    await screen.findByText(C.spSyncFailed)
    await waitFor(() =>
      expect(apiGet.mock.calls.filter(([p]) => p === '/api/sharepoint/status')).toHaveLength(2),
    )
  })
})

describe('«Verbindung testen» — the setupOf()-gated probe (POST /api/sharepoint/probe)', () => {
  it('offers Anbindungen instead of a probe while nothing is set up at all', async () => {
    serve({ configured: false, credentials: false, intervalMinutes: 60, secretExpiresInDays: null, areas: [] })
    const onNavigate = vi.fn()
    render(<SystemView onNavigate={onNavigate} />)

    await screen.findByText(C.spNotSetUp)
    // A probe here can only fail, and the failure would teach nothing beyond «nicht eingerichtet».
    expect(screen.queryByRole('button', { name: C.spTestConnection })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: C.spOpenCredentials }))
    expect(onNavigate).toHaveBeenCalledWith('zugaenge')
  })

  it('warns rather than staying neutral once credentials exist but no folder does — and keeps the probe', async () => {
    serve({ configured: false, credentials: true, intervalMinutes: 60, secretExpiresInDays: 400, areas: [] })
    render(<SystemView />)

    const badge = (await screen.findByText(C.spNoSources)).closest('.adm-badge')
    expect(badge?.classList.contains('warn')).toBe(true)
    // The probe only needs a token, so it is offered even with zero folders configured.
    expect(screen.getByRole('button', { name: C.spTestConnection })).toBeTruthy()
  })

  it('flags a client secret with no recorded expiry, even once folders are configured', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null,
      areas: [area({})],
    })
    render(<SystemView />)

    const badge = (await screen.findByText(C.spSecretMissing)).closest('.adm-badge')
    expect(badge?.classList.contains('warn')).toBe(true)
  })

  it('reports success against the server’s own answer', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: 400,
      areas: [area({})],
    })
    apiPost.mockResolvedValue({ ok: true, detail: null })
    render(<SystemView />)

    fireEvent.click(await screen.findByRole('button', { name: C.spTestConnection }))

    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/sharepoint/probe', {}))
    expect(await screen.findByText(C.spTestOk)).toBeTruthy()
  })

  it('shows the tenant’s own sentence when the probe fails, not a generic message', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: 400,
      areas: [area({})],
    })
    apiPost.mockResolvedValue({ ok: false, detail: 'AADSTS7000222: client secret keys are expired.' })
    render(<SystemView />)

    fireEvent.click(await screen.findByRole('button', { name: C.spTestConnection }))

    expect(await screen.findByText(/AADSTS7000222/)).toBeTruthy()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// The three POLLING connectors. «Konfiguriert» is the same green sentence on a station whose
// Divera key was rotated two years ago — that silence is what these rows exist to break, and the
// staleness windows live HERE because the server serves the timestamps raw on purpose: how long
// is too long is a judgement about how often this deployment expects the connector to fire.

describe('Verbindungen — a poll says when it last actually worked', () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
  const poll = (over: Record<string, unknown>) => ({
    id: 'divera_alarms', direction: 'in', configured: true, state: 'online', detail: null,
    lastAttempt: null, lastSuccess: null, lastError: null, counts: null, ...over,
  })
  const withConnectors = (connectors: unknown[]) => ({ ...SYSTEM, connectors })
  const row = (label: string) => screen.getByText(label).closest('tr') as HTMLElement
  const tone = (label: string) => row(label).querySelector('.adm-badge')?.className

  it('names the three polls in German rather than printing their ids', async () => {
    serve(NO_SHAREPOINT, withConnectors([
      poll({}), poll({ id: 'traccar' }), poll({ id: 'divera_personnel' }),
    ]))
    render(<SystemView />)

    expect(await screen.findByText(C.connDiveraAlarms)).toBeTruthy()
    expect(screen.getByText(C.connTraccar)).toBeTruthy()
    expect(screen.getByText(C.connDiveraPersonnel)).toBeTruthy()
    expect(screen.queryByText('divera_alarms')).toBeNull()
  })

  it('reads green plus «zuletzt erfolgreich» while the poll is fresh', async () => {
    serve(NO_SHAREPOINT, withConnectors([poll({ lastSuccess: ago(4 * 60_000), lastAttempt: ago(60_000) })]))
    render(<SystemView />)

    await screen.findByText(C.connDiveraAlarms)
    expect(tone(C.connDiveraAlarms)).toContain('on')
    expect(within(row(C.connDiveraAlarms)).getByText(/4 min/)).toBeTruthy()
  })

  it('⚠️ turns amber once the last SUCCESS is older than this connector’s own window', async () => {
    // Nothing failed — the alarm poll simply has not come back for half an hour, and every fact
    // on the row would otherwise still read «online».
    serve(NO_SHAREPOINT, withConnectors([
      poll({ lastSuccess: ago(30 * 60_000) }),
      // …while the nightly Mannschaft is perfectly healthy at the same age.
      poll({ id: 'divera_personnel', lastSuccess: ago(30 * 60_000) }),
    ]))
    render(<SystemView />)

    await screen.findByText(C.connDiveraAlarms)
    expect(tone(C.connDiveraAlarms)).toContain('warn')
    expect(within(row(C.connDiveraAlarms)).getByText(C.connStale)).toBeTruthy()
    expect(tone(C.connDiveraPersonnel)).toContain('on')
  })

  it('is red with the server’s own sentence when the last attempt failed', async () => {
    serve(NO_SHAREPOINT, withConnectors([
      poll({ state: 'offline', lastSuccess: ago(60_000), lastError: '401 Unauthorized' }),
    ]))
    render(<SystemView />)

    await screen.findByText(C.connDiveraAlarms)
    expect(tone(C.connDiveraAlarms)).toContain('err')
    // translated it would lose the status code, which is the searchable half
    expect(within(row(C.connDiveraAlarms)).getByText('401 Unauthorized')).toBeTruthy()
  })

  it('says «noch nie gelaufen» rather than claiming a configured poll is online', async () => {
    serve(NO_SHAREPOINT, withConnectors([poll({ state: null })]))
    render(<SystemView />)

    expect(await screen.findByText(C.connNeverRan)).toBeTruthy()
  })

  it('gives each outbound webhook receiver its own row, so a failing one cannot hide behind a healthy one', async () => {
    const hook = (host: string, over: Record<string, unknown>) =>
      poll({ id: 'outbound_webhook', direction: 'out', detail: host, ...over })
    serve(NO_SHAREPOINT, withConnectors([
      hook('printer.example.org', {
        state: 'offline', lastAttempt: ago(5 * 60_000), lastError: 'HTTP 503', counts: { host: 'printer.example.org', event: 'incident.created' },
      }),
      hook('times.example.org', {
        lastAttempt: ago(5 * 60_000), lastSuccess: ago(5 * 60_000), counts: { host: 'times.example.org', event: 'incident.created' },
      }),
    ]))
    render(<SystemView />)

    const down = fillTemplate(C.connOutboundWebhook, { host: 'printer.example.org' })
    const up = fillTemplate(C.connOutboundWebhook, { host: 'times.example.org' })
    await screen.findByText(down)
    expect(tone(down)).toContain('err')
    expect(within(row(down)).getByText('HTTP 503')).toBeTruthy()
    // a failed one was a try, not a delivery
    expect(within(row(down)).getByText(/5 min.*incident\.created/).textContent).toBe(
      fillTemplate(C.connLastTry, { time: 'vor 5 min', event: 'incident.created' }))
    expect(tone(up)).toContain('on')
    expect(within(row(up)).getByText(/5 min.*incident\.created/).textContent).toBe(
      fillTemplate(C.connLastDelivery, { time: 'vor 5 min', event: 'incident.created' }))
  })

  it('shows a receiver whose address cannot be read as failed, by its place in the list', async () => {
    serve(NO_SHAREPOINT, withConnectors([
      poll({ id: 'outbound_webhook_unreadable', direction: 'out', state: 'offline', position: 2 }),
    ]))
    render(<SystemView />)

    const label = fillTemplate(C.connOutboundWebhook, { host: fillTemplate(C.connReceiverN, { n: 2 }) })
    await screen.findByText(label)
    expect(tone(label)).toContain('err')
    expect(within(row(label)).getByText(C.connUnreadableAddress)).toBeTruthy()
  })

  it('offers the «safe» level’s outstanding leavers as a way to the Mannschaft', async () => {
    // The whole point of `staleOutstanding`: «safe» counts a disappearance and deliberately does
    // NOT deactivate anybody, so the number has to reach a person — together with the page it is
    // settled on.
    serve(NO_SHAREPOINT, withConnectors([
      poll({
        id: 'divera_personnel',
        lastSuccess: ago(3600_000),
        counts: { trigger: 'scheduled', level: 'safe', staleOutstanding: 3 },
      }),
    ]))
    const onNavigate = vi.fn()
    render(<SystemView onNavigate={onNavigate} />)

    fireEvent.click(await screen.findByRole('button', { name: C.connLeavers.replace('{n}', '3') }))
    expect(onNavigate).toHaveBeenCalledWith('mannschaft')
  })

  it('leaves the rows that record no health alone', async () => {
    // A webhook has no «zuletzt erfolgreich» and never claimed one — a dash there would be this
    // card inventing a fact.
    serve(NO_SHAREPOINT, withConnectors([{
      id: 'divera_webhook', direction: 'in', configured: true, state: null, detail: null,
      lastAttempt: null, lastSuccess: null, lastError: null, counts: null,
    }]))
    render(<SystemView />)

    await screen.findByText(C.connDiveraWebhook)
    expect(within(row(C.connDiveraWebhook)).getByText(C.configured)).toBeTruthy()
    expect(within(row(C.connDiveraWebhook)).queryByText(C.connNeverRan)).toBeNull()
  })
})

// The folder list is READ-ONLY and comes out of the config document, not out of the last run: an
// area a station configured but the connector has never reached appears in no status table at
// all, which is exactly the case somebody opens this card to understand.
describe('the configured SharePoint folders', () => {
  beforeEach(() => {
    draft.value = {
      sharepoint: {
        intervalMinutes: 30,
        sources: [
          { area: 'plans', siteUrl: 'https://x.sharepoint.com/sites/kp', path: 'Objektplaene', ignore: ['Archiv'] },
          { area: 'geodata', driveId: 'b!abc', library: 'Dokumente', path: '' },
        ],
      },
    }
  })

  it('lists every configured folder, even while nothing is set up yet', async () => {
    serve(NO_SHAREPOINT)
    render(<SystemView />)

    expect(await screen.findByText('Objektplaene')).toBeTruthy()
    expect(screen.getByText('https://x.sharepoint.com/sites/kp')).toBeTruthy()
    // a source addressed by drive id, with no folder inside the library
    expect(screen.getByText('b!abc')).toBeTruthy()
    expect(screen.getByText(C.spSourceRoot)).toBeTruthy()
    expect(screen.getByText(C.spInterval.replace('{n}', '30'))).toBeTruthy()
    expect(screen.getByText(C.spSourceIgnored.replace('{folders}', 'Archiv'))).toBeTruthy()
  })

  it('says it is read-only and points at the documentation, without printing a command', async () => {
    serve(NO_SHAREPOINT)
    render(<SystemView />)

    expect(await screen.findByText(C.spSourcesHint)).toBeTruthy()
  })

  it('renders nothing when the document names no folder at all', async () => {
    draft.value = {}
    serve(NO_SHAREPOINT)
    render(<SystemView />)

    await screen.findByText(C.spNotSetUp)
    expect(screen.queryByText(C.spSourcesHint)).toBeNull()
  })
})
