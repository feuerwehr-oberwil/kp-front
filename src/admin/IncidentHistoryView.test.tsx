// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Deleting an Einsatz takes its Verlauf, Prüfkette and media with it for good, so its guard is a
// modal (ConfirmCard) and not the inline Ja/Nein the re-creatable config rows use (A2, UX sweep).
const { listAllIncidents, deleteIncident } = vi.hoisted(() => ({ listAllIncidents: vi.fn(), deleteIncident: vi.fn() }))
vi.mock('../lib/incidents', () => ({ listAllIncidents, deleteIncident }))
// the Einsatz-Ablage's status; refused = not switched on (no column)
const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }))
vi.mock('../lib/api', () => ({ apiGet, apiPost }))
apiGet.mockRejectedValue(new Error('403'))

import { IncidentHistoryView } from './IncidentHistoryView'
import { appConfig } from './adminAppConfig'
import { fillTemplate } from '../lib/format'

const C = appConfig.copy.admin.incidentHistory
const closed = {
  id: 'inc-1', title: 'Brand Gewerbe', address: null, type: null, source: 'manual', status: 'closed',
  is_archived: true, closed_at: '2026-10-01T10:00:00Z', is_exercise: false, report_done_at: null,
  started_at: '2026-10-01T08:00:00Z', updated_at: '2026-10-01T10:00:00Z',
}

afterEach(cleanup)

describe('IncidentHistoryView — deleting an Einsatz', () => {
  it('opens a modal on the first tap and deletes nothing until it is confirmed', async () => {
    listAllIncidents.mockResolvedValue([closed])
    deleteIncident.mockResolvedValue(undefined)
    render(<IncidentHistoryView />)
    fireEvent.click(await screen.findByLabelText(fillTemplate(C.deleteAria, { title: closed.title })))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain(fillTemplate(C.deleteQuestion, { title: closed.title }))
    expect(deleteIncident).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText(appConfig.copy.admin.common2.cancel))
    expect(deleteIncident).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText(fillTemplate(C.deleteAria, { title: closed.title })))
    const again = await screen.findByRole('alertdialog')
    fireEvent.click(Array.from(again.querySelectorAll('button')).find((b) => b.textContent === C.delete)!)
    await waitFor(() => expect(deleteIncident).toHaveBeenCalledWith('inc-1'))
  })
})

// «MANUAL» printed the stored slug, and an Übung – the one kind that deletes while open – looked
// like every other row (sweep F.5, 23.10.2026)
describe('IncidentHistoryView — what a row says', () => {
  it('names the Herkunft in words, keeps an unknown slug, and marks an Übung', async () => {
    listAllIncidents.mockResolvedValue([
      closed,
      { ...closed, id: 'inc-2', title: 'Übung Steiger', source: 'pager-x', is_exercise: true },
    ])
    render(<IncidentHistoryView />)
    expect(await screen.findByText(C.sources.manual)).toBeTruthy()
    expect(screen.getByText('pager-x')).toBeTruthy()
    expect(screen.queryByText('manual')).toBeNull()
    expect(screen.getAllByText(appConfig.copy.exerciseBadge)).toHaveLength(1)
  })
})

// Astra hunt kp-front-X5: the KP says «Einsatz 14» – KP Rück's number finds the hand-over
describe('IncidentHistoryView — the search', () => {
  it.each([
    { source: 'kp-rueck', source_number: 'E-142' },
    { source: 'divera', kp_rueck_numbers: ['E-142'] },
  ])('finds a hand-over by its card number when $source opened it', async (origin) => {
    listAllIncidents.mockResolvedValue([
      closed,
      { ...closed, id: 'inc-2', title: 'BMA Schulhaus', ...origin },
    ])
    render(<IncidentHistoryView />)
    await screen.findByText('BMA Schulhaus')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'e-142' } })
    expect(screen.getByText('BMA Schulhaus')).toBeTruthy()
    expect(screen.queryByText(closed.title)).toBeNull()
  })
})

// ENT.9 (17.11.2026): a reopen keeps `closed_at`, so «closed» is `is_archived` – a running reopened
// Einsatz reads «offen» and offers no «Löschen» (the server would answer 409)
describe('IncidentHistoryView — a reopened Einsatz', () => {
  it('reads open and offers no delete while it runs again', async () => {
    listAllIncidents.mockResolvedValue([{ ...closed, is_archived: false, status: 'open' }])
    render(<IncidentHistoryView />)
    await screen.findByText(closed.title)
    expect(document.querySelector('.adm-badge-state')?.textContent).toBe(C.open)
    expect(screen.queryByText(C.closed)).toBeNull()
    expect(screen.queryByLabelText(fillTemplate(C.deleteAria, { title: closed.title }))).toBeNull()
    expect(screen.getByText(C.deleteOpenHint)).toBeTruthy()
  })
})

// The Einsatz-Ablage (docs/incident-archive.md): «abgelegt / ausstehend / Fehler: …» per Einsatz,
// and the one way out of a Fehler
describe('IncidentHistoryView – the Ablage column', () => {
  const A = C.archive
  const row = {
    incidentId: 'inc-1', destination: 'sp', state: 'failed', attempts: 1, nextAttemptAt: null,
    lastError: 'folder Fotoarchiv does not exist', deliveredAt: null, folders: [], reportVersions: 0, filedMedia: 0,
  }

  it('is not there while the Ablage is off', async () => {
    listAllIncidents.mockResolvedValue([closed])
    apiGet.mockResolvedValueOnce({ enabled: false, deliveries: [] })
    render(<IncidentHistoryView />)
    await screen.findByText(closed.title)
    expect(screen.queryByText(A.column)).toBeNull()
  })

  it('does not claim an empty delivery was filed, even if folders were created', async () => {
    listAllIncidents.mockResolvedValue([closed])
    apiGet.mockResolvedValueOnce({ enabled: true, deliveries: [{
      ...row, state: 'delivered', folders: ['Einsätze/2026/empty'],
    }] })
    render(<IncidentHistoryView />)
    expect(await screen.findByText('keine Dateien zum Ablegen')).toBeTruthy()
    expect(screen.queryByText(A.states.delivered)).toBeNull()
    expect(screen.queryByText(A.noReport)).toBeNull()
  })

  it.each([{ reportVersions: 1, filedMedia: 0 }, { reportVersions: 0, filedMedia: 2 }])(
    'confirms a nonempty delivery and only flags a missing PDF when appropriate: %j',
    async (files) => {
      listAllIncidents.mockResolvedValue([closed])
      apiGet.mockResolvedValueOnce({ enabled: true, deliveries: [{ ...row, state: 'delivered', ...files }] })
      render(<IncidentHistoryView />)
      expect(await screen.findByText(A.states.delivered)).toBeTruthy()
      expect(!!screen.queryByText(A.noReport)).toBe(files.reportVersions === 0)
    },
  )

  it('sends one retry while the first still runs', async () => {
    listAllIncidents.mockResolvedValue([closed])
    apiGet.mockResolvedValue({ enabled: true, deliveries: [row] })
    apiPost.mockReset().mockReturnValue(new Promise(() => {}))
    render(<IncidentHistoryView />)
    const retry = await screen.findByText(appConfig.copy.admin.common.retry)
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(apiPost).toHaveBeenCalledTimes(1)
  })

  it('says Fehler with the reason and retries that Einsatz', async () => {
    listAllIncidents.mockResolvedValue([closed, { ...closed, id: 'inc-2', title: 'Übung Steiger', is_exercise: true }])
    apiGet.mockResolvedValue({ enabled: true, deliveries: [row] })
    apiPost.mockResolvedValue({ retried: 1 })
    render(<IncidentHistoryView />)
    expect(await screen.findByText(A.column)).toBeTruthy()
    expect(screen.getByText(A.states.failed)).toBeTruthy()
    expect(screen.getByText(row.lastError)).toBeTruthy()
    expect(screen.getByText(A.exercise)).toBeTruthy()
    fireEvent.click(screen.getByText(appConfig.copy.admin.common.retry))
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/api/admin/incident-archive/retry', { incidentId: 'inc-1' }))
    apiGet.mockRejectedValue(new Error('403'))
  })
})
