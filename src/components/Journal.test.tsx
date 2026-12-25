// @vitest-environment jsdom
import { StrictMode } from 'react'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { stubMatchMedia } from '../test/dom.test-utils'
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { Journal } from './Journal'
import type { BoardAnno, TimelineEvent } from '../types'
import { liveTargets } from '../lib/verlauf'
import type { OpenReminder } from '../lib/reminders'
import { resetPopoverGuard } from '../lib/overlays/popoverGuard'
import { appConfig } from '../config/appConfig'

// the popover register is module state, warm for a moment after a menu closes: a test that opened
// the «Art» menu must not leave the next one's Escape vetoed
afterEach(() => { cleanup(); resetPopoverGuard() })

const row = (id: string, at: number, text: string): TimelineEvent => ({
  id, t: '', at: new Date(at).toISOString(), text, icon: 'type', kind: 'journal',
})

// newest first, the order the Verlauf renders in
const events = [
  row('r3', 1_060_000, 'Feuer aus'),
  row('r2', 1_040_000, 'Trupp 1 im Einsatz'),
  row('r1', 1_010_000, 'Erkundung Nordseite läuft'),
]

const cls = (id: string) => document.querySelector(`[data-ev="${id}"]`)?.className ?? ''

/** ⚠️ Rendered in <StrictMode>, like the app itself (main.tsx). React runs every effect twice in
 *  development — effect, cleanup, effect — and an «already done» ref written on the first run
 *  makes the second run a no-op. That is not a hypothetical: the landing below shipped with such
 *  a guard and was dead code in dev, so «im Verlauf» opened the Verlauf and never scrolled. A
 *  test that mounts plainly cannot see it. */
function setup(over: Partial<React.ComponentProps<typeof Journal>> = {}) {
  const props: React.ComponentProps<typeof Journal> = {
    events, plans: [], live: liveTargets([], [{ id: 'geb' }], { geb: [{ id: 's7' } as BoardAnno] }), onSelect: vi.fn(), onClose: vi.fn(), ...over,
  }
  render(<StrictMode><Journal {...props} /></StrictMode>)
  return props
}

describe('Journal · landing on one row («im Verlauf» on the Wiedergabe caption)', () => {
  // ⚠️ The frames are the TEST's to hand out, not the machine's. jsdom never lays the list out, so
  // the landing waits its ~20 frames for a height that never comes and then lands anyway — and on
  // real frames that is ~350 ms idle but well over a second under a loaded full suite, where a
  // `waitFor` (1 s) gave up first. Faked, the same frames run in the same order every time.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('⚠️ survives StrictMode’s double mount — the landing must not be a one-shot', () => {
    setup({ landOn: { id: 'r2', nonce: 1 } })
    // a second of frames — past the give-up-on-layout, short of the flash's 2 s fade
    act(() => { vi.advanceTimersByTime(1000) })
    expect(cls('r2')).toContain('jr-flash')
    expect(cls('r1')).not.toContain('jr-flash')
    expect(cls('r3')).not.toContain('jr-flash')
  })

  it('a landing asked for while the open list is searched shows the whole list and lands', () => {
    const base = { events, plans: [], live: liveTargets([], [], {}), onSelect: vi.fn(), onClose: vi.fn(), beside: true }
    const view = render(<Journal {...base} landOn={null} />)
    const search = document.querySelector<HTMLInputElement>('input.journal-search, .journal-search input')!
    fireEvent.change(search, { target: { value: 'Feuer aus' } })
    expect(cls('r1')).toBe('')
    view.rerender(<Journal {...base} landOn={{ id: 'r1', nonce: 1 }} />)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(cls('r1')).toContain('jr-flash')
    expect(search.value).toBe('')
  })
})

describe('Journal · a capture the media queue holds', () => {
  it('keeps «Nicht synchronisiert» on a row whose picture URL did not survive a reload', () => {
    setup({ mediaStatusOf: (id) => (id === 'r2' ? 'failed' : undefined) })
    expect(document.querySelector('[data-ev="r2"]')?.textContent).toContain(appConfig.copy.journal.mediaFailed)
    expect(document.querySelector('[data-ev="r1"]')?.textContent).not.toContain(appConfig.copy.journal.mediaFailed)
  })
})

describe('Journal · alongside a Wiedergabe', () => {
  it('⚠️ dims the rows the playhead has not reached — they had not been written yet', () => {
    setup({ replayAtMs: 1_040_000 })
    expect(cls('r3')).toContain('jr-future')
    // the row the playhead stands in, and everything before it, are the present and the past
    expect(cls('r2')).not.toContain('jr-future')
    expect(cls('r1')).not.toContain('jr-future')
  })

  it('a row sets the MOMENT instead of flying to a place', () => {
    const onSeekTo = vi.fn()
    const onSelect = vi.fn()
    setup({ replayAtMs: 1_040_000, onSeekTo, onSelect })
    fireEvent.click(screen.getByText('Erkundung Nordseite läuft'))
    expect(onSeekTo).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('…and with no replay running a row that has no place stays inert', () => {
    const onSelect = vi.fn()
    setup({ onSelect })
    fireEvent.click(screen.getByText('Erkundung Nordseite läuft'))
    expect(onSelect).not.toHaveBeenCalled()
  })
})

// ── Pendenzen ───────────────────────────────────────────────────────────────────────────────
// The box no longer measures itself — it is its own scroll container, so «does this fit» stopped
// being a question the component has to answer. jsdom has no layout, so what is asserted here is
// structure, content and actions; the heights are a browser's business.

const pendenz = (id: string, text: string, over: Partial<OpenReminder> = {}): OpenReminder => ({
  id, rowId: `row-${id}`, text, createdAt: new Date(1_000_000).toISOString(), notes: [], ...over,
})

describe('Journal · the Pendenzen block', () => {
  const open = [
    pendenz('p1', 'Absperrmaterial Kreuzung', { urgent: true }),
    pendenz('p2', 'Polizei aufgeboten', {
      notes: [
        { rowId: 'n1', text: 'Verkehrsdienst eingerichtet', at: new Date(1_020_000).toISOString() },
        { rowId: 'n2', text: 'Umleitung signalisiert', at: new Date(1_030_000).toISOString() },
      ],
    }),
  ]

  // ⚠️ EVERY item and EVERY Meldung. The block was capped at four rows once, with «12 offen» in
  // its own heading — and showed one Meldung of three, which read as the whole story.
  it('shows every open item with its whole thread', () => {
    setup({ openReminders: open })
    expect(screen.getByText('Absperrmaterial Kreuzung')).toBeTruthy()
    expect(screen.getByText('Polizei aufgeboten')).toBeTruthy()
    expect(screen.getByText('Verkehrsdienst eingerichtet')).toBeTruthy()
    expect(screen.getByText('Umleitung signalisiert')).toBeTruthy()
  })

  // ⚠️ TWO scroll areas, stacked — the box ENTIRELY above the log, never inside it. Nested, the
  // block was sticky and opaque over the list it belonged to: log rows ran behind it and were
  // sliced through their letters at its lower edge. This is the invariant that makes that
  // impossible, and it is the one thing about the arrangement jsdom can actually check.
  it('puts the Pendenzen box beside the log, not inside it', () => {
    setup({ openReminders: open })
    const box = document.querySelector('.jr-pinned')!
    const log = document.querySelector('.history-list')!
    expect(log.contains(box)).toBe(false)
    expect(box.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // …and every row the landing/jump machinery can reach lives in the log's scrollport
    expect(box.querySelector('[data-ev]')).toBeNull()
  })

  // mock 6A, Verlauf side: who an item is for, and that it was typed on the Tafel — a tap opens it
  it('says «Wer» under an item that has one, and «von der Tafel» opens the page', () => {
    const onOpenTafel = vi.fn()
    setup({ openReminders: [pendenz('p3', 'Gemeinde informieren', { assignee: 'EL', origin: 'tafel' }), pendenz('p4', 'Lüfter holen')], onOpenTafel })
    const rows = document.querySelectorAll('.jr-pinned-row')
    expect(rows[0].querySelector('.jr-pinned-wer')?.textContent).toBe('Wer: EL')
    expect(rows[0].querySelector('.jr-pinned-meta .jr-pinned-from')?.textContent).toBe('von der Tafel')
    expect(rows[1].querySelector('.jr-pinned-meta')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /von der Tafel/ }))
    expect(onOpenTafel).toHaveBeenCalledTimes(1)
  })

  // Nothing open ⇒ no box, and the log has the whole drawer. That is the state most of an
  // Einsatz is in, and an empty amber frame standing over it would cost height for no content.
  it('draws no box at all when nothing is open', () => {
    setup({ openReminders: [] })
    expect(document.querySelector('.jr-pinned')).toBeNull()
  })

  // duck sweep LISTS.6: the item's words open the same detail sheet as its row in the log, and the
  // sheet's «Meldung erfassen» is the Meldung; the box ticks it off
  it('tapping an item opens its sheet, which writes a Meldung on it; the box ticks it off', () => {
    const onReminderNote = vi.fn()
    const onReminderTick = vi.fn()
    setup({
      events: [{ id: 'r-p1', t: '', at: new Date(1_000_000).toISOString(), text: 'Absperrmaterial Kreuzung',
        icon: 'type', kind: 'journal', reminder: { op: 'created', id: 'p1', text: 'Absperrmaterial Kreuzung' } }],
      openReminders: [pendenz('p1', 'Absperrmaterial Kreuzung', { rowId: 'r-p1' })], onReminderNote, onReminderTick,
    })
    fireEvent.click(document.querySelector('.jr-pinned-text')!)
    fireEvent.click(screen.getByRole('button', { name: 'Meldung erfassen' }))
    expect(onReminderNote).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }))
    fireEvent.click(document.querySelector('.jr-pinned-row [role="checkbox"]')!)
    expect(onReminderTick).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), true)
  })

  // A session with neither hand (a viewer, a link) reads the block: the box and the text are
  // read-outs, not dead buttons (RBAC audit §4, 22.10.2026).
  it('without handlers the box and the text are read-outs, not buttons', () => {
    setup({ openReminders: open })
    const row = document.querySelector('.jr-pinned-row')!
    expect(row.querySelector('[role="checkbox"]')).toBeNull()
    expect(row.querySelector('[data-pendenz]')!.tagName).toBe('SPAN')
    expect(row.querySelector('.jr-pinned-text')!.tagName).toBe('SPAN')
    expect(row.querySelector('button:disabled')).toBeNull()
  })

  // ⚠️ The time column says WHEN IT WAS RAISED — an Auftrag has no Fälligkeit, because nobody
  // checks in on a Schadenplatz. It is a read-out: the hidden clock ⇄ age toggle went (LISTS.6).
  it('prints the raised clock in the time column, as a read-out', () => {
    setup({ openReminders: open })
    const times = [...document.querySelectorAll('.jr-when')]
    expect(times.every((e) => /^\d{2}:\d{2}/.test(e.textContent ?? '') && e.tagName === 'SPAN')).toBe(true)
  })

  // S5 (staging review 06.11.2026): across midnight a bare «23:43» above «00:40» read as the newer
  it('puts the day under the clock of an item raised on another day, and only there', () => {
    setup({ openReminders: [
      pendenz('p1', 'Gestern erfasst', { createdAt: new Date(Date.now() - 86_400_000).toISOString() }),
      pendenz('p2', 'Heute erfasst', { createdAt: new Date().toISOString() }),
    ] })
    const days = [...document.querySelectorAll('.jr-when')].map((e) => e.querySelector('small')?.textContent ?? null)
    expect(days[0]).toMatch(/^\d{2}\.\d{2}\.$/)
    expect(days[1]).toBeNull()
  })

  // ⚠️ The box ticks in BOTH places, and it is the same call in both — one appended row, never a
  // mutation of the row that raised the item.
  it('ticks the same item off from the log row as from the block', () => {
    const onReminderTick = vi.fn()
    setup({
      events: [{ id: 'e1', t: '', at: new Date(1_000_000).toISOString(), text: 'Absperrmaterial Kreuzung',
        icon: 'type', kind: 'journal', reminder: { op: 'created', id: 'p1', text: 'Absperrmaterial Kreuzung' } }],
      openReminders: [pendenz('p1', 'Absperrmaterial Kreuzung')],
      onReminderTick,
    })
    fireEvent.click(document.querySelector('.hist-ev [role="checkbox"]')!)
    expect(onReminderTick).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), true)
    fireEvent.click(document.querySelector('.jr-pinned-row [role="checkbox"]')!)
    expect(onReminderTick).toHaveBeenCalledTimes(2)
    expect(onReminderTick).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'p1' }), true)
  })

  // duck sweep ELEM.2 (owner, 17.11.2026): the tick is TWO-WAY – a ticked box takes it back, in
  // the log and in the block, where a row ticked in this opening stays (ticked) until it closes
  it('a ticked box reopens the item, in the log row and in the block', () => {
    const onReminderTick = vi.fn()
    const events = [{ id: 'e1', t: '', at: new Date(1_000_000).toISOString(), text: 'Absperrmaterial Kreuzung',
      icon: 'type', kind: 'journal' as const, reminder: { op: 'created' as const, id: 'p1', text: 'Absperrmaterial Kreuzung' } }]
    const base = { events, plans: [], live: liveTargets([], [], {}), onSelect: vi.fn(), onClose: vi.fn(), onReminderTick }
    const { rerender } = render(<Journal {...base} openReminders={[pendenz('p1', 'Absperrmaterial Kreuzung')]} />)
    fireEvent.click(document.querySelector('.jr-pinned-row [role="checkbox"]')!)
    // the item is closed now – the block keeps its row, ticked
    rerender(<Journal {...base} openReminders={[]} />)
    const pinned = document.querySelector('.jr-pinned-row [role="checkbox"]')!
    expect(pinned.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(pinned)
    expect(onReminderTick).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'p1' }), false)
    const logBox = document.querySelector('.hist-ev [role="checkbox"]')!
    expect(logBox.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(logBox)
    expect(onReminderTick).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'p1', text: 'Absperrmaterial Kreuzung' }), false)
  })

  // …and the row that CLOSED it is a fact, not a switch: its box says what happened
  it('the done row is a read-out', () => {
    setup({
      events: [{ id: 'd1', t: '', at: new Date(1_030_000).toISOString(), icon: 'check', kind: 'reminder',
        text: 'Pendenz erledigt: Absperrmaterial', reminder: { op: 'done', id: 'p1' } }],
      openReminders: [],
      onReminderTick: vi.fn(),
    })
    expect(document.querySelector('[data-ev="d1"] [data-pendenz="done"]')).toBeTruthy()
    expect(document.querySelector('[data-ev="d1"] [role="checkbox"]')).toBeNull()
  })

  // ⚠️ A Meldung stands where it happened, among everything else — so it has to name the item it
  // answers, or three «Pendenz» rows in a row are three unrelated sentences.
  it('a Meldung row in the log names the item it belongs to, and jumps to it', () => {
    setup({
      events: [
        { id: 'n1', t: '', at: new Date(1_020_000).toISOString(), text: 'Fahrzeug unterwegs',
          icon: 'type', kind: 'journal', reminder: { op: 'note', id: 'p1' } },
        { id: 'e1', t: '', at: new Date(1_000_000).toISOString(), text: 'Auftrag · Absperrmaterial Kreuzung',
          icon: 'type', kind: 'journal', reminder: { op: 'created', id: 'p1', text: 'Absperrmaterial Kreuzung' } },
      ],
      openReminders: [pendenz('p1', 'Absperrmaterial Kreuzung')],
    })
    const ref = document.querySelector('.jr-note-on') as HTMLButtonElement
    expect(ref.textContent).toContain('Absperrmaterial Kreuzung')
    fireEvent.click(ref)
    expect(cls('e1')).toContain('jr-flash')
  })
})

// ⚠️ The row's text is the ONE string the Verlauf, the Rapport and the hash chain all read
// (lib/journalEntry). The classification column changed what is DRAWN around it, and this pins
// that it changed nothing about the string itself.
// ⚠️ The user's decision (24.09.2026): the pinned block is part of what the funnel narrows —
// hidden under a filter that leaves «Pendenz» unticked, back when it is ticked or cleared.
describe('Journal · the Pendenzen block under the funnel', () => {
  const rows: TimelineEvent[] = [
    { ...row('auf', 1_050_000, 'Auftrag · Trupp 2 sichert'), entryType: 'auftrag' },
    { ...row('pnd', 1_020_000, 'Lüfter nachfordern'), kind: 'reminder', reminder: { op: 'created', id: 'p1' } },
  ]
  const tick = async (word: string) => {
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: new RegExp(word) }))
  }

  it('hides the block while only «Auftrag» is ticked, and shows it with «Pendenz» or «Alle zeigen»', async () => {
    setup({ events: rows, openReminders: [pendenz('p1', 'Lüfter nachfordern', { rowId: 'pnd' })] })
    expect(document.querySelector('.jr-pinned')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Verlauf filtern' }))
    await tick('Auftrag')
    await waitFor(() => expect(document.querySelector('.jr-pinned')).toBeNull())

    await tick('Pendenz')
    await waitFor(() => expect(document.querySelector('.jr-pinned')).not.toBeNull())

    await tick('Pendenz') // untick: «Auftrag» alone again
    await waitFor(() => expect(document.querySelector('.jr-pinned')).toBeNull())
    // the way out is the «Gefiltert:» strip's (components/FilterStrip)
    fireEvent.click(screen.getByRole('button', { name: 'Alle zeigen' }))
    await waitFor(() => expect(document.querySelector('.jr-pinned')).not.toBeNull())
  })

  // sweep E.9: an Auftrag raised with the ring counts under «Auftrag» AND «Pendenz» – «Alle» still
  // counts it once. «Alle» is the FIRST row and ticked while nothing is filtered (button sweep
  // HEADS.7, 17.11.2026 – every box stood empty, «Alle zeigen» an action at the bottom)
  it('counts a typed Pendenz row under both, and «Alle» – first, ticked – counts rows', async () => {
    const ringed = [...rows, { ...row('rauf', 1_010_000, 'Auftrag · Leiter stellen'), entryType: 'auftrag', reminder: { op: 'created', id: 'p2' } } as TimelineEvent]
    setup({ events: ringed })
    fireEvent.click(screen.getByRole('button', { name: 'Verlauf filtern' }))
    const count = async (word: RegExp) => (await screen.findByRole('menuitemcheckbox', { name: word })).querySelector('.jr-filter-count')?.textContent
    expect(await count(/Pendenz/)).toBe('2')
    expect(await count(/Auftrag/)).toBe('2')
    const all = await screen.findByRole('menuitemcheckbox', { name: /^Alle/ })
    expect(all.querySelector('.jr-filter-count')?.textContent).toBe('3')
    expect(all.getAttribute('aria-checked')).toBe('true')
    expect(screen.getAllByRole('menuitemcheckbox')[0]).toBe(all)
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /Auftrag/ }))
    await waitFor(() => expect(all.getAttribute('aria-checked')).toBe('false'))
  })
})

describe('Journal · the classification column', () => {
  const auftrag: TimelineEvent = {
    id: 'a1', t: '', at: new Date(1_000_000).toISOString(), icon: 'type', kind: 'journal',
    entryType: 'auftrag', text: 'Auftrag · Trupp 1 Innenangriff über das Treppenhaus',
    reminder: { op: 'created', id: 'p1', text: 'Trupp 1 Innenangriff über das Treppenhaus' },
  }
  const textOf = (id: string) => document.querySelector(`[data-ev="${id}"] .jr-text`)?.textContent ?? ''

  // The PRINT drops the «Auftrag · » prefix because its Bereich column says the word (report ·
  // withoutAreaPrefix). The screen has no such column, so the sentence stays exactly as written.
  it('draws the record’s own string, prefix and all', () => {
    setup({ events: [auftrag], openReminders: [pendenz('p1', 'Trupp 1 Innenangriff über das Treppenhaus')] })
    expect(textOf('a1')).toBe(auftrag.text)
  })

  // ⚠️ It read «AUFTRAG  PENDENZ  Auftrag · Trupp 1 …» — the word twice in a chip and once more
  // in the sentence it was composed into.
  it('says each word once: no Bereich chip, no Pendenz chip', () => {
    setup({ events: [auftrag], openReminders: [pendenz('p1', 'Trupp 1 Innenangriff über das Treppenhaus')] })
    expect(document.querySelectorAll('.jr-chip')).toHaveLength(0)
    expect(document.querySelector('[data-ev="a1"]')!.textContent).not.toContain('Pendenz')
  })

  it('gives the row that raised an item the ring, and the closed one the closed ring', () => {
    setup({
      events: [
        { id: 'd1', t: '', at: new Date(1_030_000).toISOString(), icon: 'check', kind: 'reminder',
          text: 'Pendenz erledigt: Lüfter prüfen', reminder: { op: 'done', id: 'p2' } },
        { id: 'u1', t: '', at: new Date(1_020_000).toISOString(), icon: 'type', kind: 'journal',
          text: 'Lüftungsanlage prüfen', reminder: { op: 'created', id: 'p3' } },
        auftrag,
      ],
      openReminders: [pendenz('p3', 'Lüftungsanlage prüfen', { urgent: true })],
    })
    // p3 is still open and dringend; p1 is gone from the open set, so its row is erledigt
    expect(document.querySelector('[data-ev="u1"] [data-pendenz="urgent"]')).toBeTruthy()
    expect(document.querySelector('[data-ev="a1"] [data-pendenz="done"]')).toBeTruthy()
    expect(document.querySelector('[data-ev="d1"] [data-pendenz="done"]')).toBeTruthy()
  })

  // «wieder in …» — the Führungsrhythmus move: the done row offers the next Wiedervorlage.
  it('offers «wieder in 30/60 min» on a done row, and reports id + minutes', () => {
    const onReminderAgain = vi.fn()
    setup({
      events: [
        { id: 'd1', t: '', at: new Date(1_030_000).toISOString(), icon: 'check', kind: 'reminder',
          text: 'Pendenz erledigt: Lagerapport durchführen', reminder: { op: 'done', id: 'p2' } },
        auftrag,
      ],
      onReminderAgain,
    })
    const chips = document.querySelectorAll('[data-ev="d1"] .jr-again-btn')
    expect(chips).toHaveLength(2)
    // under the sentence, not beside it: there they squeezed it to a word a line (27.10.2026)
    expect(chips[0].closest('.jr-meta')).toBeTruthy()
    fireEvent.click(chips[0])
    expect(onReminderAgain).toHaveBeenCalledWith('p2', 30)
    // …and never on the row that raised the item, or without the handler (viewer/replay)
    expect(document.querySelectorAll('[data-ev="a1"] .jr-again-btn')).toHaveLength(0)
  })

  // ⚠️ «Erledigt» → «Rückgängig» appends `reopened`: the item is open again, and the old done row
  // describes nothing current. It kept the closed ring and offered «wieder in 30», which raised a
  // DUPLICATE of the open item (review 24.09.2026).
  it('a done row whose item was reopened wears no closed ring and offers no «wieder in»', () => {
    const onReminderAgain = vi.fn()
    setup({
      events: [
        { id: 'r1', t: '', at: new Date(1_040_000).toISOString(), icon: 'type', kind: 'reminder',
          text: 'Pendenz wieder offen: Lagerapport durchführen', reminder: { op: 'reopened', id: 'p2' } },
        { id: 'd1', t: '', at: new Date(1_030_000).toISOString(), icon: 'check', kind: 'reminder',
          text: 'Pendenz erledigt: Lagerapport durchführen', reminder: { op: 'done', id: 'p2' } },
        { id: 'c1', t: '', at: new Date(1_000_000).toISOString(), icon: 'type', kind: 'journal',
          text: 'Lagerapport durchführen', reminder: { op: 'created', id: 'p2' } },
      ],
      openReminders: [pendenz('p2', 'Lagerapport durchführen', { rowId: 'c1' })],
      onReminderAgain,
    })
    expect(document.querySelector('[data-ev="d1"] [data-pendenz="done"]')).toBeNull()
    expect(document.querySelectorAll('[data-ev="d1"] .jr-again-btn')).toHaveLength(0)
    // the row that raised it is open again, and says so
    expect(document.querySelector('[data-ev="c1"] [data-pendenz="open"]')).toBeTruthy()
  })

  // a one-time action (05.11.2026: a double tap raised two) – while the item it raised is open,
  // the done row says so instead of offering the chips again
  it('a done row whose «wieder in» is still open shows ✓ «↻ in 30 min gesetzt», no chips', () => {
    setup({
      events: [
        { id: 'n1', t: '', at: new Date(1_040_000).toISOString(), icon: 'bell', kind: 'reminder',
          text: 'Erinnerung gesetzt: Lagerapport durchführen',
          reminder: { op: 'created', id: 'p3', dueAt: new Date(1_040_000 + 30 * 60_000).toISOString(), text: 'Lagerapport durchführen', again: 'p2' } },
        { id: 'd1', t: '', at: new Date(1_030_000).toISOString(), icon: 'check', kind: 'reminder',
          text: 'Pendenz erledigt: Lagerapport durchführen', reminder: { op: 'done', id: 'p2' } },
      ],
      openReminders: [pendenz('p3', 'Lagerapport durchführen', { rowId: 'n1' })],
      onReminderAgain: vi.fn(),
    })
    expect(document.querySelectorAll('[data-ev="d1"] .jr-again-btn')).toHaveLength(0)
    expect(document.querySelector('[data-ev="d1"] [role="status"]')?.textContent).toContain('↻ in 30 min gesetzt')
  })

  it('renders no «wieder in» chips when the handler is absent', () => {
    setup({
      events: [
        { id: 'd1', t: '', at: new Date(1_030_000).toISOString(), icon: 'check', kind: 'reminder',
          text: 'Pendenz erledigt: Lagerapport durchführen', reminder: { op: 'done', id: 'p2' } },
      ],
    })
    expect(document.querySelectorAll('.jr-again-btn')).toHaveLength(0)
  })

  // a Meldung and a snooze are log lines ABOUT the item — they keep their glyph and, for the
  // Meldung, the anchor that names which item it answers
  it('leaves a Meldung row its own glyph', () => {
    setup({
      events: [{ id: 'n1', t: '', at: new Date(1_020_000).toISOString(), icon: 'type', kind: 'journal',
        text: 'Lüfter läuft', reminder: { op: 'note', id: 'p1' } }],
    })
    expect(document.querySelector('[data-ev="n1"] [data-pendenz]')).toBeNull()
    expect(document.querySelector('[data-ev="n1"] .ic use')?.getAttribute('href')).toBe('#type')
  })

  // «Nachtrag» / «Korrigiert HH:MM Uhr» / «Insgesamt 6×» are footnotes on the row: they belong UNDER the
  // sentence – in front of it they pushed the text off its axis, beside it (in the trail) they
  // took half a phone row and broke «Audionotiz» mid-word (27.10.2026, #12).
  it('puts the footnotes under the sentence, not in the trail', () => {
    const at = new Date(1_060_000).toISOString()
    setup({ events: [{ ...events[0], correctedAt: at }, ...events.slice(1)] })
    const row = document.querySelector('[data-ev="r3"]')!
    const foot = row.querySelector('.jr-foot')!
    expect(foot.textContent).toMatch(/^Korrigiert \d{1,2}:\d{2} Uhr$/)
    expect(foot.closest('.jr-main')).toBeTruthy()
    expect(foot.closest('.jr-trail')).toBeNull()
    expect(row.querySelector('.jr-text')!.compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

// owner pick UX journeys B2·6: «Zeit korrigieren» beside «Text bearbeiten» – an appended patch,
// and the row says it was moved and when it was written
describe('Journal · correcting a line\'s time', () => {
  beforeEach(() => {
    Element.prototype.scrollTo = Element.prototype.scrollTo ?? (() => {})
    stubMatchMedia((q) => q.includes('fine'))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('Esc in the time picker gives the focus back to «Zeit korrigieren»', async () => {
    setup({ onEditTime: vi.fn() })
    fireEvent.click(screen.getByText('Feuer aus'))
    const button = screen.getByRole('button', { name: 'Zeit korrigieren' })
    fireEvent.click(button)
    await screen.findByRole('dialog', { name: 'Geschehen um' })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Geschehen um' })).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it('patches the time from the row\'s detail sheet', async () => {
    const onEditTime = vi.fn()
    setup({ onEditTime })
    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(screen.getByRole('button', { name: 'Zeit korrigieren' }))
    const pop = await screen.findByRole('dialog', { name: 'Geschehen um' })
    const field = pop.querySelector('input[type="text"], input:not([type])') as HTMLInputElement
    const was = new Date(1_060_000)
    const to = new Date(was.getTime() - 5 * 60_000)
    fireEvent.change(field, { target: { value: `${String(to.getHours()).padStart(2, '0')}:${String(to.getMinutes()).padStart(2, '0')}` } })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(onEditTime).toHaveBeenCalledOnce()
    const [id, at] = onEditTime.mock.calls[0]
    expect(id).toBe('r3')
    expect(Math.floor(Date.parse(at) / 60_000)).toBe(Math.floor(to.getTime() / 60_000))
  })

  it('says under the row that its time was corrected and when it was written', () => {
    setup({ events: [{ ...events[0], atOriginal: new Date(1_260_000).toISOString(), timeCorrectedAt: new Date(1_500_000).toISOString() }, ...events.slice(1)] })
    expect(document.querySelector('[data-ev="r3"] .jr-foot')!.textContent).toMatch(/^Zeit korrigiert \d{1,2}:\d{2} · erfasst \d{1,2}:\d{2}$/)
  })
})

describe('Journal · correcting a line (append-only)', () => {
  const sysRow: TimelineEvent = {
    id: 's1', t: '', at: new Date(1_050_000).toISOString(),
    text: 'Trupp 2 eingerückt', icon: 'people', kind: 'team',
  }
  // the pen lives in the row's detail sheet since 29.08. (variant 2): tap the row, then the action
  const penInSheet = () => screen.queryByRole('button', { name: 'Text bearbeiten' })

  it('offers the pen — in the row’s detail sheet — on what a person typed', () => {
    setup({ onEditText: vi.fn() })
    fireEvent.click(screen.getByText('Feuer aus'))
    expect(penInSheet()).toBeTruthy()
  })

  // ⚠️ The whole point of the rule: rewriting «Trupp 2 eingerückt» would make the record state
  // an action that never happened that way. A system row opens no detail sheet at all.
  it('never offers it on a row the app wrote about an action', () => {
    setup({ events: [sysRow, ...events], onEditText: vi.fn() })
    fireEvent.click(screen.getByText('Trupp 2 eingerückt'))
    expect(penInSheet()).toBeNull()
  })

  it('is absent entirely for a viewer (no handler)', () => {
    setup()
    fireEvent.click(screen.getByText('Feuer aus'))
    expect(penInSheet()).toBeNull()
  })

  it('patches the row instead of editing it, and drops an empty correction', () => {
    const onEditText = vi.fn()
    setup({ onEditText })
    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(penInSheet()!)
    // the correction's textarea – the list row's search field is a textbox too, always in view
    const box = () => document.querySelector('textarea')!
    fireEvent.change(box(), { target: { value: '   ' } })
    fireEvent.click(screen.getByText('Speichern'))
    expect(onEditText).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(penInSheet()!)
    fireEvent.change(box(), { target: { value: 'Feuer aus, Nachkontrolle läuft' } })
    fireEvent.click(screen.getByText('Speichern'))
    expect(onEditText).toHaveBeenCalledWith('r3', 'Feuer aus, Nachkontrolle läuft')
  })

  // UX pattern sweep 29.11.2026, block 4: the drawer's ✕ (the scrim, a swipe, back – one onClose)
  // dropped a typed correction; only Esc saved it. Every close saves it now.
  it('saves a typed correction when the drawer closes, once', () => {
    const onEditText = vi.fn()
    const { onClose } = setup({ onEditText })
    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(penInSheet()!)
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Feuer aus, Nachkontrolle' } })
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.closeDialog }))
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.closeDialog }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onEditText).toHaveBeenCalledExactlyOnceWith('r3', 'Feuer aus, Nachkontrolle')
  })

  // from 1920px the drawer stands beside the work: a tap on the map leaves it, it does not close it
  it('beside the work: a tap outside saves the typed correction once and the drawer stays', () => {
    const onEditText = vi.fn()
    const { onClose } = setup({ onEditText, beside: true })
    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(penInSheet()!)
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Feuer aus, Nachkontrolle' } })
    fireEvent.pointerDown(document.body)
    fireEvent.pointerDown(document.body)
    expect(onEditText).toHaveBeenCalledExactlyOnceWith('r3', 'Feuer aus, Nachkontrolle')
    expect(document.querySelector('textarea')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('beside the work: Escape leaves the correction’s field, then saves it, and only then closes', async () => {
    const onEditText = vi.fn()
    const { onClose } = setup({ onEditText, beside: true })
    const settle = () => new Promise((r) => setTimeout(r, 30))
    await settle()
    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(penInSheet()!)
    await settle()
    const box = document.querySelector('textarea')!
    fireEvent.change(box, { target: { value: 'Feuer aus, Nachkontrolle' } })
    fireEvent.keyDown(box, { key: 'Escape' })
    await settle()
    expect(onEditText).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await settle()
    expect(onEditText).toHaveBeenCalledExactlyOnceWith('r3', 'Feuer aus, Nachkontrolle')
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await settle()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('beside the work: a tap outside leaves a ticked Pendenz in the box, to be taken back', () => {
    const base = { events, plans: [], live: liveTargets([], [], {}), onSelect: vi.fn(), onClose: vi.fn(), onReminderTick: vi.fn(), beside: true }
    const view = render(<Journal {...base} openReminders={[pendenz('p1', 'Absperrmaterial Kreuzung')]} />)
    fireEvent.click(document.querySelector('.jr-pinned-row [role="checkbox"]')!)
    view.rerender(<Journal {...base} openReminders={[]} />)
    fireEvent.pointerDown(document.body)
    expect(document.querySelector('.jr-pinned-row [role="checkbox"]')!.getAttribute('aria-checked')).toBe('true')
  })

  // lead's Sol check (#906, item 1): a teardown – «Wiedergabe», another Einsatz opened – writes
  // nothing: the correction must never land in the outgoing Einsatz or a replay
  it('writes nothing when the drawer is torn down without its own close', () => {
    const onEditText = vi.fn()
    setup({ onEditText })
    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(penInSheet()!)
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Feuer aus, Nachkontrolle' } })
    cleanup()
    expect(onEditText).not.toHaveBeenCalled()
  })

  // Sol review r2: another device corrects the row while the editor stands open, untouched here
  it('writes nothing on close over a correction synced meanwhile', () => {
    const onEditText = vi.fn()
    const props: React.ComponentProps<typeof Journal> = { events, plans: [], live: liveTargets([], [], {}), onSelect: vi.fn(), onClose: vi.fn(), onEditText }
    const view = render(<StrictMode><Journal {...props} /></StrictMode>)
    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(penInSheet()!)
    view.rerender(<StrictMode><Journal {...props} events={[row('r3', 1_060_000, 'Feuer aus, von Tablet 2'), ...events.slice(1)]} /></StrictMode>)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.closeDialog }))
    expect(onEditText).not.toHaveBeenCalled()
  })

  // Sol review r2: a second «Text bearbeiten» replaced a typed correction
  it('saves a typed correction before the next one opens', () => {
    const onEditText = vi.fn()
    setup({ onEditText })
    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(penInSheet()!)
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Feuer aus, Nachkontrolle' } })
    fireEvent.click(screen.getByText('Trupp 1 im Einsatz'))
    fireEvent.click(penInSheet()!)
    expect(onEditText).toHaveBeenCalledExactlyOnceWith('r3', 'Feuer aus, Nachkontrolle')
  })

  // Sol review r3: «Text bearbeiten» again on the same row keeps the open draft
  it('keeps the open draft when the same row is opened again', () => {
    const onEditText = vi.fn()
    setup({ onEditText })
    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(penInSheet()!)
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Feuer aus, Nachkontrolle' } })
    fireEvent.click(document.querySelector<HTMLElement>('[data-ev="r3"]')!)
    fireEvent.click(penInSheet()!)
    expect(document.querySelector('textarea')!.value).toBe('Feuer aus, Nachkontrolle')
    expect(onEditText).not.toHaveBeenCalled()
  })

  it('writes nothing on close for a correction left as it was', () => {
    const onEditText = vi.fn()
    setup({ onEditText })
    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(penInSheet()!)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.closeDialog }))
    expect(onEditText).not.toHaveBeenCalled()
  })

  // «Text bearbeiten» closes the sheet and opens the field: the operator types next, without a tap
  // ⚠️ The row holds focus, as a real tap leaves it: the sheet's focus return (a microtask after
  // the close) went back to it and took the caret from the field. fireEvent.click alone focuses nothing.
  it('puts the caret in the correction, at the end of the words', async () => {
    setup({ onEditText: vi.fn() })
    const rowEl = document.querySelector<HTMLElement>('[data-ev="r3"]')!
    rowEl.focus()
    fireEvent.click(rowEl)
    fireEvent.click(penInSheet()!)
    await act(async () => { await Promise.resolve() })
    const box = document.querySelector('textarea')!
    expect(document.activeElement).toBe(box)
    expect(box.selectionStart).toBe('Feuer aus'.length)
  })

  // Space and Enter are the row's own «open» keys – typed in the field inside it, they are text
  it('a key typed in the correction stays in the field and does not reopen the row', () => {
    setup({ onEditText: vi.fn() })
    fireEvent.click(screen.getByText('Feuer aus'))
    fireEvent.click(penInSheet()!)
    const box = document.querySelector('textarea')!
    for (const key of [' ', 'Enter']) {
      const typed = fireEvent.keyDown(box, { key })
      expect(typed).toBe(true) // not preventDefault-ed: the space reaches the text
    }
    expect(penInSheet()).toBeNull()
  })

  // the corrected words must never pass for the ones spoken at the time
  it('marks a corrected line with the time of the correction', () => {
    const at = new Date(1_060_000).toISOString()
    setup({ events: [{ ...events[0], correctedAt: at }, ...events.slice(1)] })
    expect(screen.getByText(/^Korrigiert \d{1,2}:\d{2} Uhr$/)).toBeTruthy()
  })
})

// ── the audio row (variant 2, 29.08.) ───────────────────────────────────────────────────────
// Durchhören and Transkript were ~30px icons beside the play circle — three equal-weight
// targets where only playback is time-critical. The row keeps ONLY the play circle inline;
// the paperwork actions live in the detail sheet the row's tap opens, and the amber
// missing-transcript state stays visible on the row itself.
describe('Journal · the audio row', () => {
  const memo: TimelineEvent = {
    id: 'm1', t: '', at: new Date(1_050_000).toISOString(), text: 'Audionotiz (6s)',
    icon: 'mic', kind: 'audio', audioUrl: 'blob:memo',
    audioMeta: { source: 'recorded', startedAt: new Date(1_044_000).toISOString(), durationSec: 6 },
  }

  it('keeps ONLY the play circle inline — Durchhören + Transkript moved into the sheet', () => {
    setup({ events: [memo], onTranscript: vi.fn(), onOpenPlayer: vi.fn() })
    const row = document.querySelector('[data-ev="m1"]')!
    expect(row.querySelector('.tl-play')).toBeTruthy()
    expect(row.querySelector('.jr-jump')).toBeNull()
    // the missing transcript keeps its amber ON the row, as a chip under the sentence (#12)
    expect(row.querySelector('.jr-meta .jr-tx-miss')).toBeTruthy()
    expect(row.querySelector('.jr-trail .jr-tx-miss')).toBeNull()
    fireEvent.click(screen.getByText('Audionotiz (6s)'))
    expect(screen.getByRole('button', { name: 'Durchhören' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Transkript ergänzen' })).toBeTruthy()
  })

  it('…and the chip goes once the memo has words', () => {
    setup({ events: [{ ...memo, transcript: 'Sanität eingetroffen' }], onTranscript: vi.fn() })
    expect(document.querySelector('[data-ev="m1"] .jr-tx-miss')).toBeNull()
  })

  it('hands Durchhören over to the player sheet', () => {
    const onOpenPlayer = vi.fn()
    setup({ events: [memo], onOpenPlayer })
    fireEvent.click(screen.getByText('Audionotiz (6s)'))
    fireEvent.click(screen.getByRole('button', { name: 'Durchhören' }))
    expect(onOpenPlayer).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }))
  })
})

// ── the jump back from a Plan row ───────────────────────────────────────────────────────────
// The Lage's rows have always carried an `entityId` and flown to it. The Plan's carried the plan
// document and nothing else, so «Symbol "Löschleitung" auf Plan gesetzt» opened the Gebäude at
// whatever floor was showing and selected nothing. Placements record annoId + px/py + floor now
// (Whiteboard · PlanLogExtra); the record is append-only, so the rows written before that will
// never have them and must still land on their plan.
describe('Journal · a Plan row jumps back', () => {
  const planRow = (over: Partial<TimelineEvent>): TimelineEvent => ({
    id: 'p1', t: '', at: new Date(1_050_000).toISOString(), text: 'Symbol "Löschleitung" auf Plan gesetzt',
    icon: 'hex', kind: 'symbol', surface: 'plan', planId: 'geb', ...over,
  })

  it('carries the placed object and its spot', () => {
    const onSelect = vi.fn()
    setup({ events: [planRow({ annoId: 's7', px: 0.4, py: 0.6, floor: 2 })], onSelect })
    fireEvent.click(screen.getByText(/Löschleitung/))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
      planId: 'geb', annoId: 's7', px: 0.4, py: 0.6, floor: 2,
    }))
  })

  it('⚠️ an old row without them still opens its plan rather than nothing', () => {
    const onSelect = vi.fn()
    setup({ events: [planRow({})], onSelect })
    fireEvent.click(screen.getByText(/Löschleitung/))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ planId: 'geb' }))
  })

  // undo/redo, and a Pendenz that happened to be ticked off while the Plan was open, are lines
  // ABOUT the surface rather than places on it — the journal is a record, not a UI
  it('leaves lines that are not about a place inert', () => {
    const onSelect = vi.fn()
    setup({
      events: [
        planRow({ id: 'h1', text: 'Rückgängig', icon: 'undo', kind: 'history' }),
        planRow({ id: 'd1', text: 'Pendenz erledigt: Absperrmaterial', icon: 'check', kind: 'reminder' }),
      ],
      onSelect,
    })
    fireEvent.click(screen.getByText('Rückgängig'))
    fireEvent.click(screen.getByText('Pendenz erledigt: Absperrmaterial'))
    expect(onSelect).not.toHaveBeenCalled()
  })
})

// An entry that carries an address — the Meldung's ticket, a Merkblatt — should be openable
// where it is read, not a string somebody retypes into a browser at 3am.
describe('Journal · an address in an entry', () => {
  const withUrl = [row('u1', 1_010_000, 'Merkblatt unter www.vkf.ch beachten')]

  it('renders it as a link that opens away from the app', () => {
    setup({ events: withUrl })
    const a = screen.getByText('www.vkf.ch')
    expect(a.tagName).toBe('A')
    expect(a.getAttribute('href')).toBe('https://www.vkf.ch')
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toBe('noopener noreferrer')
  })

  // ⚠️ …and the tap belongs to the link alone. A row seeks the Wiedergabe under the finger, so
  // without the stop, opening the address would also move the playhead.
  it('does not also tap the row it sits in', () => {
    const onSeekTo = vi.fn()
    setup({ events: withUrl, replayAtMs: 1_060_000, onSeekTo })
    fireEvent.click(screen.getByText('www.vkf.ch'))
    expect(onSeekTo).not.toHaveBeenCalled()
  })
})

// The Beilagen chip's href is row data another device wrote — the chip may only link to what
// safeHref (lib/mediaUrl) vouches for. Defence in depth beside the server's ingest validation.
describe('Journal · Beilagen chips (files on a row)', () => {
  const withFiles = [{
    ...row('f1', 1_000_000, 'Bericht angehängt'),
    files: [
      { url: '/api/media/abc', name: 'Bericht.pdf' },
      { url: 'javascript:alert(1)', name: 'Falle.pdf' },
    ],
  }]

  it('distinguishes the offline PDF and ZIP even when the shared filename would truncate', () => {
    const names = ['Original Brand Dachstock.pdf', 'Original Brand Dachstock.zip']
    setup({ events: [{
      ...row('sysoffline123', 1_000_000, 'Original als Beilage gesichert'),
      files: names.map((name, i) => ({ name, url: `/api/media/file${i}` })),
    }] })
    const links = [...document.querySelectorAll<HTMLAnchorElement>('.jr-file')]
    expect(links.map(link => link.textContent)).toEqual(['PDF', 'ZIP'])
    expect(links.map(link => link.download)).toEqual(names)
    expect(links.map(link => link.getAttribute('aria-label'))).toEqual(names.map(name => `${appConfig.copy.journal.attachOpen}: ${name}`))
  })

  it('links the chip to the store URL, carrying the operator’s filename', () => {
    setup({ events: withFiles })
    const chips = [...document.querySelectorAll<HTMLAnchorElement>('.jr-file')]
    expect(chips.map((c) => c.getAttribute('href'))).toEqual(['/api/media/abc?name=Bericht.pdf', null])
    expect(chips[0].getAttribute('download')).toBe('Bericht.pdf')
  })

  it('a poisoned URL keeps the chip — the NAME is information — but never becomes a link', () => {
    setup({ events: withFiles })
    const dead = screen.getByText('Falle.pdf').closest('.jr-file')
    expect(dead?.getAttribute('href')).toBeNull()
    expect(dead?.getAttribute('download')).toBeNull()
  })
})

// ── the list row (owner pick 25 B, 17.11.2026) ──────────────────────────────────────────────
// The head is the title and ✕ – nothing else (▶ stands at the ruler, pick 30, below). Under it the
// row every list has: the
// search, always in view (no lens to open it first), and the «Art» tile; the legend is the ring key
// at the end of the «Art» menu. The matching itself is lib/journalSearch's.
describe('Journal · the list row', () => {
  const field = () => screen.getByRole('textbox', { name: 'Im Verlauf suchen' })
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-ev]')].map((el) => el.dataset.ev)

  it('the head carries the title and ✕ only; the field and «Art» stand under it', () => {
    setup({ onReplay: vi.fn() })
    const head = document.querySelector('.journal-head')!
    expect([...head.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Schliessen'])
    const row = document.querySelector('.journal-search-row')!
    expect(row.contains(field())).toBe(true)
    expect(row.contains(screen.getByRole('button', { name: 'Verlauf filtern' }))).toBe(true)
    // the ⓘ «Legende» is gone, and nothing opens the field: it is open
    expect(screen.queryByRole('button', { name: 'Legende' })).toBeNull()
    expect(document.activeElement).not.toBe(field())
  })

  it('typing narrows the list live and counts the hits; the strip steps aside while it does', () => {
    setup()
    expect(document.querySelector('.jr-strip')).not.toBeNull()
    fireEvent.change(field(), { target: { value: 'feuer' } })
    expect(rows()).toEqual(['r3'])
    expect(screen.getByText('1 von 3')).toBeTruthy()
    expect(document.querySelector('.jr-strip')).toBeNull()
    // the head still says what the drawer is, and counts the whole list
    expect(document.querySelector('.journal-title')?.textContent).toBe('Verlauf · 3')
  })

  it('Escape in a typed field empties it; Escape in an empty one closes the drawer', () => {
    const { onClose } = setup()
    fireEvent.change(field(), { target: { value: 'feuer' } })
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect((field() as HTMLInputElement).value).toBe('')
    expect(rows()).toEqual(['r3', 'r2', 'r1'])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a query that keeps nothing says so, and what it looked in', () => {
    setup()
    fireEvent.change(field(), { target: { value: 'Pumpe' } })
    expect(rows()).toEqual([])
    // the one `.no-hits` line every list uses (duck sweep LISTS.4), never a big EmptyState
    const line = document.querySelector('.history-list .no-hits')!
    expect(line.textContent).toContain('Keine Treffer für «Pumpe».')
    expect(line.textContent).toMatch(/Tippfehler ist erlaubt/)
    expect(document.querySelector('.history-list .empty-state')).toBeNull()
  })

  it('an empty Verlauf has no row to search', () => {
    setup({ events: [] })
    expect(document.querySelector('.journal-search-row')).toBeNull()
  })

  it('the «Art» menu ends on the ring key – four lines that say, none that tick', async () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Verlauf filtern' }))
    expect(await screen.findByText('Pendenzen – was der Ring sagt')).toBeTruthy()
    const notes = [...document.querySelectorAll('.jr-filter-menu .ui-menu-note')]
    expect(notes.map((n) => n.textContent)).toEqual(['Pendenz offen', 'Pendenz dringend', 'Erinnerung überfällig', 'Pendenz erledigt'])
    // each wears its ring, and none is a menu row
    expect(notes.every((n) => n.querySelector('.jr-ic-ring') && !n.closest('[role^="menuitem"]'))).toBe(true)
  })
})

describe('Journal · Escape closes one thing, innermost first', () => {
  // 3am test r4, 26.09.2026: on the tablet Esc did nothing — the drawer vetoed Escape wholesale
  // (dismissEscape={false}) and never closed on it itself
  it('Esc closes the drawer', () => {
    const { onClose } = setup()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('with a query typed, the first Esc empties the search and the second closes the drawer', () => {
    const { onClose } = setup()
    const field = screen.getByRole('textbox', { name: 'Im Verlauf suchen' })
    fireEvent.change(field, { target: { value: 'feuer' } })
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect((field as HTMLInputElement).value).toBe('')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('Journal · the head count (duck sweep LISTS.12)', () => {
  const sys = (id: string, at: number, text: string): TimelineEvent => ({ id, t: '', at: new Date(at).toISOString(), text, icon: 'warn', kind: 'symbol' })
  // the app said the same line three times in a minute: the list folds it into one row «3×»
  const folded = [sys('s3', 1_020_000, 'Kontaktuhr überfällig'), sys('s2', 1_010_000, 'Kontaktuhr überfällig'), sys('s1', 1_000_000, 'Kontaktuhr überfällig'), ...events]

  it('counts the rows the list shows, not the repeats it folds away', () => {
    setup({ events: folded })
    expect(document.querySelector('.journal-count')!.textContent).toBe('· 4')
  })
})

// ENT.2 (17.11.2026): «Trupp 1» in a row is the door to that Trupp's card
describe('Journal · a Trupp named in a row', () => {
  const vocab = [{ name: 'Trupp 1', kind: 'trupp' as const, truppId: 'T1' }]

  it('opens that Trupp\'s card, and the row under it does not also act', () => {
    const onShowTrupp = vi.fn()
    const props = setup({ vocab, onShowTrupp })
    fireEvent.click(screen.getByRole('button', { name: 'Trupp 1' }))
    expect(onShowTrupp).toHaveBeenCalledWith('T1')
    expect(props.onSelect).not.toHaveBeenCalled()
  })

  it('stays a plain word where there is no board to go to', () => {
    setup({ vocab })
    expect(screen.queryByRole('button', { name: 'Trupp 1' })).toBeNull()
    expect(document.querySelector('[data-trupp="T1"]')?.textContent).toBe('Trupp 1')
  })
})

// owner picks M8 · C and 30 (17.11.2026): ▶ left the head – a stray tap beside ✕ put the running
// Einsatz into the past – and stands at the left end of the time ruler on every device: worded on
// a tablet, the bare glyph on a phone.
describe('Journal · «Wiedergabe starten»', () => {
  const asPhone = (on: boolean) => stubMatchMedia(() => on)
  afterEach(() => { vi.unstubAllGlobals() })
  const replayBtn = () => screen.getByRole('button', { name: 'Wiedergabe starten' })

  it('phone: at the ruler, not in the head beside ✕', () => {
    asPhone(true)
    const p = setup({ onReplay: vi.fn() })
    expect(replayBtn().closest('.jr-strip-row')).toBeTruthy()
    expect(replayBtn().closest('.journal-head')).toBeNull()
    // the phone head is the title and ✕ alone (decision 27); the search row stands under it
    const head = document.querySelector('.journal-head')!
    expect([...head.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Schliessen'])
    expect(document.querySelector('.journal-search-row')).toBeTruthy()
    fireEvent.click(replayBtn())
    expect(p.onReplay).toHaveBeenCalledTimes(1)
  })

  it('phone: the bare glyph – its word is the name alone', () => {
    asPhone(true)
    setup({ onReplay: vi.fn() })
    expect(replayBtn().textContent).toBe('')
  })

  it('tablet: at the ruler too, with its word «Wiedergabe»', () => {
    asPhone(false)
    const p = setup({ onReplay: vi.fn() })
    expect(replayBtn().closest('.jr-strip-row')).toBeTruthy()
    expect(replayBtn().closest('.journal-head')).toBeNull()
    expect(replayBtn().textContent).toBe('Wiedergabe')
    fireEvent.click(replayBtn())
    expect(p.onReplay).toHaveBeenCalledTimes(1)
  })
})

// F12 (17.11.2026): the empty Verlauf says what it is for to every role; the writer also learns
// which button fills it
describe('Journal · empty', () => {
  it('tells a viewer what the Verlauf is, and a writer how to start it', () => {
    setup({ events: [] })
    const sub = () => document.querySelector('.empty-state')!.textContent ?? ''
    expect(sub()).toContain('Ablauf des Einsatzes')
    expect(sub()).not.toContain('«Eintrag»')
    cleanup()
    setup({ events: [], onEditText: vi.fn() })
    expect(sub()).toContain('Ablauf des Einsatzes')
    expect(sub()).toContain('«Eintrag»')
  })
})

// «auf Tablet 2» heads its run, like the printed Einsatzjournal (morning round 26.11.2026): a row
// says its device only where the row SHOWN above it has another one, or none – after a search too
describe('Journal · the device footnote', () => {
  const on = (id: string, at: number, text: string, device?: string): TimelineEvent => ({ ...row(id, at, text), device })
  const feed = [
    on('d6', 1_060_000, 'Lüfter läuft', 'Tablet 2'),
    on('d5', 1_050_000, 'Trupp 2 Rückzug', 'Tablet 1'),
    on('d4', 1_040_000, 'Lüfter gestellt', 'Tablet 2'),
    on('d3', 1_030_000, 'Wasser ab TLF', 'Tablet 2'),
    on('d2', 1_020_000, 'Wind aus West'),
    on('d1', 1_010_000, 'Trupp 2 Eintritt', 'Tablet 1'),
  ]
  const named = () => [...document.querySelectorAll('.jr-foot-device')].map((el) => el.closest('[data-ev]')?.getAttribute('data-ev'))

  it('names the device on the first row of each run only', () => {
    setup({ events: feed })
    expect(named()).toEqual(['d6', 'd5', 'd4', 'd1'])
  })

  it('compares with the row the search left above, not with one it hid', () => {
    setup({ events: feed })
    fireEvent.change(screen.getByRole('textbox', { name: 'Im Verlauf suchen' }), { target: { value: 'lüfter' } })
    // «Trupp 2 Rückzug» (Tablet 1) fell out: the two Tablet-2 rows are one run now
    expect(named()).toEqual(['d6'])
  })
})

it('a row that waits for the network carries one mark, its picture\'s upload included', () => {
  setup({ unsentIds: new Set(['r3']), mediaStatusOf: (id) => id === 'r1' ? undefined : 'pending' })
  const marks = (id: string) => [...document.querySelectorAll(`[data-ev="${id}"] .jr-media-state`)].map((m) => m.textContent)
  expect(marks('r3')).toEqual([appConfig.copy.journal.delivery.onlyHere])
  expect(marks('r2')).toEqual([appConfig.copy.journal.mediaPending])
})
