// @vitest-environment jsdom
//
// The strip under the Rapport's head (ReportPreflight · RpStrip, owner picks 14 «top strip» and
// 15B, 28.10.2026): after a jump from «n offen» it names the next open point down the page, and as
// soon as everything is recorded the Abschluss band names the next step – the PDF, then the close.
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./KrokiFramingPanel', () => ({ KrokiFramingPanel: () => null }))
vi.mock('../lib/reportPdfDirect', async (orig) => ({
  ...(await orig<typeof import('../lib/reportPdfDirect')>()),
  downloadDirectReportPdf: vi.fn(async () => {}),
}))
vi.mock('../lib/ui', async (orig) => ({ ...(await orig<typeof import('../lib/ui')>()), toast: vi.fn() }))

import { ReportPreflight } from './ReportPreflight'
import { downloadDirectReportPdf } from '../lib/reportPdfDirect'
import { toast } from '../lib/ui'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import type { ReportMeta } from '../lib/workspace'

beforeAll(() => {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})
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

describe('the Abschluss band, one step earlier (#15)', () => {
  const done: ReportMeta = {
    alarmiertAt: START.toISOString(), endedAt: new Date(2026, 9, 28, 3, 48).toISOString(), einsatzleiter: 'Widmer Céline',
    kontaktpersonNone: true, summary: 'Zimmerbrand gelöscht', rueckmeldungNone: true, mittelConfirmedNone: true,
  }
  it('names the PDF as the next step once everything is recorded – no «Später» on it', () => {
    mount(done, { attendanceCount: 1, mittelCount: 0 })
    expect(strip()!.textContent).toContain(P.bandReady)
    expect(within(strip()!).getByRole('button', { name: (n) => n.includes(P.bandPdf) })).toBeTruthy()
    expect(strip()!.querySelector('.rp-strip-x')).toBeNull()
  })
  // owner pick H2 C (11.11.2026): the close is the HEAD's green tile, no longer a strip
  it('grows the green «Einsatz abschliessen» in the head once the PDF exists – and only then', async () => {
    mount(done, { attendanceCount: 1, mittelCount: 0 })
    const close = () => screen.queryByRole('button', { name: A.complete })
    expect(close()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: P.pdfFull }))
    await waitFor(() => expect(downloadDirectReportPdf).toHaveBeenCalledOnce())
    cleanup()
    mount({ ...done, reportMadeAt: new Date().toISOString() }, { attendanceCount: 1, mittelCount: 0 })
    expect(close()?.closest('.rp-head')).toBeTruthy()
    expect(strip()).toBeNull()
    expect(toast).not.toHaveBeenCalled()
    // something open again (the Kurzbericht emptied): no close in the head
    cleanup()
    mount({ ...done, summary: undefined, reportMadeAt: new Date().toISOString() }, { attendanceCount: 1, mittelCount: 0 })
    expect(close()).toBeNull()
  })
  // «Üben» (owner, 25.11.2026): the practice Einsatz makes no PDF, so it may not wait for one
  it('grows the close without a PDF where the Rapport makes no output – the practice Einsatz', () => {
    render(
      <ReportPreflight incident={INCIDENT} reportMeta={done} events={[]} noOutput
        annotatedPlanCount={0} truppCount={0} mapContentCount={0} attendanceCount={1} mittelCount={0}
        onSaveMeta={vi.fn()} onComplete={vi.fn(async () => true)} />,
    )
    expect(screen.getByRole('button', { name: A.complete }).closest('.rp-head')).toBeTruthy()
    expect(strip()).toBeNull()
  })
})

// M5, round 2 (owner, 17.11.2026): «if it's already closed, it's closed» – a CLOSED Einsatz's Rapport
// gives its room to the content: no «Nächster Schritt» band and no «noch nicht erstellt», even with
// no PDF ever made (the open Einsatz above has the band for the same record)
it('a closed Einsatz without a PDF shows no next-step band and no «Rapport noch nicht erstellt»', () => {
  render(
    <ReportPreflight incident={{ ...INCIDENT, closed_at: new Date(2026, 9, 28, 4, 0).toISOString(), is_archived: true }}
      reportMeta={{
        alarmiertAt: START.toISOString(), endedAt: new Date(2026, 9, 28, 3, 48).toISOString(), einsatzleiter: 'Widmer Céline',
        kontaktpersonNone: true, summary: 'Zimmerbrand gelöscht', rueckmeldungNone: true, mittelConfirmedNone: true,
      }}
      events={[]} annotatedPlanCount={0} truppCount={0} mapContentCount={0} attendanceCount={1} mittelCount={0}
      canEdit closed onSaveMeta={vi.fn()} onComplete={vi.fn(async () => true)} onReopen={vi.fn(async () => 'ok' as const)} />,
  )
  expect(document.body.textContent).not.toContain(P.bandReady)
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
