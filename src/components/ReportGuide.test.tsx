// @vitest-environment jsdom
//
// The strip under the Rapport's head (ReportPreflight · RpStrip): after a jump from «n offen» it names the next open point down the page. As
// soon as everything is recorded the head's own button is the next step – the PDF, then the close.
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./KrokiFramingPanel', () => ({ KrokiFramingPanel: () => null }))
vi.mock('../lib/reportPdfDirect', async (orig) => ({
  ...(await orig<typeof import('../lib/reportPdfDirect')>()),
  downloadDirectReportPdf: vi.fn(async () => []),
}))
vi.mock('../lib/ui', async (orig) => ({ ...(await orig<typeof import('../lib/ui')>()), toast: vi.fn() }))
// the Alarmmeldung read answers (empty): a failed read is an open point of its own (ReportPreflight · alarmOpen)
vi.mock('../lib/incidents', async (orig) => ({
  ...(await orig<typeof import('../lib/incidents')>()),
  getIncidentMeta: vi.fn(async () => ({ text: '' })),
}))

import { ReportPreflight } from './ReportPreflight'
import { downloadDirectReportPdf } from '../lib/reportPdfDirect'
import { toast } from '../lib/ui'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import { einsatzKey } from '../lib/reportPaper'
import type { ReportMeta } from '../lib/workspace'

afterEach(cleanup)

const P = appConfig.copy.preflight
const A = appConfig.copy.abschluss
const START = new Date(2026, 9, 28, 2, 31)
const INCIDENT = {
  id: 'i1', title: 'Zimmerbrand', address: 'Schlossgasse 9', started_at: START.toISOString(), closed_at: null,
} as unknown as React.ComponentProps<typeof ReportPreflight>['incident']

const mount = (reportMeta: ReportMeta, counts = { attendanceCount: 0, mittelCount: 0 }) => render(
  <ReportPreflight incident={INCIDENT} reportMeta={reportMeta} events={[]}
    annotatedPlanCount={0} truppCount={0} mapContentCount={0} {...counts}
    onSaveMeta={vi.fn()} onComplete={vi.fn(async () => true)} />,
)
const strip = () => document.querySelector('.rp-strip') as HTMLElement | null

describe('the guide strip (#14)', () => {
  it('appears after a jump from «n offen», walks the page in order, and ✕ puts it away', async () => {
    mount({ alarmiertAt: START.toISOString() })
    expect(strip()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /\d+ offen/ }))
    const list = await screen.findByText(P.controlOpenHead)
    // page order: Kurzbericht first, «Zeiten» now called by its field, «Einsatzende»
    // the doors only – each row also carries its answer button since 10.11.2026 (EL phone sweep C6)
    const rows = [...(list.closest('.rp-control-open') as HTMLElement).querySelectorAll('.list-row')].map((b) => b.textContent)
    expect(rows.slice(0, 5)).toEqual([A.steps.kurzbericht, A.steps.einsatzleiter, A.steps.kontaktperson, A.steps.zeiten, A.steps.rueckmeldung])
    expect(A.steps.zeiten).toBe(A.ende)
    fireEvent.click(within(list.closest('.rp-control-open') as HTMLElement).getByRole('button', { name: A.steps.kurzbericht }))
    expect(strip()!.textContent).toContain(P.guideNext)
    expect(strip()!.textContent).toContain(A.steps.einsatzleiter)
    expect(strip()!.textContent).toContain(fillTemplate(P.guideLeft, { n: rows.length }))
    fireEvent.click(within(strip()!).getByRole('button', { name: new RegExp(A.steps.einsatzleiter) }))
    expect(strip()!.textContent).toContain(A.steps.kontaktperson)
    fireEvent.click(within(strip()!).getByRole('button', { name: P.guideHide }))
    expect(strip()).toBeNull()
  })
})

describe('the one PDF button, once everything is recorded', () => {
  const done: ReportMeta = {
    alarmiertAt: START.toISOString(), endedAt: new Date(2026, 9, 28, 3, 48).toISOString(), einsatzleiter: 'Widmer Céline',
    kontaktpersonNone: true, summary: 'Zimmerbrand gelöscht', rueckmeldungNone: true, mittelConfirmedNone: true,
  }
  it('fills the head button and says «PDF erstellen» – with no second control for the same PDF', () => {
    mount(done, { attendanceCount: 1, mittelCount: 0 })
    expect(screen.getByRole('button', { name: P.pdfNext }).className).toContain('primary')
    expect(strip()).toBeNull()
    cleanup()
    // something missing: the quiet tile, as it always was
    mount({ ...done, summary: undefined }, { attendanceCount: 1, mittelCount: 0 })
    expect(screen.queryByRole('button', { name: P.pdfNext })).toBeNull()
    expect(screen.getByRole('button', { name: P.pdfFull }).className).not.toContain('primary')
    cleanup()
    // a session that writes the Rapport but may not close the Einsatz makes the PDF all the same
    render(<ReportPreflight incident={INCIDENT} reportMeta={done} events={[]} annotatedPlanCount={0} truppCount={0}
      mapContentCount={0} attendanceCount={1} mittelCount={0} onSaveMeta={vi.fn()} />)
    expect(screen.getByRole('button', { name: P.pdfNext }).className).toContain('primary')
  })
  // owner pick H2 C (11.11.2026): the close is the HEAD's green tile, no longer a strip
  it('grows the green «Einsatz abschliessen» in the head once the PDF exists – and only then', async () => {
    mount(done, { attendanceCount: 1, mittelCount: 0 })
    const close = () => screen.queryByRole('button', { name: A.complete })
    expect(close()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: P.pdfNext }))
    await waitFor(() => expect(downloadDirectReportPdf).toHaveBeenCalledOnce())
    cleanup()
    mount({ ...done, reportMadeAt: new Date().toISOString() }, { attendanceCount: 1, mittelCount: 0 })
    expect(close()?.closest('.rp-head')).toBeTruthy()
    expect(screen.getByRole('button', { name: P.pdfFull }).className).not.toContain('primary')
    expect(strip()).toBeNull()
    expect(toast).not.toHaveBeenCalled()
    // a paper with another address than the Einsatz has now (owner pick, 23.12.2026): the PDF again
    cleanup()
    mount({ ...done, reportMadeAt: new Date().toISOString(), reportEinsatz: einsatzKey({ ...INCIDENT, address: 'Schlossgasse 19' }) }, { attendanceCount: 1, mittelCount: 0 })
    expect(close()).toBeNull()
    expect(screen.getByRole('button', { name: P.pdfNext })).toBeTruthy()
    // something open again (the Kurzbericht emptied): no close in the head
    cleanup()
    mount({ ...done, summary: undefined, reportMadeAt: new Date().toISOString() }, { attendanceCount: 1, mittelCount: 0 })
    expect(close()).toBeNull()
  })
})

// M5, round 2 (owner, 17.11.2026): «if it's already closed, it's closed» – a CLOSED Einsatz's Rapport
// gives its room to the content: no next step and no «noch nicht erstellt», even with
// no PDF ever made (the open Einsatz above has the filled button for the same record)
it('a closed Einsatz without a PDF shows no next step and no «Rapport noch nicht erstellt»', () => {
  render(
    <ReportPreflight incident={{ ...INCIDENT, closed_at: new Date(2026, 9, 28, 4, 0).toISOString(), is_archived: true }}
      reportMeta={{
        alarmiertAt: START.toISOString(), endedAt: new Date(2026, 9, 28, 3, 48).toISOString(), einsatzleiter: 'Widmer Céline',
        kontaktpersonNone: true, summary: 'Zimmerbrand gelöscht', rueckmeldungNone: true, mittelConfirmedNone: true,
      }}
      events={[]} annotatedPlanCount={0} truppCount={0} mapContentCount={0} attendanceCount={1} mittelCount={0}
      canEdit closed onSaveMeta={vi.fn()} onComplete={vi.fn(async () => true)} onReopen={vi.fn(async () => 'ok' as const)} />,
  )
  expect(screen.queryByRole('button', { name: P.pdfNext })).toBeNull()
  expect(document.body.textContent).not.toContain(A.reportMissing)
  expect(screen.getByText(appConfig.copy.archived.rapportClosedHint)).toBeTruthy()
})

// M5 · A (17.11.2026): an edit after the paper makes it stale – the write drops `reportMadeAt`, so
// the head stops offering the close as if the PDF were current and the close sheet lists the
// Rapport again. The app's own bookkeeping never does.
describe('an edit after the PDF', () => {
  const done: ReportMeta = {
    alarmiertAt: START.toISOString(), endedAt: new Date(2026, 9, 28, 3, 48).toISOString(), einsatzleiter: 'Widmer Céline',
    kontaktpersonNone: true, summary: 'Zimmerbrand gelöscht', rueckmeldungNone: true, mittelConfirmedNone: true,
    reportMadeAt: new Date(2026, 9, 28, 3, 50).toISOString(),
  }
  it('clears «Rapport erstellt» with the edit', () => {
    const onSaveMeta = vi.fn()
    render(
      <ReportPreflight incident={INCIDENT} reportMeta={done} events={[]}
        annotatedPlanCount={0} truppCount={0} mapContentCount={0} attendanceCount={1} mittelCount={0}
        onSaveMeta={onSaveMeta} onComplete={vi.fn(async () => true)} />,
    )
    const field = document.querySelector<HTMLTextAreaElement>('[data-step="kurzbericht"] textarea')!
    fireEvent.change(field, { target: { value: 'Zimmerbrand gelöscht, Wohnung gelüftet' } })
    const saved = onSaveMeta.mock.lastCall![0] as ReportMeta
    expect(saved.summary).toBe('Zimmerbrand gelöscht, Wohnung gelüftet')
    expect(saved.reportMadeAt).toBeUndefined()
  })
})
