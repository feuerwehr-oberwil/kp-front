// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

vi.mock('./ui', () => ({ confirmDialog: vi.fn(), toast: vi.fn(), dismissToast: vi.fn() }))
import { confirmDialog, toast } from './ui'
import * as deploymentConfig from './deploymentConfig'
import { useAbschluss } from './useAbschluss'
import { einsatzKey } from './reportPaper'
import type { ReportMeta } from './workspace'
import type { Trupp } from '../types'
import type { ConfirmItem } from './overlays/ConfirmCard'
import { appConfig } from '../config/appConfig'

// The Abschluss block (moved out of IncidentWorkspace 23.09.2026). The confirm → flush → handover
// order is pinned end to end in IncidentWorkspace.harness; these pin the derived values.
const args = (over: Partial<Parameters<typeof useAbschluss>[0]> = {}): Parameters<typeof useAbschluss>[0] => ({
  reportMeta: {} as ReportMeta, attendance: {}, mittel: [], openConflictCount: 0, trupps: [], openPendenzen: [], showVerlaufRow: vi.fn(), reportBeforeNachtrag: false,
  incidentMeta: { is_archived: false, status: 'offen', closed_at: null },
  media: { pendingCount: 0, flush: vi.fn(async () => {}) } as never,
  onCompleteRapport: vi.fn(async () => true),
  setMode: vi.fn(), setPanel: vi.fn(), setOfflineReadyOpen: vi.fn(), requestReportStep: vi.fn(),
  ...over,
})

describe('useAbschluss', () => {
  it('a running Einsatz monitors and freezes nothing; an archived one stops the alarm', () => {
    expect(renderHook(() => useAbschluss(args())).result.current).toMatchObject({ azMonitoring: true, azFrozenAt: undefined })
    const closed = renderHook(() => useAbschluss(args({
      incidentMeta: { is_archived: true, status: 'offen', closed_at: '2026-09-23T12:00:00Z' },
      reportMeta: { endedAt: '2026-09-23T03:30:00Z' } as ReportMeta,
    }))).result.current
    expect(closed.azMonitoring).toBe(false)
    // the Einsatzende, not the morning-after closed_at
    expect(closed.azFrozenAt).toBe(Date.parse('2026-09-23T03:30:00Z'))
  })

  // N3, 25.09.2026
  it('a close on ANOTHER device stops the alarm here, in place — no remount', () => {
    // App flips the live meta when the close is heard (useIncidentLifecycle · onIncidentClosed); the hook that
    // drives the AtemschutzAlarmHost must follow the SAME mount, not only the next open
    let meta: Parameters<typeof useAbschluss>[0]['incidentMeta'] = { is_archived: false, status: 'offen', closed_at: null }
    const h = renderHook(() => useAbschluss(args({ incidentMeta: meta })))
    expect(h.result.current.azMonitoring).toBe(true)
    meta = { is_archived: true, status: 'offen', closed_at: '2026-09-25T12:45:00Z' }
    h.rerender()
    expect(h.result.current.azMonitoring).toBe(false)
    expect(h.result.current.azFrozenAt).toBe(Date.parse('2026-09-25T12:45:00Z'))
    // …and «closed» is the backend's `is_open`: a status moved off the running ones ends it too
    expect(renderHook(() => useAbschluss(args({ incidentMeta: { is_archived: false, status: 'abgeschlossen', closed_at: null } }))).result.current.azMonitoring).toBe(false)
  })

  it('a second press while the first close runs is the same close', async () => {
    let done = (_: boolean) => {}
    const onCompleteRapport = vi.fn(() => new Promise<boolean>((r) => { done = r }))
    vi.mocked(confirmDialog).mockResolvedValue(true)
    const r = renderHook(() => useAbschluss(args({ onCompleteRapport }))).result.current
    const first = r.confirmAndComplete(), second = r.confirmAndComplete()
    await vi.waitFor(() => expect(onCompleteRapport).toHaveBeenCalled())
    // …and it is said while it takes its time
    expect(toast).toHaveBeenCalledWith(appConfig.copy.abschluss.closing, expect.objectContaining({ sticky: true }))
    done(true)
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(onCompleteRapport).toHaveBeenCalledTimes(1)
    void r.confirmAndComplete()
    await vi.waitFor(() => expect(onCompleteRapport).toHaveBeenCalledTimes(2))
  })

  it('an empty Rapport misses its Mindestangaben; no Trupps means none still out', () => {
    const r = renderHook(() => useAbschluss(args())).result.current
    expect(r.abschlussMissing.length).toBeGreaterThan(0)
    expect(r.truppsStillOut).toBe(0)
  })

  // Opening the Rapport stores nothing (owner, UX journeys sign-off, 25.11.2026): the Kroki's
  // Einsatzleiter the field shows counts as given on every door, and the close writes it
  it('counts the shown Einsatzleiter and writes it with the close, once, beside the Einsatzende', async () => {
    const shown = renderHook(() => useAbschluss(args({ shownEinsatzleiter: 'Hofer Simon' }))).result.current
    expect(shown.abschlussMissing).not.toContain('einsatzleiter')
    expect(renderHook(() => useAbschluss(args())).result.current.abschlussMissing).toContain('einsatzleiter')

    vi.mocked(confirmDialog).mockReset().mockResolvedValueOnce(true)
    const patchReportMeta = vi.fn()
    // …and the same close puts that person on the Anwesenheit (owner, sign-off of #750, 26.11.2026)
    const fileEinsatzleiterAtClose = vi.fn()
    const h = renderHook(() => useAbschluss(args({ shownEinsatzleiter: 'Hofer Simon', patchReportMeta, fileEinsatzleiterAtClose })))
    expect(fileEinsatzleiterAtClose).not.toHaveBeenCalled() // nothing before the close
    await h.result.current.confirmAndComplete()
    expect(patchReportMeta).toHaveBeenCalledTimes(1)
    expect(patchReportMeta).toHaveBeenCalledWith({ endedAt: expect.any(String), einsatzleiter: 'Hofer Simon' })
    expect(fileEinsatzleiterAtClose).toHaveBeenCalledExactlyOnceWith('Hofer Simon')

    // a Rapport that names its own Einsatzleiter keeps it
    vi.mocked(confirmDialog).mockResolvedValueOnce(true)
    const own = vi.fn()
    await renderHook(() => useAbschluss(args({
      reportMeta: { einsatzleiter: 'Muster Leo', endedAt: '2026-11-25T14:27:00Z' } as ReportMeta,
      shownEinsatzleiter: 'Hofer Simon', patchReportMeta: own, fileEinsatzleiterAtClose,
    }))).result.current.confirmAndComplete()
    expect(own).not.toHaveBeenCalled()
    expect(fileEinsatzleiterAtClose).toHaveBeenCalledTimes(1) // still the first close's only
  })

  // review of #235
  it('drains the Verlauf and audit outboxes BEFORE the handover', async () => {
    // after the archive they would be judged against a closed Einsatz
    vi.mocked(confirmDialog).mockResolvedValueOnce(true)
    const order: string[] = []
    const a = args({
      flushOutboxes: vi.fn(async () => { order.push('outboxes') }),
      onCompleteRapport: vi.fn(async () => { order.push('complete'); return true }),
    })
    const r = renderHook(() => useAbschluss(a)).result.current
    await expect(r.confirmAndComplete()).resolves.toBe(true)
    expect(order).toEqual(['outboxes', 'complete'])
  })

  // staging r6, F3
  it('marks the rows written between the confirm and the close as the Abschluss\'s own', async () => {
    vi.mocked(confirmDialog).mockResolvedValueOnce(true)
    const marks: boolean[] = []
    const seen: string[] = []
    const a = args({
      markClosing: (on) => { marks.push(on) },
      flushOutboxes: vi.fn(async () => { seen.push(`flush:${marks[marks.length - 1]}`) }),
      onCompleteRapport: vi.fn(async () => { seen.push(`close:${marks[marks.length - 1]}`); return true }),
    })
    const r = renderHook(() => useAbschluss(a)).result.current
    await expect(r.confirmAndComplete()).resolves.toBe(true)
    expect(seen).toEqual(['flush:true', 'close:true'])
    expect(marks).toEqual([true, false])
    // a failed close lifts the mark as well, and a cancelled confirm never sets it
    vi.mocked(confirmDialog).mockResolvedValueOnce(true)
    marks.length = 0
    const failing = renderHook(() => useAbschluss(args({
      markClosing: (on) => { marks.push(on) },
      onCompleteRapport: vi.fn(async () => { throw new Error('offline') }),
    }))).result.current
    await expect(failing.confirmAndComplete()).rejects.toThrow('offline')
    expect(marks).toEqual([true, false])
    vi.mocked(confirmDialog).mockResolvedValueOnce(false)
    marks.length = 0
    await renderHook(() => useAbschluss(args({ markClosing: (on) => { marks.push(on) } }))).result.current.confirmAndComplete()
    expect(marks).toEqual([])
  })

  // #227 × #235, staging integration
  it('the «beim Abschluss noch drin» rows are written under the close mark', async () => {
    // the crews question («trotzdem») — which is the confirm (FLOW.4)
    vi.mocked(confirmDialog).mockResolvedValueOnce(true)
    const marks: boolean[] = []
    const noted: boolean[] = []
    const inside = { id: 'in', no: 1, name: 'Tst', auftrag: 'loeschen', status: 'aktiv',
      entryTime: '2026-09-25T10:00:00Z', lastContactTime: '2026-09-25T10:04:00Z' } as unknown as Trupp
    const a = args({
      trupps: [inside],
      markClosing: (on) => { marks.push(on) },
      noteInsideAtClose: () => { noted.push(marks[marks.length - 1]) },
    })
    await renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()
    // written, and written while the mark was on — so they print as part of the close, not a Nachtrag
    expect(noted).toEqual([true])
  })

  it('a cancelled confirm hands nothing over and drains nothing', async () => {
    vi.mocked(confirmDialog).mockResolvedValueOnce(false)
    const a = args()
    const r = renderHook(() => useAbschluss(a)).result.current
    await expect(r.confirmAndComplete()).resolves.toBe(false)
    expect(a.media.flush).not.toHaveBeenCalled()
    expect(a.onCompleteRapport).not.toHaveBeenCalled()
  })

  /* A Trupp still ANGEMELDET at the Abschluss (24.09.2026, D1 ⑦): the Sicherungstrupp stood
     «angemeldet» to the end of the Übung, and the confirm counted only the crews inside. */
  describe('a Trupp still angemeldet is asked about first', () => {
    const A = appConfig.copy.abschluss
    const sich: Trupp = {
      id: 't6', no: 6, name: 'Muster Leo', entryPressureBar: 280, entryTime: '', lastContactTime: '',
      status: 'angemeldet', auftrag: 'sichern',
    }

    it('«Als nicht eingesetzt schliessen» stands it down only AFTER the final «Abschliessen»', async () => {
      const ask = vi.mocked(confirmDialog)
      const order: string[] = []
      ask.mockReset()
        .mockImplementationOnce(async () => { order.push('ask registered'); return true })
        .mockImplementationOnce(async () => { order.push('ask abschluss'); return true })
      const standDownTrupps = vi.fn(() => { order.push('stand down') })
      const a = args({ trupps: [sich], standDownTrupps, onCompleteRapport: vi.fn(async () => { order.push('complete'); return true }) })
      const r = renderHook(() => useAbschluss(a)).result.current
      await expect(r.confirmAndComplete()).resolves.toBe(true)
      expect(ask.mock.calls[0][0]).toMatchObject({
        message: '1 Trupp noch angemeldet (#6 Muster Leo, Sicherungstrupp).',
        // the button names the Trupp and says «weiter», the note where the close really is (B2·15)
        confirmLabel: '#6 nicht eingesetzt – weiter', altLabel: A.registeredToBoard,
        note: A.registeredNext,
        // «Zur Tafel» is the focused, filled answer — an Enter closes nothing
        safeAnswer: 'alt',
      })
      expect(standDownTrupps).toHaveBeenCalledWith(['t6'])
      expect(order).toEqual(['ask registered', 'ask abschluss', 'stand down', 'complete'])
      // every question of the chain carries a title (owner review 26.09.2026)
      expect(ask.mock.calls.map((c) => c[0].title)).toEqual([A.registeredTitle, A.confirmTitle])
    })

    it('several waiting Trupps: the button counts them and still says «weiter» (B2·15)', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce(false)
      const a = args({ trupps: [sich, { ...sich, id: 't7', no: 7, name: 'Graf Eva' }], standDownTrupps: vi.fn() })
      await renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()
      expect(ask.mock.calls[0][0]).toMatchObject({ confirmLabel: '2 Trupps nicht eingesetzt – weiter', note: A.registeredNext })
    })

    it('«schliessen», then «Abbrechen» on the Abschluss, stands NOTHING down', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
      const standDownTrupps = vi.fn()
      const a = args({ trupps: [sich], standDownTrupps })
      await expect(renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()).resolves.toBe(false)
      expect(standDownTrupps).not.toHaveBeenCalled()
      expect(a.onCompleteRapport).not.toHaveBeenCalled()
    })

    // review of #581: the `el` role closes too and cannot write the Tafel – it is still asked,
    // but without a «Zur Tafel» it could do nothing on (sweep R2, 11.11.2026)
    it('a closer that cannot stand down is asked the same question – «Abbrechen» focused, no «Zur Tafel»', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValue(true)
      const a = args({ trupps: [sich], onCompleteRapport: vi.fn(async () => true) })
      await expect(renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()).resolves.toBe(true)
      const spec = ask.mock.calls[0][0]
      // its «Trotzdem abschliessen» is the confirm (FLOW.4): the confirm's own sentence comes along
      expect(spec).toMatchObject({ title: A.registeredTitle, confirmLabel: A.insideClose, safeAnswer: 'cancel', note: `${A.boardNotYours} ${A.confirmMsg}` })
      expect(spec.altLabel).toBeUndefined()
      expect(ask).toHaveBeenCalledTimes(1)
    })

    it('«Zur Tafel» goes to the board and closes nothing', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce('alt' as never)
      const standDownTrupps = vi.fn()
      const a = args({ trupps: [sich], standDownTrupps })
      const r = renderHook(() => useAbschluss(a)).result.current
      await expect(r.confirmAndComplete()).resolves.toBe(false)
      expect(a.setMode).toHaveBeenCalledWith('atemschutz')
      expect(standDownTrupps).not.toHaveBeenCalled()
      expect(a.onCompleteRapport).not.toHaveBeenCalled()
      expect(ask).toHaveBeenCalledTimes(1)
    })

    it('dismissing the question does nothing at all', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce(false)
      const standDownTrupps = vi.fn()
      const a = args({ trupps: [sich], standDownTrupps })
      await expect(renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()).resolves.toBe(false)
      expect(standDownTrupps).not.toHaveBeenCalled()
      expect(a.setMode).not.toHaveBeenCalled()
    })

    it('is not offered while a crew is still inside — the Abschluss asks about that one first', async () => {
      const ask = vi.mocked(confirmDialog)
      // «trotzdem» on the crews-inside question closes (FLOW.4) — nothing about the waiting crew
      ask.mockReset().mockResolvedValueOnce(true)
      const standDownTrupps = vi.fn()
      const a = args({
        trupps: [sich, { ...sich, id: 'in', no: 1, auftrag: 'loeschen', status: 'aktiv', entryTime: '2026-09-23T19:00:00Z' }],
        standDownTrupps,
      })
      await renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()
      expect(ask).toHaveBeenCalledTimes(1)
      expect(ask.mock.calls[0][0].title).toBe(A.insideTitle)
      expect(standDownTrupps).not.toHaveBeenCalled()
    })

    it('asks nothing about a Trupp already out, a work squad at the vehicle, or a Reserve that was inside', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce(false)
      const a = args({
        trupps: [
          { ...sich, id: 'out', status: 'raus' },
          { ...sich, id: 'plain', kind: 'einfach', entryPressureBar: 0 },
          { ...sich, id: 'reserve', readings: [{ t: '2026-09-23T19:00:00Z', bar: 300, kind: 'entry' }] },
        ],
        standDownTrupps: vi.fn(),
      })
      await renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()
      expect(ask).toHaveBeenCalledTimes(1)
      expect(ask.mock.calls[0][0].message).not.toContain('angemeldet')
    })

    it('keeps ONE confirm across Trupp writes — the callback is not rebuilt per Kontakt', () => {
      const a = args({ trupps: [sich], standDownTrupps: vi.fn() })
      const { result, rerender } = renderHook((p: Parameters<typeof useAbschluss>[0]) => useAbschluss(p), { initialProps: a })
      const first = result.current.confirmAndComplete
      rerender({ ...a, trupps: [{ ...sich, lastContactTime: '2026-09-23T19:01:00Z' }] })
      expect(result.current.confirmAndComplete).toBe(first)
    })
  })

  /* Crews still INSIDE (staging walk-through 25.09.2026): their own first question, naming them,
     with «Zur Tafel» as the filled, focused answer — an Enter must never close over them. */
  describe('crews still inside are asked about first, by name', () => {
    const inside: Trupp = {
      id: 'in', no: 1, name: 'Muster Leo', members: ['Graf Eva'], entryPressureBar: 300,
      entryTime: '2026-09-25T10:00:00Z', lastContactTime: '2026-09-25T10:04:00Z', status: 'aktiv',
    }

    it('names them, focuses «Zur Tafel», and «Zur Tafel» closes nothing', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce('alt' as never)
      const a = args({ trupps: [inside], standDownTrupps: vi.fn() })
      await expect(renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()).resolves.toBe(false)
      expect(ask.mock.calls[0][0]).toMatchObject({
        message: '1 Trupp unter Atemschutz drin:',
        items: expect.arrayContaining([expect.objectContaining({ head: 'Muster Leo (Trupp 1)', text: 'Graf Eva' })]),
        altLabel: appConfig.copy.abschluss.registeredToBoard,
        confirmLabel: appConfig.copy.abschluss.insideClose,
        safeAnswer: 'alt',
      })
      expect(a.setMode).toHaveBeenCalledWith('atemschutz')
      expect(a.onCompleteRapport).not.toHaveBeenCalled()
    })

    // FLOW.4 (owner pick 13.11.2026): one ask, not two
    it('closing anyway IS the confirm — the Einsatz closes at once, writes no Austritt', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce(true)
      const standDownTrupps = vi.fn()
      const a = args({ trupps: [inside], standDownTrupps })
      await expect(renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()).resolves.toBe(true)
      expect(ask).toHaveBeenCalledTimes(1)
      expect(a.onCompleteRapport).toHaveBeenCalledTimes(1)
      expect(standDownTrupps).not.toHaveBeenCalled()
      // the dropped confirm's sentence rides on the crew sheet, after what the close does to the crews
      const A = appConfig.copy.abschluss
      expect(ask.mock.calls[0][0]).toMatchObject({ noteLead: A.watchEnds, note: A.confirmMsg })
    })

    // FLOW.5: the `el` closes over crews it cannot report out — told what follows, in a line of its own
    it('says the watch ends on every device, and lists the crews without marking one', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce(false)
      const second: Trupp = { ...inside, id: 'q', no: 2, name: 'Graf Eva', members: [] }
      const a = args({ trupps: [inside, second] })
      await renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()
      const A = appConfig.copy.abschluss
      const spec = ask.mock.calls[0][0]
      expect(spec.items?.slice(0, 2)).toEqual([
        { head: 'Muster Leo (Trupp 1)', text: 'Graf Eva' },
        { head: 'Graf Eva (Trupp 2)', text: '' },
      ])
      // …and because this question IS the confirm, the open Mindestangaben follow the crews as the
      // same link rows the dropped confirm showed (lead review of FLOW.4)
      expect(spec.items?.slice(2)).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Kurzbericht' })]))
      expect(spec).toMatchObject({ noteLead: A.watchEnds, note: `${A.boardNotYours} ${A.confirmMsg}` })
      expect(spec.safeAnswer).toBe('cancel')
    })

    it('a Notfall and crews inside: only the LAST question carries the confirm\'s sentence', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce(true).mockResolvedValueOnce(true)
      const a = args({ trupps: [{ ...inside, notfallAt: '2026-09-25T10:20:00Z' }], standDownTrupps: vi.fn() })
      await expect(renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()).resolves.toBe(true)
      const A = appConfig.copy.abschluss
      expect(ask.mock.calls.map((c) => [c[0].noteLead, c[0].note])).toEqual([[A.watchEnds, undefined], [A.watchEnds, A.confirmMsg]])
      // …and the second lists the crew plainly, like any other (no red mark — owner, 13.11.2026)
      expect(ask.mock.calls[1][0].items?.[0]).toEqual({ head: 'Muster Leo (Trupp 1)', text: 'Graf Eva' })
      // the first question is not the confirm: it lists the crews only
      expect(ask.mock.calls[0][0].items).toBeUndefined()
    })

    // staging r3 F4: closing over them wrote nothing, and the record ended with open sorties
    it('closing anyway writes «beim Abschluss noch drin» for each crew — before the handover, and only then', async () => {
      const ask = vi.mocked(confirmDialog)
      const order: string[] = []
      const noteInsideAtClose = vi.fn((ts: Trupp[]) => { order.push(`note ${ts.map((t) => t.id).join(',')}`) })
      ask.mockReset().mockResolvedValueOnce(true)
      const a = args({ trupps: [inside], noteInsideAtClose, onCompleteRapport: vi.fn(async () => { order.push('complete'); return true }) })
      await renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()
      expect(order).toEqual(['note in', 'complete'])
      // «Abbrechen» on the crews question: nothing written
      noteInsideAtClose.mockClear()
      ask.mockReset().mockResolvedValueOnce(false)
      await renderHook(() => useAbschluss(args({ trupps: [inside], noteInsideAtClose }))).result.current.confirmAndComplete()
      expect(noteInsideAtClose).not.toHaveBeenCalled()
    })

    it('dismissing it does nothing', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce(false)
      const a = args({ trupps: [inside] })
      await expect(renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()).resolves.toBe(false)
      expect(ask).toHaveBeenCalledTimes(1)
      expect(a.onCompleteRapport).not.toHaveBeenCalled()
    })
  })

  // N6 (staging r2): with open points the list's safe answer is the focused one
  it('with open points, «Zurück» is the focused answer and «Trotzdem abschliessen» the quiet one', async () => {
    const ask = vi.mocked(confirmDialog)
    ask.mockReset().mockResolvedValueOnce(false)
    const a = args()
    await renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()
    expect(ask.mock.calls[0][0]).toMatchObject({
      confirmLabel: appConfig.copy.abschluss.confirmAnyway,
      cancelLabel: appConfig.copy.abschluss.confirmBack,
      safeAnswer: 'cancel',
    })
  })

  // show run 23.11.2026: «Trotzdem abschliessen» in the demo wrote the pre-filled Einsatzende,
  // THEN was refused – an open Einsatz with an Ende, and one «offen» fewer in the Rapport
  it('in the demo a confirmed close is refused before anything is written', async () => {
    const demo = vi.spyOn(deploymentConfig, 'isDemoMode').mockReturnValue(true)
    vi.mocked(confirmDialog).mockReset().mockResolvedValue(true)
    const inside = { id: 'in', no: 1, name: 'Tst', auftrag: 'loeschen', status: 'aktiv',
      entryTime: '2026-09-25T10:00:00Z', lastContactTime: '2026-09-25T10:04:00Z' } as unknown as Trupp
    const a = args({ trupps: [inside], shownEinsatzleiter: 'Hofer Simon', patchReportMeta: vi.fn(), fileEinsatzleiterAtClose: vi.fn(), noteInsideAtClose: vi.fn(), markClosing: vi.fn(), flushOutboxes: vi.fn(async () => {}) })
    await expect(renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()).resolves.toBe(false)
    expect(toast).toHaveBeenCalledWith(appConfig.copy.demo.actionBlocked, expect.anything())
    for (const write of [a.patchReportMeta, a.fileEinsatzleiterAtClose, a.noteInsideAtClose, a.markClosing, a.flushOutboxes, a.media.flush, a.onCompleteRapport]) {
      expect(write).not.toHaveBeenCalled()
    }
    demo.mockRestore()
  })

  /* The sheet's rows answer themselves and the Einsatzende is pre-filled (3am sweep, 23.10.2026,
     owner's point 4): «Zeiten» stood open on almost every close because nothing ever set it. */
  describe('the «Noch offen» sheet settles points in place', () => {
    const A = appConfig.copy.abschluss
    // the Abschluss sheet's rows are all tappable ConfirmItems (no ConfirmLine – that is the crews' ask)
    type Ask = Omit<Parameters<typeof confirmDialog>[0], 'items'> & { items?: (string | ConfirmItem)[] }

    it('pre-fills an empty Einsatzende as a done row and writes it with the close, before the handover', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce(true)
      const order: string[] = []
      const patchReportMeta = vi.fn((over: Partial<ReportMeta>) => { order.push(`patch:${Object.keys(over).join()}`) })
      const a = args({ patchReportMeta, onCompleteRapport: vi.fn(async () => { order.push('complete'); return true }) })
      await expect(renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()).resolves.toBe(true)
      const spec = ask.mock.calls[0][0] as Ask
      // the Einsatzende row is the pre-filled one, already set – ONE row, in the
      // step's own place down the page (after Kontaktperson), as on the print's list (31.10.2026)
      const labels = spec.items?.map((i) => typeof i === 'string' ? i : i.label)
      expect(labels?.filter((l) => l === A.ende)).toHaveLength(1)
      expect(labels?.indexOf(A.ende)).toBe(labels!.indexOf(A.steps.kontaktperson) + 1)
      expect(spec.items?.[labels!.indexOf(A.ende)]).toMatchObject({ done: true, end: expect.stringMatching(/\d/) })
      expect(order).toEqual(['patch:endedAt', 'complete'])
      expect(patchReportMeta.mock.calls[0][0].endedAt).toMatch(/^\d{4}-/)
    })

    it('pre-fills nothing when the Ende is set, or when the Rapport may not be written', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValue(true)
      const patchReportMeta = vi.fn()
      await renderHook(() => useAbschluss(args({ patchReportMeta, reportMeta: { endedAt: '2026-10-23T20:00:00Z' } as ReportMeta }))).result.current.confirmAndComplete()
      expect(patchReportMeta).not.toHaveBeenCalled()
      // the pre-filled row is the one with «jetzt HH:MM» at its end – the plain step row reads
      // «Einsatzende» too since 28.10.2026 (it is the field that is missing)
      const prefilled = (i: NonNullable<Ask['items']>[number]) => typeof i !== 'string' && i.label === A.ende && !!i.end
      expect((ask.mock.calls[0][0] as Ask).items?.some(prefilled)).toBe(false)
      await renderHook(() => useAbschluss(args())).result.current.confirmAndComplete()
      const spec = ask.mock.calls[1][0] as Ask
      expect(spec.items?.some(prefilled)).toBe(false)
    })

    // UX pick B3·20 (25.11.2026): the tap only goes there – it wrote «jetzt» first until then, so a
    // change of the end left «Einsatzende «14:30»» and then «14:28» in the Verlauf
    it('a tap on the pre-filled Ende goes to the Rapport\'s field and writes nothing', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValueOnce(false)
      const patchReportMeta = vi.fn()
      const a = args({ patchReportMeta })
      await renderHook(() => useAbschluss(a)).result.current.confirmAndComplete()
      const ende = (ask.mock.calls[0][0] as Ask).items?.find((i) => typeof i !== 'string' && i.label === A.ende)
      if (typeof ende !== 'object' || !('onClick' in ende)) throw new Error('no Ende row')
      ende.onClick()
      expect(patchReportMeta).not.toHaveBeenCalled()
      expect(a.requestReportStep).toHaveBeenCalledWith('zeiten')
      expect(a.setMode).toHaveBeenCalledWith('rapport')
    })

    // owner pick, 23.12.2026: the paper has the old address (lib/reportPaper)
    it.each([['Schlossgasse 9', false], ['Schlossgasse 19', true]])('a paper for «Schlossgasse 9», the Einsatz at «%s»: Rapport still open = %s', async (address, open) => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValue(false)
      const reportMeta: ReportMeta = { summary: 'x', reportMadeAt: '2026-12-23T10:00:00Z', reportEinsatz: einsatzKey({ address: 'Schlossgasse 9' }) }
      await renderHook(() => useAbschluss(args({ reportMeta, incidentMeta: { is_archived: false, status: 'offen', closed_at: null, address } }))).result.current.confirmAndComplete()
      expect((ask.mock.calls[0][0] as Ask).items?.some((i) => (typeof i === 'string' ? i : i.label) === A.reportMissing)).toBe(open)
    })

    // 23.12.2026: the print's toast keeps the door it was given at the press
    it('a door kept from before a correction asks about the Rapport as it stands now', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValue(false)
      const h = renderHook(({ reportMeta }: { reportMeta: ReportMeta }) => useAbschluss(args({ reportMeta })),
        { initialProps: { reportMeta: { summary: 'alt', reportMadeAt: '2026-12-23T10:00:00Z' } as ReportMeta } })
      const kept = h.result.current.confirmAndComplete
      h.rerender({ reportMeta: { summary: 'neu' } })
      await kept()
      expect((ask.mock.calls[0][0] as Ask).items?.map((i) => typeof i === 'string' ? i : i.label)).toContain(A.reportMissing)
    })

    // UX pick B3·20: an Einsatzende the Rapport holds stays, and the sheet says so – «wieder» on a re-close
    it('says the Rapport\'s Einsatzende stays instead of «festgehalten»', async () => {
      const ask = vi.mocked(confirmDialog)
      ask.mockReset().mockResolvedValue(false)
      const reportMeta = { endedAt: '2026-11-25T13:27:00Z', reportMadeAt: '2026-11-25T13:30:00Z', kurzbericht: 'x' } as ReportMeta
      await renderHook(() => useAbschluss(args({ reportMeta }))).result.current.confirmAndComplete()
      const msgOf = (n: number) => { const s = ask.mock.calls[n][0] as Ask; return `${s.message} ${s.note ?? ''}` }
      expect(msgOf(0)).toContain('Das Einsatzende bleibt 25.11. ')
      expect(msgOf(0)).not.toContain(A.confirmMsg)
      await renderHook(() => useAbschluss(args({ reportMeta, incidentMeta: { is_archived: false, status: 'offen', closed_at: '2026-11-25T13:33:00Z' } }))).result.current.confirmAndComplete()
      expect(msgOf(1)).toContain('Der Einsatz wird wieder abgeschlossen.')
    })
  })
})
