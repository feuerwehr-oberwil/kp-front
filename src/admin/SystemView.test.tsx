// @vitest-environment jsdom
//
// Technik. «Systemzustand» — the page's single primary status surface. Server, Datenbank, Umgebung,
// Release, Commit and Branch answer one question («läuft der Server, und welcher Stand?») and
// therefore live in one place, with two rules that were real bugs: a badge inside an already
// labelled cell is dot + state only, and the raw env string never reaches the UI.

import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'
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

import { SystemView } from './SystemView'
import { appConfig } from './adminAppConfig'
import { fillTemplate } from '../lib/format'

const C = appConfig.copy.admin.system

const SYSTEM = {
  version: { release: '0.10.0', commit: 'abcdef1234', branch: null, env: 'production' },
  database: { ok: true },
  counts: { incidents: 1, incidents_open: 0, personnel_active: 2, users: 3, reference_datasets: 4 },
  storage: null,
  integrations: null,
  connectors: [],
  monitoring: { heartbeatConfigured: true },
}

function serve(system: unknown = SYSTEM) {
  apiGet.mockImplementation(() => Promise.resolve(system))
}

beforeEach(() => { apiGet.mockReset(); apiPost.mockReset() })
afterEach(cleanup)

it('a failed «Aktualisieren» says so and keeps the last numbers', async () => {
  serve()
  render(<SystemView />)
  await screen.findByText(C.production)
  apiGet.mockImplementation(() => Promise.reject(new Error('down')))
  fireEvent.click(screen.getByRole('button', { name: C.refresh }))
  expect(await screen.findByText(C.error)).toBeTruthy()
  expect(screen.getByText(C.production)).toBeTruthy()
})

describe('«Systemzustand» — the one primary status surface', () => {

  it('states Server, Datenbank and Umgebung exactly once each', async () => {
    serve()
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
    serve()
    render(<SystemView />)

    await screen.findByText(C.production)
    expect(screen.queryByText('production')).toBeNull()
  })

  it('carries the version facts in the SAME surface as the server state', async () => {
    // The point of the merge: «läuft der Server, und welcher Stand läuft da» is one question,
    // and it used to be answered by a strip plus a separate Version card further down.
    serve()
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
    apiGet.mockImplementation(() =>
      Promise.resolve({ ...SYSTEM, version: null }))
    render(<SystemView />)

    const surface = (await screen.findByText(C.release)).closest('div')!.parentElement!
    // Release, Commit and Branch each say it — three dashes would read as three empty fields.
    expect(within(surface).getAllByText(C.notAvailable)).toHaveLength(3)
    // …and an unknown env is «Entwicklung», never a green «Produktion» by default.
    expect(within(surface).getByText(C.development)).toBeTruthy()
  })
})

// ⚠️ «Stand 05:49:20 PM» stood over a German page on every tablet left on en-US, because the
// toolbar formatted its clock with the BROWSER's locale while every other time in the Verwaltung
// is de-CH (ui · fmtDate / fmtDateTime / fmtRelTime).
describe('the toolbar', () => {
  it('states the Stand in the Verwaltung’s own 24-hour locale', async () => {
    serve()
    render(<SystemView />)

    const stand = await screen.findByText(/^Stand \d/)
    expect(stand.textContent).toMatch(/^Stand \d{2}:\d{2}:\d{2}$/)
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
    serve(withConnectors([
      poll({}), poll({ id: 'traccar' }), poll({ id: 'divera_personnel' }),
    ]))
    render(<SystemView />)

    expect(await screen.findByText(C.connDiveraAlarms)).toBeTruthy()
    expect(screen.getByText(C.connTraccar)).toBeTruthy()
    expect(screen.getByText(C.connDiveraPersonnel)).toBeTruthy()
    expect(screen.queryByText('divera_alarms')).toBeNull()
  })

  it('reads green plus «zuletzt erfolgreich» while the poll is fresh', async () => {
    serve(withConnectors([poll({ lastSuccess: ago(4 * 60_000), lastAttempt: ago(60_000) })]))
    render(<SystemView />)

    await screen.findByText(C.connDiveraAlarms)
    expect(tone(C.connDiveraAlarms)).toContain('on')
    expect(within(row(C.connDiveraAlarms)).getByText(/4 min/)).toBeTruthy()
  })

  it('⚠️ turns amber once the last SUCCESS is older than this connector’s own window', async () => {
    // Nothing failed — the alarm poll simply has not come back for half an hour, and every fact
    // on the row would otherwise still read «online».
    serve(withConnectors([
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
    serve(withConnectors([
      poll({ state: 'offline', lastSuccess: ago(60_000), lastError: '401 Unauthorized' }),
    ]))
    render(<SystemView />)

    await screen.findByText(C.connDiveraAlarms)
    expect(tone(C.connDiveraAlarms)).toContain('err')
    // translated it would lose the status code, which is the searchable half
    expect(within(row(C.connDiveraAlarms)).getByText('401 Unauthorized')).toBeTruthy()
  })

  it('says «noch nie gelaufen» rather than claiming a configured poll is online', async () => {
    serve(withConnectors([poll({ state: null })]))
    render(<SystemView />)

    expect(await screen.findByText(C.connNeverRan)).toBeTruthy()
  })

  it('gives each outbound webhook receiver its own row, so a failing one cannot hide behind a healthy one', async () => {
    const hook = (host: string, over: Record<string, unknown>) =>
      poll({ id: 'outbound_webhook', direction: 'out', detail: host, ...over })
    serve(withConnectors([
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
    serve(withConnectors([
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
    serve(withConnectors([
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
    serve(withConnectors([{
      id: 'divera_webhook', direction: 'in', configured: true, state: null, detail: null,
      lastAttempt: null, lastSuccess: null, lastError: null, counts: null,
    }]))
    render(<SystemView />)

    await screen.findByText(C.connDiveraWebhook)
    expect(within(row(C.connDiveraWebhook)).getByText(C.configured)).toBeTruthy()
    expect(within(row(C.connDiveraWebhook)).queryByText(C.connNeverRan)).toBeNull()
  })
})

