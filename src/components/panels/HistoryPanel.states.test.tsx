// @vitest-environment jsdom
// «Alle Einsätze» tells loading, offline, failed and empty apart (duck sweep LISTS.1, 17.11.2026):
// the FU in the cellar read «Noch keine Einsätze» offline and took yesterday's Einsatz for gone.
// Its rows carry the menu's red Atemschutz word (LISTS.2), and every lifecycle confirm names the
// Einsatz it acts on (LISTS.11).
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
import { ApiError } from '../../lib/api'
import type { IncidentMeta } from '../../lib/incidents'

const listIncidents = vi.fn()
const readCachedIncidentList = vi.fn()
const confirmDialog = vi.fn(async (_o: unknown) => false)
vi.mock('../../lib/ui', async (orig) => ({
  ...(await orig<typeof import('../../lib/ui')>()),
  confirmDialog: (o: unknown) => confirmDialog(o),
}))
vi.mock('../../lib/incidents', async (orig) => ({
  ...(await orig<typeof import('../../lib/incidents')>()),
  listAllIncidents: () => listIncidents(),
  readCachedIncidentList: () => readCachedIncidentList(),
}))

import { HistoryPanel } from './HistoryPanel'

const meta = (over: Partial<IncidentMeta>): IncidentMeta => ({
  id: 'a1', divera_id: null, title: 'Zimmerbrand', type: null, priority: null, address: 'Schlossgasse 9', lat: null, lng: null,
  status: 'offen', source: 'manual', source_ref: null, auto_opened: false, started_at: '2026-11-16T23:58:00Z',
  closed_at: null, is_archived: false, is_exercise: false, report_done_at: null, ...over,
} as IncidentMeta)
const h = appConfig.copy.history

afterEach(() => { cleanup(); listIncidents.mockReset(); readCachedIncidentList.mockReset(); confirmDialog.mockClear() })

describe('«Alle Einsätze» list states', () => {
  it('loading is not empty', () => {
    listIncidents.mockReturnValue(new Promise(() => {}))
    render(<HistoryPanel onClose={() => {}} onOpen={() => {}} />)
    expect(screen.getByText(h.loading)).toBeTruthy()
    expect(screen.queryByText(h.empty)).toBeNull()
  })

  it('offline shows the cached running list, says what is missing, and offers a retry', async () => {
    listIncidents.mockRejectedValue(new ApiError(0, 'Netzwerkfehler'))
    readCachedIncidentList.mockResolvedValue([meta({ atemschutz_due: [{ id: 't1', name: 'Trupp 1', reason: 'contact' }] })])
    render(<HistoryPanel onClose={() => {}} onOpen={() => {}} />)
    expect(await screen.findByText(h.offlineCached)).toBeTruthy()
    expect(screen.getByText('Zimmerbrand')).toBeTruthy()
    // a cached alarm tier is as old as the cache – never shown as if it were now
    expect(screen.queryByText(appConfig.copy.atemschutz.foreign.mark)).toBeNull()
    expect(screen.queryByText(h.empty)).toBeNull()
    listIncidents.mockResolvedValue([])
    fireEvent.click(screen.getByRole('button', { name: h.retry }))
    expect(await screen.findByText(h.empty)).toBeTruthy()
  })

  it('offline with nothing cached says so – not «Noch keine Einsätze»', async () => {
    listIncidents.mockRejectedValue(new ApiError(0, 'Netzwerkfehler'))
    readCachedIncidentList.mockResolvedValue([])
    render(<HistoryPanel onClose={() => {}} onOpen={() => {}} />)
    expect(await screen.findByText(h.offlineNothing)).toBeTruthy()
    expect(screen.queryByText(h.empty)).toBeNull()
  })

  it('a refusal is a failure with a retry, not an empty list', async () => {
    listIncidents.mockRejectedValue(new ApiError(500, 'kaputt'))
    render(<HistoryPanel onClose={() => {}} onOpen={() => {}} />)
    expect(await screen.findByText(h.loadFailed)).toBeTruthy()
    expect(screen.getByRole('button', { name: h.retry })).toBeTruthy()
    expect(screen.queryByText(h.empty)).toBeNull()
  })
})

describe('«Alle Einsätze» rows', () => {
  it('a running Einsatz with a Trupp at the alarm tier carries the red word, as in the menu', async () => {
    listIncidents.mockResolvedValue([meta({ atemschutz_due: [{ id: 't1', name: 'Trupp 1', reason: 'contact' }] })])
    render(<HistoryPanel onClose={() => {}} onOpen={() => {}} />)
    expect(await screen.findByText(appConfig.copy.atemschutz.foreign.mark)).toBeTruthy()
  })

  it('«Wieder öffnen» and «Löschen» confirm by naming the Einsatz', async () => {
    listIncidents.mockResolvedValue([meta({ is_archived: true, is_exercise: true, exercise_since_creation: true, status: 'abgeschlossen' } as Partial<IncidentMeta>)])
    render(<HistoryPanel onClose={() => {}} onOpen={() => {}} onArchive={async () => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: h.reactivate }))
    fireEvent.click(screen.getByRole('button', { name: h.deleteConfirmTitle }))
    await waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(2))
    for (const [o] of confirmDialog.mock.calls) {
      expect((o as { subject: { head: string } }).subject.head).toBe('Zimmerbrand · Übung')
    }
  })
})

// mock picks kpf-05 A and kpf-06 B (13.12.2026): the KP Rück number on the card, and how much the
// search looked through
describe('«Alle Einsätze» – KP Rück number and the searched count', () => {
  it('a KP Rück hand-over leads its place with «KP Rück · Einsatz 14»; another source does not', async () => {
    listIncidents.mockResolvedValue([
      meta({ id: 'r', title: 'Wasser im Keller', source: 'kp-rueck', source_number: '14', kp_rueck_numbers: ['14'], address: 'Langegasse 8' }),
      meta({ id: 'joined', title: 'Brand', source: 'divera', source_number: '91', kp_rueck_numbers: ['16'] }),
      meta({ id: 's', title: 'Wasser im Keller', source: 'kp-rueck', source_number: 'Einsatz 15' }),
      meta({ id: 'e', title: 'BMA Schulhaus', source: 'kp-rueck', source_number: 'E-142' }),
      meta({ id: 'd', title: 'BMA', source: 'divera', source_number: '7' }),
    ])
    render(<HistoryPanel onClose={() => {}} onOpen={() => {}} />)
    expect(await screen.findByText('KP Rück · Einsatz 14')).toBeTruthy()
    // the sender's number is free text: one that names itself gets no second «Einsatz»
    expect(screen.getByText('KP Rück · Einsatz 15')).toBeTruthy()
    expect(screen.getByText('KP Rück · Einsatz 16')).toBeTruthy()
    expect(screen.getByText('KP Rück · E-142')).toBeTruthy()
    expect(screen.queryByText('KP Rück · Einsatz 7')).toBeNull()
    // …and the search finds a card by what it shows, as by the raw number
    fireEvent.change(screen.getByPlaceholderText(h.searchPlaceholder), { target: { value: 'Einsatz 14' } })
    expect(screen.getByText('KP Rück · Einsatz 14')).toBeTruthy()
    expect(screen.queryByText('KP Rück · E-142')).toBeNull()
  })

  it('one Einsatz in a narrowed window is «gesucht in 1 Einsatz»', async () => {
    listIncidents.mockResolvedValue([meta({ id: 'a' })])
    render(<HistoryPanel onClose={() => {}} onOpen={() => {}} windowDays={7} />)
    await screen.findAllByText('Zimmerbrand')
    fireEvent.change(screen.getByPlaceholderText(h.searchPlaceholder), { target: { value: 'Bruderholz' } })
    expect(screen.getByText('Keine Treffer für «Bruderholz» – gesucht in 1 Einsatz.')).toBeTruthy()
  })

  it('«Keine Treffer» names the whole history it searched – and only that', async () => {
    listIncidents.mockResolvedValue([meta({ id: 'a' }), meta({ id: 'b' }), meta({ id: 'c' })])
    render(<HistoryPanel onClose={() => {}} onOpen={() => {}} />)
    await screen.findAllByText('Zimmerbrand')
    fireEvent.change(screen.getByPlaceholderText(h.searchPlaceholder), { target: { value: 'Bruderholz' } })
    expect(screen.getByText('Keine Treffer für «Bruderholz» – gesucht in allen 3 Einsätzen.')).toBeTruthy()
  })
})
