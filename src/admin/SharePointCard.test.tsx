// @vitest-environment jsdom
//
// The SharePoint card. What it pins is the one thing this connector's UI exists for: an
// operator can SEE that it stopped. Everything else on the page is a number; this card is a
// promise that silence has a colour.
//
//   1. the last SUCCESSFUL sync is the column, not the last run — a green tick standing over a
//      week of 401s is the failure the whole card is against;
//   2. an expiring Azure client secret is a warning weeks ahead, and an expired one is red.

import { useCallback, useState } from 'react'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiGet = vi.fn()
const apiPost = vi.fn()

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../lib/api')>('../lib/api')
  // the argument list verbatim: the sync's timeout bound is behaviour under test below
  return {
    ...actual,
    apiGet: (p: string) => apiGet(p),
    apiPost: (...args: Parameters<typeof actual.apiPost>) => apiPost(...args),
  }
})

import { SharePointCard, type SharePointStatus } from './SharePointCard'
import { ApiError, CONNECTOR_TIMEOUT_MS } from '../lib/api'
import { useReadOnMount } from '../lib/firstReads'
import { appConfig } from './adminAppConfig'
import { fillTemplate } from '../lib/format'

const C = appConfig.copy.admin.system

/** The card as ConnectionsView holds it: the status is read outside, and read again on demand. */
function Host() {
  const [status, setStatus] = useState<SharePointStatus | null>(null)
  const load = useCallback(async () => setStatus(await apiGet('/api/sharepoint/status')), [])
  useReadOnMount(load)
  return <SharePointCard status={status} failed={false} onReload={load} />
}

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

function serve(sharepoint: unknown, progress: unknown = { running: false }) {
  apiGet.mockImplementation((p: string) => Promise.resolve(p.startsWith('/api/sharepoint/progress') ? progress : sharepoint))
}

beforeEach(() => { apiGet.mockReset(); apiPost.mockReset() })
afterEach(cleanup)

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
    render(<Host />)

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
    render(<Host />)

    expect(await screen.findByText(C.spStates.refused!)).toBeTruthy()
  })

  // every plan arrived, so the run is `ok` – but plans under an object without coordinates
  // surface at no Einsatz, and the card has to say so (and what fixes it)
  it('says how many objects carry plans but no coordinates', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null,
      areas: [area({ objectsWithoutCoordinates: 2 })],
    })
    render(<Host />)

    expect(await screen.findByText(fillTemplate(C.spNoCoords, { count: '2' }))).toBeTruthy()
  })
})

describe('the Azure client secret', () => {
  it('is counted down weeks before it lapses', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: 21,
      areas: [area({})],
    })
    render(<Host />)

    // the badge's own sentence – a bare /21/ also matches the clock after 21:00
    expect(await screen.findByText(fillTemplate(appConfig.copy.admin.system.spSecretExpires, { days: '21' }))).toBeTruthy()
  })

  it('says the connector has stopped once it has expired', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: -3,
      areas: [area({ status: 'auth_failed' })],
    })
    render(<Host />)

    expect(await screen.findByText(C.spSecretExpired)).toBeTruthy()
  })

  it('stays quiet while the date is comfortably away', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: 400,
      areas: [area({})],
    })
    render(<Host />)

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
    render(<Host />)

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
      { running: true, area: 'plans', areasDone: 0, areasTotal: 2, done: 12, total: 43 },
    )
    render(<Host />)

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
      { running: true, area: 'geodata', areasDone: 1, areasTotal: 2, done: 0, total: 0 },
    )
    render(<Host />)

    // no file count yet: Shell trail runs without claiming a fraction
    const bar = await screen.findByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBeNull()
    // …and it says WHICH area, even without a count («Geodaten» also names a row in the table)
    expect(document.querySelector('.adm-progress-label')?.textContent).toContain('Geodaten')
  })

  it('draws no bar while nothing is running', async () => {
    serve({ configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null, areas: [area({})] })
    render(<Host />)

    await screen.findByRole('button', { name: C.spSyncNow })
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('says «fehlgeschlagen» rather than silently doing nothing', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: null,
      areas: [area({})],
    })
    apiPost.mockRejectedValue(new Error('nope'))
    render(<Host />)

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
    render(<Host />)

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
    render(<Host />)

    fireEvent.click(await screen.findByRole('button', { name: C.spSyncNow }))

    await screen.findByText(C.spSyncFailed)
    await waitFor(() =>
      expect(apiGet.mock.calls.filter(([p]) => p === '/api/sharepoint/status')).toHaveLength(2),
    )
  })
})

describe('«Verbindung testen» (POST /api/sharepoint/probe)', () => {
  it('warns rather than staying neutral once credentials exist but no folder does — and keeps the probe', async () => {
    serve({ configured: false, credentials: true, intervalMinutes: 60, secretExpiresInDays: 400, areas: [] })
    render(<Host />)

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
    render(<Host />)

    const badge = (await screen.findByText(C.spSecretMissing)).closest('.adm-badge')
    expect(badge?.classList.contains('warn')).toBe(true)
  })

  it('reports success against the server’s own answer', async () => {
    serve({
      configured: true, credentials: true, intervalMinutes: 60, secretExpiresInDays: 400,
      areas: [area({})],
    })
    apiPost.mockResolvedValue({ ok: true, detail: null })
    render(<Host />)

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
    render(<Host />)

    fireEvent.click(await screen.findByRole('button', { name: C.spTestConnection }))

    expect(await screen.findByText(/AADSTS7000222/)).toBeTruthy()
  })
})
