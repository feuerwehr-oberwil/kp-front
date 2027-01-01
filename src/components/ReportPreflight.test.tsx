// @vitest-environment jsdom
import { useEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ReportPreflight } from './ReportPreflight'
import { Overlays } from '../lib/ui'
import { appConfig } from '../config/appConfig'
import type { IncidentMeta } from '../lib/incidents'
import { downloadBlankSheet } from '../lib/blankSheet'
import { downloadDirectReportPdf, downloadHandoverSheetPdf, handoverPartOf, signedPartOf } from '../lib/reportPdfDirect'
import { sha256Hex, type ReportSignature, type SignatureStrokes } from '../lib/reportSignature'
import type { HandoverSignature } from '../lib/handover'
import { fetchPrintStatus } from '../lib/printRelay'
import { getIncidentMeta } from '../lib/incidents'
import { setDeviceName } from '../lib/deviceName'
import { savePrefs } from '../lib/prefs'
import type { ReportMeta, SaveReportMeta } from '../lib/workspace'
import type { Person, Trupp } from '../types'

// The «Angaben fehlen noch» ask in front of the Rapport-PDF (14.09.): it used to list the open
// points as plain text, so the operator closed it and hunted for the section. Each point is now a
// row that goes there — the same jump the «noch offen» chip makes — and going there is NOT going
// ahead. Pinned: the rows are there, tapping one closes the ask, scrolls the sheet to the step and
// focuses its field, and no PDF was made.

vi.mock('../lib/blankSheet', () => ({ downloadBlankSheet: vi.fn(async () => {}) }))
vi.mock('../lib/reportPdfDirect', async (orig) => {
  const real = await orig<typeof import('../lib/reportPdfDirect')>()
  // spied, not replaced: a signature test reads back what the Rapport hashes
  return { ...real, downloadDirectReportPdf: vi.fn(async () => []), downloadHandoverSheetPdf: vi.fn(async () => []), signedPartOf: vi.fn(real.signedPartOf) }
})
// no station printer here: the relay answers «not configured», so the head carries the PDF only
// the live crop is a MapLibre map, which jsdom cannot draw
vi.mock('./KrokiFramingPanel', () => ({ KrokiFramingPanel: () => null }))
// the pad draws on a canvas jsdom cannot press: a button stands in for one stroke (the drawn
// signatures of the lines stay the real <SignatureImage>)
vi.mock('./SignaturePad', async (orig) => ({
  ...(await orig<typeof import('./SignaturePad')>()),
  SignaturePad: ({ onChange }: { onChange: (s: SignatureStrokes) => void }) => (
    <button data-testid="pad" onClick={() => onChange({ w: 100, h: 40, d: [[0, 0, 10, 10]] })} />
  ),
}))
vi.mock('../lib/printRelay', async (orig) => ({
  ...(await orig<typeof import('../lib/printRelay')>()),
  fetchPrintStatus: vi.fn(async () => null),
}))
vi.mock('../lib/incidents', async (orig) => ({
  ...(await orig<typeof import('../lib/incidents')>()),
  verifyChain: vi.fn(async () => ({ intact: true, broken_at_seq: null, count: 0, head: null })),
  getIncidentMeta: vi.fn(async () => ({ text: '' })),
}))
vi.mock('../lib/replay', async (orig) => ({
  ...(await orig<typeof import('../lib/replay')>()),
  loadReplay: vi.fn(async () => ({ events: [] })),
}))

const A = appConfig.copy.abschluss
const P = appConfig.copy.preflight

const incident: IncidentMeta = {
  id: 'inc-1', divera_id: null, title: 'Brand klein', type: null, priority: null, address: null,
  lat: null, lng: null, status: 'open', source: 'manual', source_ref: null, auto_opened: false,
  started_at: '2026-09-14T08:00:00.000Z', closed_at: null, is_archived: false, is_exercise: false,
  report_done_at: null, workspace_rev: 1, created_by: null,
  created_at: '2026-09-14T08:00:00.000Z', updated_at: '2026-09-14T08:00:00.000Z',
}

const scrollTo = vi.fn()
beforeEach(() => {
  scrollTo.mockReset()
  vi.mocked(downloadDirectReportPdf).mockClear()
  // jsdom has no scrollTo on elements, and the jump measures a frame after switching tabs —
  // run the frames now so the whole jump lands inside the click
  Element.prototype.scrollTo = scrollTo as unknown as Element['scrollTo']
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0 })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('ReportPreflight · the PDF with missing Mindestangaben', () => {
  it('marks a refused photo separately from photos still waiting for upload', async () => {
    render(<ReportPreflight incident={incident} reportMeta={{}} events={[]}
      annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={() => {}}
      attachments={[{ id: 'photo', url: 'blob:photo', at: incident.created_at }]} attachmentStatus={() => 'failed'} />)
    await act(async () => {})
    expect(document.querySelector('.report-att .jr-media-state.failed')?.textContent).toBe(appConfig.copy.journal.mediaFailed)
  })

  it('explains the PDF needs a connection and enables it on reconnect', async () => {
    render(<><Overlays /><ReportPreflight incident={incident} reportMeta={{}} events={[]}
      annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={() => {}} /></>)
    try {
      await act(async () => { window.dispatchEvent(new Event('offline')) })
      const button = screen.getByRole<HTMLButtonElement>('button', { name: P.pdfOffline })
      expect(button.getAttribute('aria-disabled')).toBe('true')
      expect(button.textContent).toContain(P.pdfOfflineShort)
      // the button says why; a tap opens nothing, not even the ask about the open points
      await act(async () => { fireEvent.click(button) })
      expect(screen.queryByRole('alertdialog')).toBeNull()
    } finally {
      await act(async () => { window.dispatchEvent(new Event('online')) })
    }
    expect(screen.getByRole<HTMLButtonElement>('button', { name: P.pdfFull }).hasAttribute('aria-disabled')).toBe(false)
  })

  it('starts no PDF when the connection goes while the ask is open', async () => {
    vi.mocked(downloadDirectReportPdf).mockClear()
    render(<><Overlays /><ReportPreflight incident={incident} reportMeta={{}} events={[]}
      annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={() => {}} /></>)
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.pdfFull })) })
    const go = within(screen.getByRole('alertdialog')).getByRole('button', { name: P.pdfFull })
    try {
      await act(async () => { window.dispatchEvent(new Event('offline')) })
      await act(async () => { fireEvent.click(go) })
      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(downloadDirectReportPdf).not.toHaveBeenCalled()
    } finally {
      await act(async () => { window.dispatchEvent(new Event('online')) })
    }
  })

  it('lists the open points as rows; tapping one closes the ask and jumps to the step without a PDF', async () => {
    render(
      <>
        <Overlays />
        <ReportPreflight
          incident={incident} reportMeta={{}} events={[]}
          annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1}
          onSaveMeta={() => {}}
        />
      </>,
    )
    // ⚠️ Settle, then query ONCE: no findBy/waitFor polling. The mocked loaders (chain, Einsatz
    // text) resolve at once; flushed inside act() the button is simply there. A failing role query
    // renders the whole document into its error before a second, successful one would run. There is no
    // race here, only CPU: ~0.5 s idle, the first role query in a worker alone ~0.2 s (jsdom's
    // getComputedStyle warming up). It crossed the 5 s limit (5.1 s) on a machine running several
    // full suites at once (25.09.2026); the dropped work is a third of it.
    await act(async () => {})
    const pdf = screen.getByRole('button', { name: P.pdfFull })
    await act(async () => { fireEvent.click(pdf) })

    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain(appConfig.copy.preflight.exportIncompleteTitle)
    // the open point is a BUTTON in the list, not a bullet
    const row = within(dialog).getByRole('button', { name: A.steps.kurzbericht })
    expect(row.closest('.confirm-list')).toBeTruthy()

    await act(async () => { fireEvent.click(row) })

    expect(screen.queryByRole('alertdialog')).toBeNull()
    // the sheet scrolled to the step and its field holds the focus
    expect(scrollTo).toHaveBeenCalled()
    const target = document.querySelector<HTMLElement>('[data-step="kurzbericht"]')
    expect(target?.classList.contains('rp-flash')).toBe(true)
    expect(target?.contains(document.activeElement)).toBe(true)
    // going there is not going ahead
    expect(downloadDirectReportPdf).not.toHaveBeenCalled()
  })


})

// round 18.11.2026 #3: a folded «Drucken» stacks like «PDF» beside it. The head's fold (13-incident ·
// «fold») turns a tile's DIRECT children into a column, so the glyph + relay dot are one child and
// the words are their siblings – inside the glyph's span «Drucken» stayed beside the printer.
describe('ReportPreflight · the print tile', () => {
  it('keeps the printer and its dot together, the words beside them as the tile\'s own children', async () => {
    vi.mocked(fetchPrintStatus).mockResolvedValueOnce({ available: true, online: true })
    render(
      <ReportPreflight
        incident={incident} reportMeta={{}} events={[]}
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1}
        onSaveMeta={() => {}}
      />,
    )
    // the relay's status is asked a frame after the mount (useReportOutput · afterPaint): the frame
    // runs at once here (requestAnimationFrame above), the task after it is settled inside act()
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    const tile = document.querySelector<HTMLElement>('.rp-head-actions .print-send')!
    const glyphs = tile.querySelector(':scope > .print-send-main')!
    expect(glyphs.querySelector('.print-relay-dot')).not.toBeNull()
    expect(glyphs.querySelector('.fold-long, .fold-short')).toBeNull()
    expect(tile.querySelector(':scope > .fold-long')?.textContent).toBe(appConfig.copy.printRelay.send)
    expect(tile.querySelector(':scope > .fold-short')?.textContent).toBe(appConfig.copy.printRelay.sendShort)
  })
})

// ENT.9 (17.11.2026): the PDF printed «ÜBUNG» while the screen the EL signed on said nothing
describe('ReportPreflight · an Übung', () => {
  it('wears the Übung tag in its head, and a real Einsatz does not', async () => {
    const props = { reportMeta: {}, events: [], annotatedPlanCount: 0, truppCount: 0, attendanceCount: 1, mittelCount: 1, onSaveMeta: () => {} }
    render(<ReportPreflight incident={{ ...incident, is_exercise: true }} {...props} />)
    await act(async () => {})
    expect(document.querySelector('.rp-head h2 .ip-badge-exercise')?.textContent).toBe(appConfig.copy.exerciseBadge)
    expect(screen.getByRole('heading', { level: 2 }).getAttribute('aria-label')).toContain(appConfig.copy.exerciseBadge)
    cleanup()
    render(<ReportPreflight incident={incident} {...props} />)
    await act(async () => {})
    expect(document.querySelector('.rp-head .ip-badge-exercise')).toBeNull()
  })
})

// owner, 31.10.2026: the pencil went – the card is the pointer's target, its heading the keyboard's
describe('ReportPreflight · the Einsatzdaten card', () => {
  it('opens from the keyboard on its heading, even where the Rapport itself may not be written', async () => {
    const onEditDispatch = vi.fn()
    render(
      <ReportPreflight
        incident={incident} reportMeta={{}} events={[]} canEdit={false}
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1}
        onSaveMeta={() => {}} onEditDispatch={onEditDispatch}
      />,
    )
    await act(async () => {})
    const head = screen.getByRole('button', { name: P.fromDispatch })
    fireEvent.keyDown(head, { key: 'Enter' })
    fireEvent.keyDown(head, { key: ' ' })
    fireEvent.keyDown(head, { key: 'Tab' })
    expect(onEditDispatch).toHaveBeenCalledTimes(2)
    // a pointer tap anywhere on the card is ONE ask
    fireEvent.click(head)
    expect(onEditDispatch).toHaveBeenCalledTimes(3)
  })

  // owner C1, 05.11.2026: a missing REQUIRED fact warns where it stands; an optional one stays quiet
  it('marks a missing Ort as a warning and leaves a missing Alarmmeldung faint', async () => {
    render(
      <ReportPreflight
        incident={incident} reportMeta={{}} events={[]} canEdit={false}
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1}
        onSaveMeta={() => {}}
      />,
    )
    await act(async () => {})
    const valueOf = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling?.firstElementChild
    expect(valueOf(P.ort)).toHaveProperty('className', 'report-meta-missing')
    expect(valueOf(P.alarmMessage)).toHaveProperty('className', 'report-meta-empty')
  })
})

describe('ReportPreflight · a called partner organisation', () => {
  const called = { org: 'Werkhof', calledAt: '2027-01-01T21:51:00.000Z', expectedAt: '2027-01-01T22:20:00.000Z' }
  const sheet = (canEdit: boolean, onSaveMeta = vi.fn()) => {
    render(
      <ReportPreflight incident={incident} reportMeta={{ partnerContacts: [called] }} events={[]} canEdit={canEdit}
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={onSaveMeta} />,
    )
    return onSaveMeta
  }
  const row = () => screen.getByRole('button', { name: `Werkhof – ${P.partnerTimes.onSiteAt}` }).closest<HTMLElement>('.report-partner')!

  it('shows the reported arrival without taking it for «Vor Ort», which one tap fills', async () => {
    const save = sheet(true)
    await act(async () => {})
    expect(row().textContent).toContain(P.partnerTimes.expectedAt)
    fireEvent.click(within(row()).getByRole('button', { name: P.now }))
    const write = save.mock.lastCall![0]
    const next = typeof write === 'function' ? write({ partnerContacts: [called] }) : write
    expect(next.partnerContacts).toEqual([{ ...called, onSiteAt: expect.any(String) }])
  })

  it('keeps a «Vor Ort» that came from elsewhere while a remark is typed', async () => {
    const save = vi.fn()
    const at = (partner: object) => (
      <ReportPreflight incident={incident} reportMeta={{ partnerContacts: [{ ...called, ...partner }] }} events={[]} canEdit
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={save} />
    )
    const { rerender } = render(at({}))
    await act(async () => {})
    const note = within(row()).getByRole('textbox', { name: `Werkhof – ${P.partnerNoteShort}` })
    act(() => note.focus())
    rerender(at({ onSiteAt: '2027-01-01T22:06:00.000Z' }))
    fireEvent.change(note, { target: { value: 'Salz' } })
    expect(save.mock.lastCall![0].partnerContacts).toEqual([{ ...called, onSiteAt: '2027-01-01T22:06:00.000Z', note: 'Salz' }])
  })

  it('closes an open time picker when another device calls the organisation again', async () => {
    const at = (partner: object) => (
      <ReportPreflight incident={incident} reportMeta={{ partnerContacts: [{ ...called, ...partner }] }} events={[]} canEdit
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={vi.fn()} />
    )
    const { rerender } = render(at({}))
    await act(async () => {})
    const field = within(row()).getByRole('button', { name: new RegExp(`^Werkhof – ${P.partnerTimes.calledAt}`) })
    act(() => field.focus())
    fireEvent.click(field)
    expect(screen.queryByRole('dialog')).toBeTruthy()
    rerender(at({ calledAt: '2027-01-01T22:10:00.000Z', call: '2027-01-01T22:10:00.000Z' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('does not add an organisation twice that another device added while the caret is in the block', async () => {
    const save = vi.fn()
    const at = (partnerContacts: { org: string }[]) => (
      <ReportPreflight incident={incident} reportMeta={{ partnerContacts }} events={[]} canEdit
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={save} />
    )
    const { rerender } = render(at([called]))
    await act(async () => {})
    const add = screen.getByRole('textbox', { name: P.partnerAdd })
    act(() => add.focus())
    rerender(at([called, { org: 'Polizei' }]))
    fireEvent.change(add, { target: { value: 'Polizei' } })
    fireEvent.keyDown(add, { key: 'Enter' })
    for (const [write] of save.mock.calls) expect(write.partnerContacts).toHaveLength(2)
    // …and one removed there does not come back with the next one added here
    rerender(at([{ org: 'Polizei' }]))
    fireEvent.change(add, { target: { value: 'Sanität' } })
    fireEvent.keyDown(add, { key: 'Enter' })
    expect(save.mock.lastCall![0].partnerContacts).toEqual([{ org: 'Polizei' }, { org: 'Sanität' }])
  })
})

// Astra hunt kp-front-6 (12.12.2026): a failed read of the Einsatz's dispatch text used to show
// «Nicht erfasst» — the honest answer only to a read that worked — and a remount during a short
// outage lost the message the sheet had already shown.
describe('ReportPreflight · the Alarmmeldung read', () => {
  const onEditDispatch = vi.fn()
  // a read-only sheet (canEdit false: its fieldset is disabled) that may still edit the Einsatzdaten
  const sheet = (id = 'inc-6') => (
    <ReportPreflight
      incident={{ ...incident, id }} reportMeta={{}} events={[]} canEdit={false}
      annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1}
      onSaveMeta={() => {}} onEditDispatch={onEditDispatch}
    />
  )
  const message = () => screen.getByText(P.alarmMessage, { selector: 'dt' }).nextElementSibling
  afterEach(() => { vi.mocked(getIncidentMeta).mockReset() })

  it('says «nicht geladen» on a failed read, and «Erneut versuchen» fetches it', async () => {
    vi.mocked(getIncidentMeta).mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({ text: 'Brand Keller' } as never)
    render(sheet('inc-6a'))
    await act(async () => {})
    expect(message()?.textContent).toContain(P.alarmNotLoaded)
    expect(message()?.textContent).not.toContain(P.notRecorded)
    const retry = within(message() as HTMLElement).getByRole('button', { name: P.alarmReload })
    expect(retry.closest('fieldset')?.disabled).toBe(true) // …and still not a disabled <button>
    expect(retry.tagName).not.toBe('BUTTON')
    fireEvent.click(retry)
    await act(async () => {})
    expect(message()?.textContent).toBe('Brand Keller')
    expect(onEditDispatch).not.toHaveBeenCalled() // the retry is not a tap on the card
  })

  it('keeps the retry on screen and focused while it runs, and a second press does nothing', async () => {
    let answer: (v: unknown) => void = () => {}
    vi.mocked(getIncidentMeta).mockRejectedValueOnce(new Error('503')).mockImplementationOnce(() => new Promise((_r, no) => { answer = no }) as never)
    render(sheet('inc-6d'))
    await act(async () => {})
    const retry = within(message() as HTMLElement).getByRole('button', { name: P.alarmReload })
    retry.focus()
    fireEvent.keyDown(retry, { key: 'Enter' })
    fireEvent.keyDown(retry, { key: 'Enter' })
    await act(async () => {})
    expect(document.activeElement).toBe(retry)
    expect(getIncidentMeta).toHaveBeenCalledTimes(2)
    await act(async () => { answer(new Error('503')) })
    expect(document.activeElement).toBe(retry)
  })

  it('says «Nicht erfasst» for a saved Alarmmeldung that holds no message, without a read', async () => {
    render(<ReportPreflight incident={{ ...incident, id: 'inc-6e' }} reportMeta={{ alarmText: 'Ausrückeordnung: 1. TLF → 2. PIO' }} events={[]} canEdit={false}
      annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={() => {}} onEditDispatch={onEditDispatch} />)
    await act(async () => {})
    expect(getIncidentMeta).not.toHaveBeenCalled()
    expect(message()?.textContent).toBe(P.notRecorded)
  })

  it('says nothing while the first read is out, and «Nicht erfasst» only after a read that worked', async () => {
    let answer: (v: unknown) => void = () => {}
    vi.mocked(getIncidentMeta).mockImplementationOnce(() => new Promise((r) => { answer = r }) as never)
    render(sheet('inc-6c'))
    await act(async () => {})
    expect(message()?.textContent?.trim()).toBe('')
    await act(async () => { answer({ text: '' }) })
    expect(message()?.textContent).toBe(P.notRecorded)
  })

  // mock pick kpf-09 C (13.12.2026), owner: «just like a required field»: the failed read is one
  // more «noch offen» – counted on the chip, a row in its list and in the print's ask, each row the
  // retry – and the head does not say «alle Angaben erfasst» over it
  const editable = (id: string) => (
    <>
      <Overlays />
      <ReportPreflight
        incident={{ ...incident, id }} reportMeta={{}} events={[]}
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1}
        onSaveMeta={() => {}}
      />
    </>
  )
  const openCount = () => Number(/(\d+)/.exec(document.querySelector('.rp-state-label')?.textContent ?? '')?.[1])

  it('counts a failed read on the «offen» chip, and its row there is the retry', async () => {
    vi.mocked(getIncidentMeta).mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({ text: 'Brand Keller' } as never)
    render(editable('inc-6f'))
    await act(async () => {})
    const withAlarm = openCount()
    fireEvent.click(document.querySelector('.rp-state') as HTMLElement)
    const list = document.querySelector('.rp-control-open') as HTMLElement
    const row = within(list).getByRole('button', { name: new RegExp(P.alarmNotLoaded) })
    expect(row.textContent).toContain(P.alarmReload)
    await act(async () => { fireEvent.click(row) })
    expect(getIncidentMeta).toHaveBeenCalledTimes(2)
    expect(message()?.textContent).toBe('Brand Keller')
    expect(openCount()).toBe(withAlarm - 1)
  })

  it('leads the print ask with a failed read; its row retries and makes no PDF', async () => {
    vi.mocked(getIncidentMeta).mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({ text: 'Brand Keller' } as never)
    render(editable('inc-6g'))
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.pdfFull })) })
    const ask = screen.getByRole('alertdialog')
    const rows = within(ask).getAllByRole('button').filter((b) => b.closest('.confirm-list'))
    expect(rows[0].textContent).toContain(P.alarmNotLoaded)
    await act(async () => { fireEvent.click(rows[0]) })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(getIncidentMeta).toHaveBeenCalledTimes(2)
    expect(downloadDirectReportPdf).not.toHaveBeenCalled()
  })

  it('says neither «alle Angaben erfasst» nor «PDF erstellen» while the read failed, and both after a retry', async () => {
    vi.mocked(getIncidentMeta).mockRejectedValueOnce(new Error('503'))
    // every Mindestangabe set, so the failed read is the one open point
    const done = { summary: 'Brand gelöscht', einsatzleiter: 'Muster Anna', endedAt: '2026-09-14T09:00:00.000Z',
      kontaktpersonNone: true, rueckmeldungNone: true }
    render(<ReportPreflight incident={{ ...incident, id: 'inc-6h' }} reportMeta={done as never} events={[]}
      annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={() => {}} onComplete={async () => true} />)
    await act(async () => {})
    expect(openCount()).toBe(1)
    expect(screen.queryByText(P.headAllRecorded)).toBeNull()
    expect(screen.queryByRole('button', { name: P.pdfNext })).toBeNull()
    // the retry is out: still open until it is answered
    let answer: (m: { text: string }) => void = () => {}
    vi.mocked(getIncidentMeta).mockImplementationOnce(() => new Promise((done) => { answer = done }) as never)
    await act(async () => { fireEvent.click(within(message() as HTMLElement).getByRole('button', { name: P.alarmReload })) })
    expect(openCount()).toBe(1)
    expect(screen.queryByText(P.headAllRecorded)).toBeNull()
    expect(screen.queryByRole('button', { name: P.pdfNext })).toBeNull()
    await act(async () => { answer({ text: 'Brand Keller' }) })
    expect(screen.getByText(P.headAllRecorded)).toBeTruthy()
    expect(screen.getByRole('button', { name: P.pdfNext })).toBeTruthy()
  })

  it('keeps the last message it read when the sheet opens again during an outage', async () => {
    vi.mocked(getIncidentMeta).mockResolvedValueOnce({ text: 'Brand Keller' } as never)
    render(sheet('inc-6b'))
    await act(async () => {})
    cleanup()
    vi.mocked(getIncidentMeta).mockRejectedValueOnce(new Error('503'))
    render(sheet('inc-6b'))
    await act(async () => {})
    expect(message()?.textContent).toBe('Brand Keller')
  })
})

describe('ReportPreflight · Auswertung default and operator choice', () => {
  const crew = (readings: Trupp['readings']): Trupp => ({
    id: 't1', no: 1, name: 'Meier Anna', entryPressureBar: 300,
    entryTime: '', lastContactTime: '', status: 'raus', readings,
  })
  const entry: Trupp['readings'] = [{ t: '2026-09-14T08:30:00.000Z', bar: 300, kind: 'entry' }]
  function sheet(id: string, trupps: Trupp[]) {
    return <ReportPreflight incident={{ ...incident, id }} reportMeta={{}} events={[]}
      annotatedPlanCount={0} truppCount={trupps.length} trupps={trupps}
      attendanceCount={0} mittelCount={0} onSaveMeta={() => {}} />
  }
  async function openMenu() {
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: appConfig.copy.preflight.printMenu })) })
    return screen.getByRole('menuitemcheckbox', { name: appConfig.copy.preflight.toggleAuswertung })
  }

  // ⚠️ UNTICKED whatever the record holds (owner, 10.10.2026) — it was seeded «ticked when a crew
  // went in under PA» on 09.10.; an internal debrief sheet is asked for, not handed out
  it.each([
    ['no-crew', []],
    ['standby', [crew([{ t: '2026-09-14T08:20:00.000Z', bar: 300, kind: 'registered' }])]],
    ['pa-entry', [crew(entry)]],
    ['basic-entry', [{ ...crew(entry), kind: 'einfach' as const }]],
  ] as const)('opens the print checkbox unticked for %s', async (id, trupps) => {
    render(sheet(`f7-default-${id}`, [...trupps]))
    expect((await openMenu()).getAttribute('aria-checked')).toBe('false')
  })

  it.each([1, 2])('keeps the operator\'s choice after %i tap(s) across a reopening with changed crew data', async (taps) => {
    const id = `f7-override-${taps}`
    const mounted = render(sheet(id, []))
    const toggle = await openMenu()
    for (let i = 0; i < taps; i++) await act(async () => { fireEvent.click(toggle) })
    const chosen = String(taps % 2 === 1)
    expect(toggle.getAttribute('aria-checked')).toBe(chosen)
    mounted.unmount()
    render(sheet(id, [crew(entry)]))
    expect((await openMenu()).getAttribute('aria-checked')).toBe(chosen)
  })
})

// owner, 12.11.2026: closed is closed – the Rapport too – and ONE strip says what is next
describe('ReportPreflight · a CLOSED Einsatz', () => {
  const closedAt = '2026-09-14T10:00:00.000Z'
  const C = appConfig.copy.archived
  const renderClosed = (id: string, extra: Partial<Parameters<typeof ReportPreflight>[0]> = {}) => render(
    <ReportPreflight
      incident={{ ...incident, id, is_archived: true, closed_at: closedAt }} reportMeta={{}} events={[]} canEdit closed
      annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1}
      onSaveMeta={() => {}} {...extra}
    />,
  )

  it('locks the form and offers «Wieder öffnen» in the one strip', async () => {
    const onReopen = vi.fn(async () => 'ok' as const)
    renderClosed('closed-a', { onReopen })
    expect(await screen.findByText(C.rapportClosedHint)).toBeTruthy()
    const fieldsets = [...document.querySelectorAll<HTMLFieldSetElement>('.report-fieldset')]
    expect(fieldsets.length).toBeGreaterThan(0)
    expect(fieldsets.every((f) => f.disabled)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: C.reactivate }))
    expect(onReopen).toHaveBeenCalledTimes(1)
  })

  it('says «nur ansehen» where this session cannot reopen', async () => {
    renderClosed('closed-b')
    expect(await screen.findByText(C.rapportClosedViewOnly)).toBeTruthy()
    expect(screen.queryByRole('button', { name: C.reactivate })).toBeNull()
  })

  it('asks for no signature: the closed strip is the only one, signing or not', async () => {
    renderClosed('closed-c', { onSign: () => {}, onReopen: async () => 'ok' as const })
    expect(await screen.findByText(C.rapportClosedHint)).toBeTruthy()
    expect(document.querySelectorAll('.rp-strip, .rp-band')).toHaveLength(1)
  })
})

// A signature holds while the signed part is unchanged – checked against the content itself, so
// an edit that keeps every count (a renamed person, a reworded line) still makes it «ungültig»,
// and the paper never carries a signature the content no longer matches.
describe('ReportPreflight · a signature after an edit', () => {
  const at = '2026-09-14T08:05:00.000Z'
  const person = (displayName: string): Person => ({ id: 'p1', displayName, active: true, updatedAt: at })
  const sheet = (displayName: string, sigs: ReportSignature[]) => (<>
    <Overlays />
    <ReportPreflight
      incident={{ ...incident, id: 'sig-edit' }} reportMeta={{ summary: 'Küche' }} events={[]}
      personnel={[person(displayName)]} attendance={{ p1: { status: 'present', checkedInAt: at, displayNameSnapshot: 'Amrein Patrick' } }}
      annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1}
      onSaveMeta={() => {}} onSign={() => {}} reportSignatures={sigs}
    />
  </>)
  const signed = (scope: string): ReportSignature => ({
    id: 'g1', role: 'el', name: 'Amrein Patrick', at, scope, strokes: { w: 100, h: 40, d: [[1, 1, 50, 30]] },
  })
  const S = appConfig.copy.signature

  it('goes «ungültig» on a renamed person and leaves the printed line empty', async () => {
    const view = render(sheet('Amrein Patrick', [signed('0'.repeat(64))]))
    // the part is hashed (WebCrypto, a later task): a scope of zeros is then «ungültig»
    await waitFor(() => expect(screen.getAllByText(S.invalid).length).toBeGreaterThan(0))
    // sign the content exactly as it stands
    const results = vi.mocked(signedPartOf).mock.results
    const part = results[results.length - 1].value as string
    view.rerender(sheet('Amrein Patrick', [signed(await sha256Hex(part))]))
    // the same part, its hash already known: valid in this render
    expect(screen.queryByText(S.invalid)).toBeNull()

    view.rerender(sheet('Amrein Peter', [signed(await sha256Hex(part))]))
    await waitFor(() => expect(screen.getAllByText(S.invalid).length).toBeGreaterThan(0))

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.pdfFull })) })
    // the Mindestangaben ask: make it anyway
    const ask = screen.getByRole('alertdialog')
    await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: P.pdfFull })) })
    const calls = vi.mocked(downloadDirectReportPdf).mock.calls
    expect(calls[calls.length - 1][0].signatures).toEqual([])
  })
})

// The line under «Kroki» names who prints (owner pick, 24.12.2026): the paper of a press carries
// the login's Anzeigename and this device's name, as they are at the press.
describe('ReportPreflight · who prints', () => {
  afterEach(() => savePrefs({}))

  it('hands the login and the name of this device to the paper', async () => {
    render(<>
      <Overlays />
      <ReportPreflight
        incident={{ ...incident, id: 'who-prints' }} reportMeta={{}} events={[]} loginName="Führungsunterstützung"
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={() => {}}
      />
    </>)
    await act(async () => {})
    setDeviceName('Tablet 2') // named after the Rapport opened: the press reads it
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.pdfFull })) })
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: P.pdfFull })) })
    const calls = vi.mocked(downloadDirectReportPdf).mock.calls
    expect(calls[calls.length - 1][0].printedBy).toEqual({ login: 'Führungsunterstützung', device: 'Tablet 2' })
  })
})

// Opening the Rapport is read-only (owner, UX journeys sign-off, 25.11.2026): the Kroki's
// Einsatzleiter is shown, not stored, and the roster person it names is not filed onto the
// Anwesenheit. Until then the first look wrote both, and the Verlauf said «Rapportangaben: …».
// owner's mock pick kpf-01 A (13.12.2026): a phone held sideways scrolls the head away with the
// form – at 844×390 the standing head and the tabs left the form no room at all
describe('ReportPreflight · a phone held sideways', () => {
  it('puts the head inside the scroller, and above it on every other screen', async () => {
    const sheet = () => (
      <ReportPreflight incident={incident} reportMeta={{}} events={[]}
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={() => {}} />
    )
    const landscape = (on: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({
      matches: on && query.includes('orientation: landscape'), media: query,
      addEventListener: () => {}, removeEventListener: () => {},
    }))
    landscape(true)
    render(sheet())
    await act(async () => {})
    expect(document.querySelector('.report-preflight-body > .rp-head')).toBeTruthy()
    cleanup()
    landscape(false)
    render(sheet())
    await act(async () => {})
    expect(document.querySelector('.report-preflight-body > .rp-head')).toBeNull()
    expect(document.querySelector('.report-preflight-surface > .rp-head')).toBeTruthy()
  })
})

describe('ReportPreflight · opening the Rapport', () => {
  it('writes nothing – the Kroki-named Einsatzleiter only shows', async () => {
    const writes = { onSaveMeta: vi.fn(), onRolePicked: vi.fn(), onAddGuest: vi.fn(), onSign: vi.fn(), onResolveConflict: vi.fn() }
    const el = { id: 'el', kind: 'symbol', layer: 'taktisch', coord: [7, 47], symbol: appConfig.symbols.einsatzleiterSymbols[0], fields: { Name: 'Hofer Simon' } }
    const hofer = { id: 'p-hofer', displayName: 'Hofer Simon' } as Person
    render(
      <ReportPreflight
        incident={incident} reportMeta={{}} events={[]} scene={{ entities: [el], drawings: [] } as never} mapContentCount={0}
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1}
        personnel={[hofer]} attendance={{}}
        {...writes}
      />,
    )
    await act(async () => {})
    expect(document.querySelector('[data-step="einsatzleiter"]')?.textContent).toContain('Hofer Simon')
    for (const spy of Object.values(writes)) expect(spy).not.toHaveBeenCalled()
  })
})

// Übergabe Einsatzort (24.12.2026): a section of the form between «Zeiten» and «Nachbearbeitung»,
// each field its own Rapport key; nothing of it is a step of the close.
describe('ReportPreflight · Übergabe Einsatzort', () => {
  const sheet = (onSaveMeta: SaveReportMeta, extra: Partial<Parameters<typeof ReportPreflight>[0]> = {}) => (
    <ReportPreflight
      incident={{ ...incident, id: 'handover' }} reportMeta={{}} events={[]} canEdit
      annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1}
      onSaveMeta={onSaveMeta} {...extra}
    />
  )
  /** the blob a write hands over (the form writes a whole next blob) */
  const lastWrite = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls[spy.mock.calls.length - 1][0] as ReportMeta

  it('stands between «Zeiten» and «Nachbearbeitung» and writes each field as its own key', async () => {
    const onSaveMeta = vi.fn()
    render(sheet(onSaveMeta))
    await act(async () => {})
    const heads = [...document.querySelectorAll('.rp-col-form h3')].map((h) => h.textContent)
    const at = heads.indexOf(P.sectionUebergabe)
    expect(heads[at - 1]).toBe(P.sectionZeiten)
    expect(heads[at + 1]).toContain(P.sectionNachbearbeitung)

    // a Return in the receiver is a space: one value, however many lines it wraps to
    fireEvent.change(screen.getByRole('textbox', { name: P.uebergabeAnLabel }), { target: { value: 'Verwaltung Musterdorf AG,\nFrau Muster' } })
    expect(lastWrite(onSaveMeta).uebergabeAn).toBe('Verwaltung Musterdorf AG, Frau Muster')
    fireEvent.change(screen.getByRole('textbox', { name: P.uebergabeTelefon }), { target: { value: '061 555 01 42' } })
    expect(lastWrite(onSaveMeta).uebergabeTelefon).toBe('061 555 01 42')
    fireEvent.change(screen.getByRole('textbox', { name: P.uebergabeZustandLabel }), { target: { value: 'Brand gelöscht.\n\n1. Dach nicht betreten.' } })
    expect(lastWrite(onSaveMeta).uebergabeZustand).toBe('Brand gelöscht.\n\n1. Dach nicht betreten.')
    // «Jetzt» of the handover is its own time, not the Einsatzende
    const section = screen.getByText(P.sectionUebergabe).closest('section')!
    fireEvent.click(within(section).getByRole('button', { name: P.now }))
    expect(lastWrite(onSaveMeta).uebergabeAt).toMatch(/^\d{4}-\d\d-\d\dT/)
    expect(lastWrite(onSaveMeta).endedAt).toBeUndefined()
  })

  it('reads on a closed Einsatz, and an empty handover opens no step of the close', async () => {
    render(sheet(vi.fn(), { closed: true, incident: { ...incident, id: 'handover-closed', is_archived: true, closed_at: '2026-09-14T10:00:00.000Z' }, reportMeta: { uebergabeAn: 'Frau Muster', uebergabeTelefon: '061 555 01 42' } }))
    await act(async () => {})
    const section = screen.getByText(P.sectionUebergabe).closest('section')!
    expect(within(section).queryByRole('textbox')).toBeNull()
    expect(section.textContent).toContain('Frau Muster · 061 555 01 42')
    expect(section.querySelector('[data-step]')).toBeNull()
  })

  // ── the receiver's own signature (lib/handover) ──
  const S = appConfig.copy.signature
  const handed: ReportMeta = { summary: 'Küche', uebergabeAn: 'Frau Muster', uebergabeAt: '2026-09-14T09:40:00.000Z', uebergabeZustand: 'Brand gelöscht.' }
  const section = () => screen.getByText(P.sectionUebergabe).closest('section')!

  it('the receiver signs the handover as it stands: name, strokes, and the hash of the four values', async () => {
    const onSignHandover = vi.fn()
    render(<><Overlays />{sheet(vi.fn(), { reportMeta: handed, onSignHandover })}</>)
    await act(async () => {})
    expect(section().textContent).toContain(S.handoverLine + S.roleReceiver + 'Frau Muster')
    fireEvent.click(within(section()).getByRole('button', { name: S.sign }))
    const dialog = screen.getByRole('dialog', { name: S.handoverSheetTitle })
    fireEvent.click(within(dialog).getByTestId('pad'))
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: S.confirm })) })
    await waitFor(() => expect(onSignHandover).toHaveBeenCalledOnce())
    expect(onSignHandover.mock.calls[0][0]).toMatchObject({
      name: 'Frau Muster', scope: await sha256Hex(handoverPartOf(handed)), strokes: { d: [[0, 0, 10, 10]] },
    })
    expect(onSignHandover.mock.calls[0][0]).not.toHaveProperty('role')
  })

  // another device writes a danger while the tablet is in the receiver's hands
  it('a handover that changes under the open sheet: the stored signature covers what the sheet showed last', async () => {
    const onSignHandover = vi.fn()
    const at = (meta: ReportMeta) => <><Overlays />{sheet(vi.fn(), { incident: { ...incident, id: 'handover-under' }, reportMeta: meta, onSignHandover })}</>
    const view = render(at(handed))
    await act(async () => {})
    fireEvent.click(within(section()).getByRole('button', { name: S.sign }))
    const dialog = screen.getByRole('dialog', { name: S.handoverSheetTitle })
    fireEvent.click(within(dialog).getByTestId('pad'))
    const corrected = { ...handed, uebergabeZustand: 'Brand gelöscht. Einsturzgefahr im 2. OG.' }
    view.rerender(at(corrected))
    await act(async () => {})
    expect(dialog.textContent).toContain('Einsturzgefahr im 2. OG.')
    // the strokes were made for the old text: they sign nothing
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: S.confirm })) })
    expect(onSignHandover).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByTestId('pad'))
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: S.confirm })) })
    await waitFor(() => expect(onSignHandover).toHaveBeenCalledOnce())
    expect(onSignHandover.mock.calls[0][0].scope).toBe(await sha256Hex(handoverPartOf(corrected)))
  })

  it('is signed on a closed Einsatz too, and not offered without a receiver or to a session that takes no signature', async () => {
    const closedInc = { ...incident, id: 'handover-closed-sign', is_archived: true, closed_at: '2026-09-14T10:00:00.000Z' }
    const view = render(sheet(vi.fn(), { closed: true, incident: closedInc, reportMeta: handed, onSignHandover: vi.fn() }))
    await act(async () => {})
    const button = within(section()).getByRole('button', { name: S.sign })
    expect(button.matches(':disabled')).toBe(false) // a button in the locked form's fieldset exists too, and opens nothing
    fireEvent.click(button)
    expect(screen.getByRole('dialog', { name: S.handoverSheetTitle })).toBeTruthy()
    expect(within(section()).queryByRole('textbox')).toBeNull()
    view.unmount()
    // no receiver yet: nobody to sign
    const none = render(sheet(vi.fn(), { reportMeta: { uebergabeZustand: 'Brand gelöscht.' }, onSignHandover: vi.fn() }))
    await act(async () => {})
    expect(section().textContent).not.toContain(S.handoverLine)
    none.unmount()
    // a session that takes no signature (a viewer): no empty line
    render(sheet(vi.fn(), { reportMeta: handed, canEdit: false }))
    await act(async () => {})
    expect(section().textContent).not.toContain(S.handoverLine)
  })

  it('a changed handover field voids the Einsatzleiter\'s signature, shows the receiver\'s as «ungültig», and the paper carries neither', async () => {
    const at = '2026-09-14T09:45:00.000Z'
    const strokes = { w: 100, h: 40, d: [[1, 1, 50, 30]] }
    const el = (scope: string): ReportSignature => ({ id: 'g1', role: 'el', name: 'Beispiel Céline', at, scope, strokes })
    const receiver = (scope: string): HandoverSignature => ({ id: 'h1', name: 'Frau Muster', at, scope, strokes })
    const signedSheet = (elScope: string, handoverScope: string) => (<>
      <Overlays />
      {sheet(vi.fn(), { incident: { ...incident, id: 'handover-signed' }, reportMeta: handed, onSign: () => {}, onSignHandover: () => {},
        reportSignatures: [el(elScope)], handoverSignatures: [receiver(handoverScope)] })}
    </>)
    const view = render(signedSheet('0'.repeat(64), '0'.repeat(64)))
    await waitFor(() => expect(within(section()).getByText(S.invalid)).toBeTruthy())
    // sign both exactly as the content stands
    const results = vi.mocked(signedPartOf).mock.results
    const elScope = await sha256Hex(results[results.length - 1].value as string)
    view.rerender(signedSheet(elScope, await sha256Hex(handoverPartOf(handed))))
    await waitFor(() => expect(screen.queryByText(S.invalid)).toBeNull())
    // the receiver's line reads its strokes and the time, no button
    expect(within(section()).queryByRole('button', { name: S.sign })).toBeNull()
    expect(section().querySelector('.rp-sign-img')).toBeTruthy()

    // the section stays open: one more danger is written after both signed
    fireEvent.change(screen.getByRole('textbox', { name: P.uebergabeZustandLabel }), { target: { value: 'Brand gelöscht. Dach nicht betreten.' } })
    await waitFor(() => expect(within(section()).getByRole('button', { name: `${S.roleReceiver} – ${S.resign}` })).toBeTruthy())
    await waitFor(() => expect(screen.getByRole('button', { name: `${S.roleEl} – ${S.resign}` })).toBeTruthy())

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.pdfFull })) })
    const ask = screen.queryByRole('alertdialog')
    if (ask) await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: P.pdfFull })) })
    const calls = vi.mocked(downloadDirectReportPdf).mock.calls
    await waitFor(() => expect(calls.length).toBe(1)) // the paper's hashes are WebCrypto: a later task
    expect(calls[calls.length - 1][0].signatures).toEqual([])
    expect(calls[calls.length - 1][0].handoverSignature).toBeUndefined()
  })

  // the receiver's copy: one item in the PDF menu, once there is a receiver
  it('offers «Übergabeprotokoll (PDF)» once a receiver is named, and downloads the sheet with the signature that holds', async () => {
    vi.mocked(downloadHandoverSheetPdf).mockClear()
    const none = render(sheet(vi.fn(), { reportMeta: { uebergabeZustand: 'Brand gelöscht.' } }))
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.printMenu })) })
    expect(screen.queryByRole('menuitem', { name: P.handoverSheetPdf })).toBeNull()
    none.unmount()

    const receiver: HandoverSignature = { id: 'h1', name: 'Frau Muster', at: '2026-09-14T09:45:00.000Z',
      scope: await sha256Hex(handoverPartOf(handed)), strokes: { w: 100, h: 40, d: [[1, 1, 50, 30]] } }
    const onSaveMeta = vi.fn()
    render(<><Overlays />{sheet(onSaveMeta, { incident: { ...incident, id: 'handover-sheet' }, reportMeta: handed, handoverSignatures: [receiver] })}</>)
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.printMenu })) })
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: P.handoverSheetPdf })) })
    const calls = vi.mocked(downloadHandoverSheetPdf).mock.calls
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0][0].draft.meta).toMatchObject(handed)
    expect(calls[0][0].handoverSignature).toMatchObject({ name: 'Frau Muster' })
    // not the Rapport: no «Rapport erstellt» stamp, and no Rapport-PDF was made
    expect(onSaveMeta).not.toHaveBeenCalled()
    expect(vi.mocked(downloadDirectReportPdf)).not.toHaveBeenCalled()
  })

  it('offers the empty Erfassungsblatt without a connection: this device makes it', async () => {
    render(sheet(vi.fn(), { incident: { ...incident, id: 'blank-sheet' } }))
    try {
      await act(async () => { window.dispatchEvent(new Event('offline')) })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.printMenu })) })
      await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: P.blankSheet })) })
      expect(vi.mocked(downloadBlankSheet)).toHaveBeenCalledOnce()
    } finally {
      await act(async () => { window.dispatchEvent(new Event('online')) })
    }
  })

  it('offers no «Übergabeprotokoll (PDF)» without a connection: the server makes it', async () => {
    render(sheet(vi.fn(), { incident: { ...incident, id: 'handover-offline' }, reportMeta: handed }))
    const item = () => screen.getByRole('menuitem', { name: P.handoverSheetPdf })
    try {
      await act(async () => { window.dispatchEvent(new Event('offline')) })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.printMenu })) })
      expect(item().getAttribute('aria-disabled')).toBe('true')
    } finally {
      await act(async () => { window.dispatchEvent(new Event('online')) })
    }
    expect(item().getAttribute('aria-disabled')).not.toBe('true')
  })

  it('a signature that holds goes on the paper – the Rapport\'s own lines are not asked for it', async () => {
    const receiver: HandoverSignature = { id: 'h1', name: 'Frau Muster', place: 'Musterdorf', at: '2026-09-14T09:45:00.000Z',
      scope: await sha256Hex(handoverPartOf(handed)), strokes: { w: 100, h: 40, d: [[1, 1, 50, 30]] } }
    render(<><Overlays />{sheet(vi.fn(), { incident: { ...incident, id: 'handover-paper' }, reportMeta: handed, onSignHandover: () => {}, handoverSignatures: [receiver] })}</>)
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.pdfFull })) })
    const ask = screen.queryByRole('alertdialog')
    if (ask) await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: P.pdfFull })) })
    const calls = vi.mocked(downloadDirectReportPdf).mock.calls
    await waitFor(() => expect(calls.length).toBe(1)) // the paper's hashes are WebCrypto: a later task
    expect(calls[calls.length - 1][0].handoverSignature).toMatchObject({ name: 'Frau Muster', strokes: receiver.strokes })
    expect(calls[calls.length - 1][0].handoverSignature?.placeDate).toMatch(/^Musterdorf, /)
    expect(calls[calls.length - 1][0].signatures).toEqual([])
  })
})

describe('ReportPreflight · the framing of the printed Lage', () => {
  it('is kept on a closed Rapport too, whose form writes nothing', async () => {
    const view = { center: [7.55, 47.51] as [number, number], zoom: 17.5, bearing: 0 }
    const done: ReportMeta = { summary: 'Brand gelöscht', einsatzleiter: 'Muster Anna', endedAt: '2026-09-14T09:00:00.000Z',
      kontaktpersonNone: true, rueckmeldungNone: true }
    let blob: ReportMeta = done
    const save: SaveReportMeta = (write) => { blob = typeof write === 'function' ? write(blob) : write }
    vi.mocked(getIncidentMeta).mockResolvedValueOnce({ text: 'Brand Keller' } as never)
    render(
      <ReportPreflight
        incident={{ ...incident, id: 'framing-1' }} reportMeta={{ ...done, krokiPrint: { view } }} events={[]} mapContentCount={1} closed
        scene={{ entities: [], drawings: [], layers: [], byName: {}, center: view.center, view }}
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={save}
      />,
    )
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.pdfFull })) })
    expect(downloadDirectReportPdf).toHaveBeenCalledTimes(1)
    expect(blob).toEqual({ ...done, krokiPrint: expect.objectContaining({ view: expect.objectContaining({ zoom: 17.5 }) }), reportMadeAt: expect.any(String), reportEinsatz: expect.any(String) })
  })
})

// 23.12.2026: «Rapport erstellt» stood over a paper with the old text
describe('ReportPreflight · the mark of a PDF that answers late', () => {
  const complete: ReportMeta = { summary: 'Brand gelöscht', einsatzleiter: 'Muster Anna', endedAt: '2026-09-14T09:00:00.000Z',
    kontaktpersonNone: true, rueckmeldungNone: true }

  it.each([['left alone', false, expect.any(String)], ['corrected meanwhile', true, undefined]])('Kurzbericht %s', async (_, typed, reportMadeAt) => {
    let made: (leftOff: string[]) => void = () => {}
    vi.mocked(downloadDirectReportPdf).mockImplementationOnce(() => new Promise((done) => { made = done }))
    vi.mocked(getIncidentMeta).mockResolvedValueOnce({ text: 'Brand Keller' } as never)
    let blob: ReportMeta = {}
    function Host() {
      const [meta, setMeta] = useState(complete)
      useEffect(() => { blob = meta })
      return <ReportPreflight incident={{ ...incident, id: 'late-1' }} reportMeta={meta} events={[]} mapContentCount={0}
        annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={setMeta} />
    }
    render(<Host />)
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.pdfNext })) })
    if (typed) fireEvent.change(screen.getByDisplayValue('Brand gelöscht'), { target: { value: 'Brand gelöscht, Keller gelüftet' } })
    await act(async () => { made([]) })
    expect(blob.summary).toBe(typed ? 'Brand gelöscht, Keller gelüftet' : 'Brand gelöscht')
    expect(blob.reportMadeAt).toEqual(reportMadeAt)
  })

  // the caret holds the other device's text off the screen (useSyncedField), and the paper prints the screen
  it('no mark for a paper that still says what the other device has corrected', async () => {
    vi.mocked(getIncidentMeta).mockResolvedValueOnce({ text: 'Brand Keller' } as never)
    let blob = complete
    const save = vi.fn((write: Parameters<SaveReportMeta>[0]) => { blob = typeof write === 'function' ? write(blob) : write })
    const view = (m: ReportMeta) => <ReportPreflight incident={{ ...incident, id: 'late-2' }} reportMeta={m} events={[]} mapContentCount={0}
      annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} onSaveMeta={save} />
    const { rerender } = render(view(blob))
    await act(async () => {})
    act(() => screen.getByDisplayValue('Brand gelöscht').focus())
    const corrected = { ...complete, summary: 'Brand gelöscht, Keller gelüftet' }
    blob = corrected
    rerender(view(blob))
    // a button on an iPad takes no focus: the caret stays in the field
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.pdfNext })) })
    expect(vi.mocked(downloadDirectReportPdf).mock.lastCall?.[0].draft.meta.summary).toBe('Brand gelöscht')
    expect(blob).toEqual(corrected)
  })
})

// Sweep 03.12.2026 block 31: the PDF ▾ menu's «Karte herunterladen (GeoJSON)» saves the Karte
// this device shows as a .geojson file (lib/lageGeojson) – no server involved
describe('ReportPreflight · the Karte as GeoJSON', () => {
  it('downloads the Lage as a FeatureCollection named after the Einsatz', async () => {
    const blobs: Blob[] = []
    const mint = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { if (b instanceof Blob) blobs.push(b); return 'blob:geojson' })
    const saved: string[] = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download) })
    const fire = { id: 'f1', kind: 'symbol' as const, layer: 'taktisch', coord: [7.55, 47.51] as [number, number], symbol: 'VKF Feuer' }
    render(
      <ReportPreflight
        incident={{ ...incident, id: 'geojson-1' }} reportMeta={{}} events={[]} mapContentCount={1}
        scene={{ entities: [fire], drawings: [], layers: [], byName: {}, center: [7.55, 47.51], view: { center: [7.55, 47.51], zoom: 17 } }}
        annotatedPlanCount={0} truppCount={0} attendanceCount={0} mittelCount={0} onSaveMeta={() => {}}
      />,
    )
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.printMenu })) })
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: P.geojsonExport })) })
    click.mockRestore()
    mint.mockRestore()
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatch(/^Karte_.*Brand_klein\.geojson$/)
    expect(blobs[0].type).toBe('application/geo+json')
    const fc = JSON.parse(await blobs[0].text())
    expect(fc.type).toBe('FeatureCollection')
    expect(fc.features).toMatchObject([{ id: 'f1', geometry: { type: 'Point', coordinates: [7.55, 47.51] } }])
    expect(fc.metadata.einsatzId).toBe('geojson-1')
  })

  it('stays off during a Wiedergabe – the scene is the past, not this device\'s Stand', async () => {
    const mint = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:geojson')
    render(
      <ReportPreflight
        incident={{ ...incident, id: 'geojson-2' }} reportMeta={{}} events={[]} mapContentCount={0}
        scene={{ entities: [], drawings: [], layers: [], byName: {}, center: [7.55, 47.51], view: { center: [7.55, 47.51], zoom: 17 }, replay: true }}
        annotatedPlanCount={0} truppCount={0} attendanceCount={0} mittelCount={0} onSaveMeta={() => {}}
      />,
    )
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.printMenu })) })
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: P.geojsonExport })) })
    expect(mint).not.toHaveBeenCalled()
    mint.mockRestore()
  })
})
