// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { stubMatchMedia } from '../test/dom.test-utils'
import { act, render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { JournalComposer, type JournalDraft } from './JournalComposer'
import { clearAllDrafts } from '../lib/draftKeep'
import { appConfig } from '../config/appConfig'
import { resetPopoverGuard } from '../lib/overlays/popoverGuard'
import { confirmDialog } from '../lib/ui'

afterEach(() => { cleanup(); clearAllDrafts(); vi.unstubAllGlobals(); vi.mocked(confirmDialog).mockClear() })

// «Verwerfen?» is answered by the test; unless one says otherwise, with yes
vi.mock('../lib/ui', async (orig) => ({ ...(await orig<typeof import('../lib/ui')>()), confirmDialog: vi.fn(async () => true) }))

vi.mock('../lib/audioImport', async (orig) => ({
  ...(await orig<typeof import('../lib/audioImport')>()),
  // jsdom cannot decode audio — the probe would never settle
  probeAudioDuration: async () => 12,
}))

// a picked picture's position read (lib/photoGeo · photoGeoSettled) — null: nothing pending, as
// almost always; a test sets a promise to hold «Erfassen» in its busy state
let geoWait: Promise<void> | null = null
vi.mock('../lib/photoGeo', async (orig) => ({
  ...(await orig<typeof import('../lib/photoGeo')>()),
  photoGeoSettled: () => geoWait,
}))

/** the time picker draws wheels on a coarse pointer (a phone) and a typed field on a fine one */
function pointer(kind: 'coarse' | 'fine') {
  Element.prototype.scrollTo = Element.prototype.scrollTo ?? (() => {})
  stubMatchMedia((q) => q.includes(kind))
}

const OPEN = [
  { id: 'p1', text: 'Absperrmaterial Kreuzung, Werkhof Oberwil', urgent: true, createdAt: '2026-06-24T03:00:00.000Z' },
  { id: 'p2', text: 'Patient an Sanität übergeben', createdAt: '2026-06-24T03:10:00.000Z' },
]

function setup(over: Partial<React.ComponentProps<typeof JournalComposer>> = {}) {
  const onSubmit = vi.fn<(d: JournalDraft) => void>()
  const onLinkPendenz = vi.fn()
  render(<JournalComposer
    onSubmit={onSubmit} onClose={vi.fn()} openPendenzen={OPEN} onLinkPendenz={onLinkPendenz} {...over} />)
  return { onSubmit, onLinkPendenz }
}

const type = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } })
const ring = () => document.querySelector('.jc-open') as HTMLButtonElement
const send = () => fireEvent.click(screen.getByRole('button', { name: /Erfassen|Eintragen/ }))
const menuRow = async (name: RegExp) => {
  fireEvent.click(ring())
  return await screen.findByRole('menuitem', { name })
}

describe('JournalComposer · the ○ switch', () => {
  // owner pick UX journeys B2·40 (grilling 25.11.2026): clock and ring are ONE worded button, its
  // menu in this order – the reminders first, then the state, then «Meldung zu»
  it('is one worded «Pendenz» button whose menu reads in the owner\'s order', async () => {
    setup()
    expect(ring().textContent).toContain('Pendenz')
    fireEvent.click(ring())
    await screen.findAllByRole('menuitem')
    expect(screen.getAllByRole('menuitem').map((r) => r.textContent)).toEqual([
      '10 min', '30 min', '60 min', 'Uhrzeit …', 'Ohne Erinnern', 'Dringend', 'Keine Pendenz',
      OPEN[0].text, OPEN[1].text,
    ])
    expect(screen.getByText('Meldung zu')).toBeTruthy()
  })

  it('marks the entry as an open Pendenz', async () => {
    const { onSubmit } = setup()
    type('Werkhof stellt Absperrmaterial')
    fireEvent.click(await menuRow(/^Ohne Erinnern$/))
    await waitFor(() => expect(ring().dataset.state).toBe('1'))
    send()
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ pendenz: { urgent: false } })
  })

  it('…or as a dringende one', async () => {
    const { onSubmit } = setup()
    type('Absperrung sofort')
    fireEvent.click(await menuRow(/^Dringend$/))
    await waitFor(() => expect(ring().dataset.state).toBe('2'))
    send()
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ pendenz: { urgent: true } })
  })

  // ⚠️ An ordinary entry must stay ordinary. The switch is opt-in, and a draft that carried
  // `pendenz` without anyone choosing it would put a line nobody raised onto the Rapport.
  it('leaves an untouched entry with no lifecycle at all', () => {
    const { onSubmit } = setup()
    type('Lüfter im EG gestellt')
    send()
    const d = onSubmit.mock.calls[0][0]
    expect(d.pendenz).toBeUndefined()
    expect(d.noteFor).toBeUndefined()
  })

  it('hangs the entry on an open item instead', async () => {
    const { onLinkPendenz } = setup()
    type('Fahrzeug unterwegs')
    fireEvent.click(await menuRow(/Absperrmaterial Kreuzung/))
    expect(onLinkPendenz).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }))
  })

  // 05.10.2026: two open items the sentence names EQUALLY well went to the tie-break on their
  // creation time — which the workspace never handed over. The composer threw on render
  // («reading 'localeCompare'») mid-sentence, on a busy Einsatz with several Pendenzen.
  it('offers two equally named items without crashing', async () => {
    // the shape the workspace hands over (IncidentWorkspace · openPendenzen)
    setup({ openPendenzen: [
      { id: 'w1', text: 'Werkhof Lüfter holen', createdAt: '2026-06-24T03:10:00.000Z' },
      { id: 'w2', text: 'Werkhof Leiter holen', createdAt: '2026-06-24T03:00:00.000Z' },
    ] })
    type('Werkhof meldet')
    await menuRow(/Werkhof Leiter holen/)
    expect(screen.getByRole('menuitem', { name: /Werkhof Lüfter holen/ })).toBeTruthy()
  })
})

// The Verlauf is a Funkprotokoll — «wer sagt was zu wem» is the shape of nearly every line in it,
// and today everyone writes that relation differently («meldet», «an», «:», nothing).
describe('JournalComposer · the arrow', () => {
  const VOCAB = [
    { name: 'EL', kind: 'person' as const, word: true },
    { name: 'Sanität', kind: 'partner' as const },
  ]
  const field = () => screen.getByRole('textbox') as HTMLTextAreaElement
  const arrow = () => screen.queryByRole('button', { name: /Pfeil einsetzen – wer an wen/ })
  const back = () => screen.queryByRole('button', { name: /Pfeil einsetzen – wer von wem/ })

  it('is offered once the sentence has named somebody, and writes the character', () => {
    setup({ vocab: VOCAB })
    type('EL')
    fireEvent.click(arrow()!)
    expect(field().value).toBe('EL → ')
  })

  // ⚠️ A Funkprotokoll has both directions, and rewriting «Sanität meldet an EL» as an outgoing
  // order means reversing the sentence that was just heard.
  it('offers the incoming direction too', () => {
    setup({ vocab: VOCAB })
    type('EL')
    fireEvent.click(back()!)
    expect(field().value).toBe('EL ← ')
  })

  it('is not offered before a name, nor twice in a row', () => {
    setup({ vocab: VOCAB })
    type('Rückmeldung')
    expect(arrow()).toBeNull()
    type('EL → ')
    expect(arrow()).toBeNull()
    type('EL ← ')
    expect(arrow()).toBeNull()
  })

  // ⚠️ The space after the name still counts — nobody writes a name and then stops mid-air.
  it('keeps the Tab arrow shortcut to one step, then allows focus navigation', async () => {
    setup({ vocab: VOCAB })
    type('EL ')
    expect(fireEvent.keyDown(field(), { key: 'Tab' })).toBe(false)
    expect(field().value).toBe('EL → ')
    // the field is FOCUSED from the moment it attaches (20.09.2026), as it always was in the app
    // a frame later: the accepted text's caret is placed on the next frame (accept · rAF), and no
    // hand presses Tab twice inside one – so the second press is made where a real one would be
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))) })
    field().setSelectionRange(5, 5); fireEvent.select(field())
    expect(fireEvent.keyDown(field(), { key: 'Tab' })).toBe(true)
    expect(field().value).toBe('EL → ')
  })

  it('stays through the space after the name', () => {
    setup({ vocab: VOCAB })
    type('EL ')
    expect(arrow()).toBeTruthy()
  })

  // …and goes again once the sentence has moved on: the arrow means «and now the other side», so
  // a chip that never leaves is one more thing competing with the Textbausteine for the row.
  it('goes away once other words follow the name', () => {
    setup({ vocab: VOCAB })
    type('EL → San')
    expect(arrow()).toBeNull()
    type('EL → Sanität: Patient stabil')
    expect(arrow()).toBeNull()
    // …and comes back for the term that ends the sentence
    type('EL → Sanität')
    expect(arrow()).toBeTruthy()
  })
})

// ⚠️ NOT a return of the static chip strip that was dropped on 02.07.: these exist only while the
// field is empty, and the row they sit in was standing empty anyway.
describe('JournalComposer · what an empty field offers', () => {
  const VOCAB = [{ name: 'EL', kind: 'person' as const, word: true }]
  const TL = [{ id: 'e1', t: '22:00', at: '2026-08-17T20:00:00.000Z', icon: 'type', text: 'Polizei aufgeboten', kind: 'journal' as const, surface: 'map' as const }]

  it('leads with the post and adds what this Einsatz keeps writing', () => {
    setup({ vocab: VOCAB, timeline: TL })
    const chips = [...document.querySelectorAll('.jc-phrases button')].map((b) => b.textContent)
    expect(chips[0]).toBe('EL →')
    expect(chips).toContain('Polizei aufgeboten')
  })

  it('keeps EL first even before the incident vocabulary arrives', () => {
    setup({ vocab: [], timeline: TL })
    expect(document.querySelector('.jc-phrases button')?.textContent).toBe('EL →')
  })

  // ⚠️ The row STAYS after its own first tap — «EL →» is exactly the moment the second chip becomes
  // useful, and a row that empties itself offers help once and then takes it away.
  it('writes the opener and keeps the row, so the next chip appends to it', () => {
    setup({ vocab: VOCAB, timeline: TL })
    const field = () => screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.click(screen.getByRole('button', { name: 'EL →' }))
    expect(field().value).toBe('EL → ')
    expect(screen.queryByRole('button', { name: 'EL →' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Polizei aufgeboten' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Polizei aufgeboten' }))
    expect(field().value).toBe('EL → Polizei aufgeboten')
  })

  // …and the first keystroke is what hands the row over to the ordinary suggestions
  it('gives way as soon as somebody types, and comes back on an emptied field', () => {
    setup({ vocab: VOCAB, timeline: TL })
    type('Lüfter')
    expect(document.querySelector('.jc-phrase-starter')).toBeNull()
    type('')
    expect(document.querySelector('.jc-phrase-starter')).toBeTruthy()
  })

  // a Meldung is an ordinary entry with a link — same row, same chips
  it('offers them while writing a Meldung too', () => {
    setup({ vocab: VOCAB, timeline: TL, noteOn: { id: 'p1', text: 'Absperrmaterial' } })
    expect(document.querySelector('.jc-phrase-starter')).toBeTruthy()
  })
})

// «Info» is picked from the start (29.09.2026): the Art is one of three, never «none of them» —
// and an entry left on it files exactly what an untouched composer filed before, no entryType.
describe('JournalComposer · the Art', () => {
  const chip = (name: string) => screen.getByRole('button', { name })

  it('starts on «Info», and an untouched entry files without an entryType', () => {
    const { onSubmit } = setup()
    expect(chip('Info').getAttribute('aria-pressed')).toBe('true')
    expect(chip('Auftrag').getAttribute('aria-pressed')).toBe('false')
    type('Lüfter im EG gestellt')
    send()
    const d = onSubmit.mock.calls[0][0]
    expect(d.entryType).toBeUndefined()
    expect(d.text).toBe('Lüfter im EG gestellt')
  })

  it('is one of three: a lit chip stays lit, «Info» is the way back', () => {
    const { onSubmit } = setup()
    fireEvent.click(chip('Auftrag'))
    fireEvent.click(chip('Auftrag'))
    expect(chip('Auftrag').getAttribute('aria-pressed')).toBe('true')
    expect(chip('Info').getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(chip('Info'))
    expect(chip('Info').getAttribute('aria-pressed')).toBe('true')
    type('Strom abgestellt')
    send()
    expect(onSubmit.mock.calls[0][0].entryType).toBeUndefined()
  })
})

// FLOW.7 (13.11.2026, owner pick): an Auftrag is something to follow up, so the kind opens the
// ring the way a reminder time does – and only takes back a ring it opened itself
describe('JournalComposer · «Auftrag» opens the ring', () => {
  const chip = (name: string) => screen.getByRole('button', { name })
  const dueRow = menuRow

  it('files an Auftrag as an open Pendenz without touching the ring', () => {
    const { onSubmit } = setup()
    fireEvent.click(chip('Auftrag'))
    expect(ring().dataset.state).toBe('1')
    type('Wasserbezug ab Hydrant 12 sicherstellen')
    send()
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ entryType: 'auftrag', pendenz: { urgent: false } })
  })

  it('closes the ring again when the kind moves away – and the ring menu takes it off', async () => {
    const { onSubmit } = setup()
    fireEvent.click(chip('Auftrag'))
    fireEvent.click(chip('Sofortmassnahme'))
    expect(ring().dataset.state).toBe('0')
    fireEvent.click(chip('Auftrag'))
    fireEvent.click(await menuRow(/Keine Pendenz/))
    expect(ring().dataset.state).toBe('0')
    type('Auftrag ohne Nachfassen')
    send()
    expect(onSubmit.mock.calls[0][0].pendenz).toBeUndefined()
  })

  it('never closes a ring the operator opened, or one a reminder needs', async () => {
    setup()
    fireEvent.click(await menuRow(/^Dringend$/))
    fireEvent.click(chip('Auftrag'))
    fireEvent.click(chip('Info'))
    expect(ring().dataset.state).toBe('2')
    cleanup(); clearAllDrafts()

    setup()
    fireEvent.click(chip('Auftrag'))
    fireEvent.click(await dueRow(/^10 min$/))
    fireEvent.click(chip('Info'))
    expect(ring().dataset.state).toBe('1')
  })

  it('leaves the link of a Meldung alone', () => {
    const { onSubmit } = setup({ noteOn: { id: 'p1', text: OPEN[0].text } })
    fireEvent.click(chip('Auftrag'))
    type('Werkhof liefert in 20 min')
    send()
    const d = onSubmit.mock.calls[0][0]
    expect(d.noteFor).toEqual({ id: 'p1' })
    expect(d.pendenz).toBeUndefined()
  })
})

// ⚠️ There is no «Eintrag · Erinnerung» mode any more: a due time is a property of ANY entry, so
// «Auftrag erteilt» and «um 22:10 nachfassen» are one row rather than two rows about one thing.
describe('JournalComposer · the clock', () => {
  const dueRow = menuRow

  it('gives an ordinary entry a due time — with its Art and its media intact', async () => {
    const { onSubmit } = setup()
    type('Lüfter im Treppenhaus prüfen')
    fireEvent.click(screen.getByRole('button', { name: 'Auftrag' }))
    fireEvent.click(await dueRow(/^10 min$/))
    // the Pendenz button names the due time as a time of day (B2·43)
    expect(screen.getByRole('button', { name: /^Pendenz – Erinnert um \d{2}:\d{2} Uhr$/ })).toBeTruthy()
    send()
    const d = onSubmit.mock.calls[0][0]
    expect(d.entryType).toBe('auftrag')
    expect(Date.parse(d.dueAt!)).toBeGreaterThan(Date.now())
  })

  // ⚠️ A Fälligkeit on a line nobody can tick off would fire a banner with no way to answer it,
  // so the clock opens the ring — and closing the ring takes the clock with it.
  it('opens the ring with it, and drops the time when the ring is closed again', async () => {
    const { onSubmit } = setup()
    type('Lüfter prüfen')
    fireEvent.click(await dueRow(/^30 min$/))
    await waitFor(() => expect(ring().dataset.state).toBe('1'))

    fireEvent.click(ring())
    fireEvent.click(await screen.findByRole('menuitem', { name: /Keine Pendenz/ }))
    send()
    const d = onSubmit.mock.calls[0][0]
    expect(d.dueAt).toBeUndefined()
    expect(d.pendenz).toBeUndefined()
  })

  it('leaves an untouched entry without one', () => {
    const { onSubmit } = setup()
    type('Lüfter im EG gestellt')
    send()
    expect(onSubmit.mock.calls[0][0].dueAt).toBeUndefined()
  })

  // «Uhrzeit …» opens THE time picker, the one every other clock in the app uses — not a dialog
  // with a ± stepper of its own (owner, 08.10.2026: «to avoid having another one»).
  it('«Uhrzeit …» opens the shared time picker, titled, with a day and without «Jetzt»', async () => {
    pointer('fine')
    setup()
    type('Lüfter prüfen')
    fireEvent.click(await dueRow(/Uhrzeit/))
    const pop = await screen.findByRole('dialog', { name: 'Erinnern um' })
    expect(pop.className).toContain('wheelpop')
    expect(pop.querySelector('.jc-time')).toBeNull() // the stepper is gone
    // today and the six days after it — never a day that already ended
    const days = within(pop).getByRole('combobox', { name: 'Tag' }) as HTMLSelectElement
    expect(days.options.length).toBe(7)
    // «Jetzt» is never a Wiedervorlage: it would fire the moment it is saved
    expect(within(pop).queryByRole('button', { name: 'Jetzt' })).toBeNull()
    // Esc closes it alone and gives the focus back to the «Pendenz» button, not to the page
    fireEvent.keyDown(within(pop).getByRole('textbox'), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Erinnern um' })).toBeNull()
    expect(document.activeElement?.className).toContain('jc-open')
  })

  // ⚠️ The day is picked, not inferred. «HH:MM, and if that is already past, tomorrow» was right
  // most of the time and silent the rest — on the one surface where a Wiedervorlage set for the
  // wrong day is a check nobody makes.
  it('carries a day, refuses a moment that has passed, and saves the one that was picked', async () => {
    // ⚠️ The clock is PINNED. The picker opens at now+5 min, so a run at 23:58 opens it on
    // tomorrow and «13:00» lands in the future — the test would pass all day and fail on the
    // night shift, which is when this app is used.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date(2026, 7, 17, 14, 0, 0))
    pointer('fine')
    const { onSubmit } = setup()
    type('Lüfter prüfen')
    fireEvent.click(await dueRow(/Uhrzeit/))
    const pop = await screen.findByRole('dialog', { name: 'Erinnern um' })
    const ok = () => within(pop).getByRole('button', { name: 'OK' }) as HTMLButtonElement
    const field = within(pop).getByRole('textbox') as HTMLInputElement
    expect(field.value).toBe('14:05')
    expect(pop.textContent).toContain('Heute')
    expect(ok().getAttribute('aria-disabled')).toBe('false')

    // an hour back is today, an hour ago — the picker says so and refuses to save it: «OK» is
    // aria-disabled (UX sweep F2 — a tap on it rings the note instead of closing)…
    fireEvent.change(field, { target: { value: '13:00' } })
    expect(pop.textContent).toContain('Zeitpunkt liegt in der Vergangenheit')
    expect(ok().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(ok())
    expect(screen.queryByRole('dialog', { name: 'Erinnern um' })).toBeTruthy()
    // …Enter included, which reaches the commit without the button
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.queryByRole('dialog', { name: 'Erinnern um' })).toBeTruthy()

    // …and the next day makes the same clock time a real Wiedervorlage again
    fireEvent.change(within(pop).getByRole('combobox', { name: 'Tag' }), { target: { value: '1' } })
    expect(pop.textContent).toContain('Morgen')
    expect(ok().getAttribute('aria-disabled')).toBe('false')
    fireEvent.click(ok())
    send()
    expect(onSubmit.mock.calls[0][0].dueAt).toBe(new Date(2026, 7, 18, 13, 0).toISOString())
    vi.useRealTimers()
  })

  // the phone: wheels, and the day is a wheel too
  it('takes the day off the day wheel on a phone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date(2026, 7, 17, 14, 0, 0))
    pointer('coarse')
    const { onSubmit } = setup()
    type('Lüfter prüfen')
    fireEvent.click(await dueRow(/Uhrzeit/))
    const pop = await screen.findByRole('dialog', { name: 'Erinnern um' })
    const dayWheel = within(pop).getByRole('listbox', { name: 'Tag' })
    fireEvent.click(within(dayWheel).getAllByRole('option')[1]) // tomorrow
    fireEvent.click(within(pop).getByRole('button', { name: 'OK' }))
    send()
    expect(onSubmit.mock.calls[0][0].dueAt).toBe(new Date(2026, 7, 18, 14, 5).toISOString())
    vi.useRealTimers()
  })
})

// An imported memo's «Aufnahme begann» is the same field as every other clock (TimeField) — and
// committing it is the confirmation the hard start gate waits for.
describe('JournalComposer · an imported memo\'s start time', () => {
  it('is set with the shared time field and unlocks «Erfassen»', async () => {
    pointer('fine')
    URL.createObjectURL = URL.createObjectURL ?? (() => 'blob:memo')
    URL.revokeObjectURL = URL.revokeObjectURL ?? (() => {})
    const { onSubmit } = setup({ incidentStartAt: new Date(Date.now() - 3600_000).toISOString(), uploadAudio: vi.fn(async () => ({ url: '/media/memo.m4a' })) })
    const input = document.querySelectorAll('input[type=file]')[1] as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'Memo.m4a', { type: 'audio/mp4' })] } })
    const start = await screen.findByRole('button', { name: 'Aufnahme begann' })
    expect(document.querySelector('.jc-time')).toBeNull()
    const save = () => screen.getByRole('button', { name: /Erfassen|Eintragen/ }) as HTMLButtonElement
    // the gate: not until the start is confirmed – and a tap on it then points at the start row
    // instead of being swallowed (aria-disabled, duck sweep ELEM.4)
    expect(save().getAttribute('aria-disabled')).toBe('true')
    expect(save().disabled).toBe(false)
    fireEvent.click(save())
    expect(document.querySelector('.jc-import-start')!.classList.contains('field-flash')).toBe(true)

    fireEvent.click(start)
    // the popover (the composer itself is a dialog too, so it is found by its frame)
    const pop = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('.wheelpop')
      if (!el) throw new Error('no time picker')
      return el
    })
    // a recording always started SOME time — no «Leeren»
    expect(within(pop).queryByRole('button', { name: 'Leeren' })).toBeNull()
    const t = new Date(Date.now() - 10 * 60_000)
    const hhmm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
    fireEvent.change(within(pop).getByRole('textbox'), { target: { value: hhmm } })
    fireEvent.click(within(pop).getByRole('button', { name: 'OK' }))
    expect(start.textContent).toBe(hhmm)
    await waitFor(() => expect(save().getAttribute('aria-disabled')).toBe('false'))
    expect(onSubmit).not.toHaveBeenCalled()
  })
})

describe('JournalComposer · writing a Meldung', () => {
  const noteOn = { id: 'p1', text: 'Absperrmaterial Kreuzung, Werkhof Oberwil' }

  it('names what it is and what it is about, and submits as a note', () => {
    const { onSubmit } = setup({ noteOn })
    expect(screen.getByText('Meldung')).toBeTruthy()
    expect(screen.getByText(noteOn.text)).toBeTruthy()
    type('Werkhof meldet: Fahrzeug unterwegs')
    send()
    const d = onSubmit.mock.calls[0][0]
    expect(d.noteFor).toEqual({ id: 'p1' })
    expect(d.pendenz).toBeUndefined()
  })

  // ⚠️ The «Pendenz» button stays, and is the ONE place «what is this line?» is asked — with the
  // SAME rows it offers anywhere else. Realising halfway through a sentence that it is its own thing
  // after all is normal, and it used to take two steps.
  it('keeps the «Pendenz» button, and asks the same question it asks everywhere', async () => {
    const onClearNote = vi.fn()
    const { onLinkPendenz } = setup({ noteOn, onClearNote })
    fireEvent.click(ring())
    expect(await screen.findByRole('menuitem', { name: /Keine Pendenz/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /^Ohne Erinnern$/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /^Dringend$/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: /Patient an Sanität/ }))
    expect(onLinkPendenz).toHaveBeenCalledWith(expect.objectContaining({ id: 'p2' }))
  })

  // ⚠️ …and «Ohne Erinnern» UNLINKS on the way. `submit` reads `noteFor` before `pendenz`, so a
  // draft still carrying the link would file the line as a Meldung and drop the choice silently.
  it('turning a Meldung into its own item lets the link go first', async () => {
    const onClearNote = vi.fn()
    setup({ noteOn, onClearNote })
    fireEvent.click(ring())
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Ohne Erinnern$/ }))
    expect(onClearNote).toHaveBeenCalled()
  })

  it('…and lets go of the link entirely', async () => {
    const onClearNote = vi.fn()
    setup({ noteOn, onClearNote })
    fireEvent.click(ring())
    fireEvent.click(await screen.findByRole('menuitem', { name: /Keine Pendenz/ }))
    expect(onClearNote).toHaveBeenCalled()
  })
})

describe('JournalComposer · the half-written draft', () => {
  const closeX = () => screen.getByRole('button', { name: /schliessen|close/i })

  // ⚠️ This overlay closes on a backdrop press, and on a tablet the sheet is mostly backdrop.
  // ⚠️ …and the WHOLE draft survives, not only the sentence. Keeping `text` alone meant the ring,
  // the Art and the attachments were dropped with nothing said, and the sheet came back looking
  // like an ordinary entry.
  it('hands back the sentence, the Art and the ring after any close', async () => {
    setup()
    type('Halb geschriebener Satz')
    fireEvent.click(screen.getByRole('button', { name: 'Auftrag' }))
    fireEvent.click(await menuRow(/^Dringend$/))
    await waitFor(() => expect(ring().dataset.state).toBe('2'))
    cleanup()

    const { onSubmit } = setup()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Halb geschriebener Satz')
    expect(ring().dataset.state).toBe('2')
    send()
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ entryType: 'auftrag', pendenz: { urgent: true } })
  })

  // ⚠️ The ✕ CLOSES. It used to discard the draft — the one ✕ in the app that destroyed what had
  // been typed, with no confirm and no undo, wearing the same glyph as every other close.
  it('the ✕ closes without throwing the draft away', () => {
    setup()
    type('Halb geschriebener Satz')
    fireEvent.click(closeX())
    cleanup()
    setup()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Halb geschriebener Satz')
  })

  // Escape closes it like every other sheet (staging review 06.11.2026, S6) – the draft is kept
  it('Escape closes, and the draft is handed back', () => {
    resetPopoverGuard() // the menu the test before closed still holds the guard's 350 ms tail
    const onClose = vi.fn()
    setup({ onClose })
    type('Halb geschriebener Satz')
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    cleanup()
    setup()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Halb geschriebener Satz')
  })

  // …and filing the row is what empties it, so the next entry starts on a blank sheet
  it('a sent entry leaves nothing behind', () => {
    setup()
    type('Lüfter im EG gestellt')
    send()
    cleanup()
    setup()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('')
    expect(ring().dataset.state).toBe('0')
  })
})

// ── the one row: Art · ⏱ | □ · ONE «Anhang» (owner pick B «One row», 19.11.2026) ───────────
describe('JournalComposer · the one row under the field', () => {
  const C = appConfig.copy.journal

  it('holds mic and upload behind ONE «Anhang» button, with the camera beside it', async () => {
    setup()
    for (const name of [C.record, C.attachUpload]) expect(screen.queryByRole('button', { name })).toBeNull()
    const picker = vi.spyOn(document.querySelector<HTMLInputElement>('input[capture]')!, 'click')
    fireEvent.click(screen.getByRole('button', { name: C.photo }))
    expect(picker).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: C.attachMenu }))
    for (const name of [C.record, C.attachUpload, C.photo]) expect(await screen.findByRole('menuitem', { name })).toBeTruthy()
    // the Art keeps its WORD as the name, whatever the button shows (the letter on a phone)
    expect(screen.getByRole('button', { name: 'Sofortmassnahme' })).toBeTruthy()
  })

  /** a microphone that records at once and stops on `stop()` (`silent`: no sound came in); returns
   *  the track's stop spy */
  const fakeMic = (silent = false) => {
    const stopTrack = vi.fn()
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })) } })
    class FakeRecorder {
      mimeType = 'audio/webm'
      ondataavailable: ((e: { data: Blob }) => void) | null = null
      onstop: (() => void) | null = null
      start() {}
      stop() { this.ondataavailable?.({ data: new Blob(silent ? [] : ['x']) }); this.onstop?.() }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder)
    return stopTrack
  }

  // ⚠️ The one way to stop a recording must never sit behind a menu: while it runs, the lit stop
  // control stands where the clip was, and the clip comes back once it is stopped.
  it('puts the stop control in the clip\'s place while recording', async () => {
    const stopTrack = fakeMic()
    const createObjectURL = URL.createObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:clip')
    try {
      setup()
      fireEvent.click(screen.getByRole('button', { name: C.attachMenu }))
      fireEvent.click(await screen.findByRole('menuitem', { name: C.record }))
      const stop = await screen.findByRole('button', { name: C.recordStop })
      expect(screen.queryByRole('button', { name: C.attachMenu })).toBeNull()
      fireEvent.click(stop)
      await waitFor(() => expect(screen.getByRole('button', { name: C.attachMenu })).toBeTruthy())
      expect(screen.queryByRole('button', { name: C.recordStop })).toBeNull()
      expect(stopTrack).toHaveBeenCalled()
      expect(screen.getByRole('button', { name: C.discardAudio })).toBeTruthy()
    } finally {
      URL.createObjectURL = createObjectURL
    }
  })

  // State audit 22.12.2026, D5: a recording that ran while the sheet was filed or closed was lost
  // without a word, and a permission prompt answered after the close left the microphone on.
  describe('a recording that still runs', () => {
    /** a microphone whose recorder hands its clip over only when the test says so, as a real one
     *  does a moment after `stop()` */
    const slowMic = () => {
      const tracks: { stop: ReturnType<typeof vi.fn> }[] = []
      let grants: (() => void)[] = []
      let ends: (() => void)[] = []
      vi.stubGlobal('navigator', { ...navigator, onLine: true, mediaDevices: { getUserMedia: () => new Promise((resolve) => {
        const track = { stop: vi.fn() }
        tracks.push(track)
        grants.push(() => resolve({ getTracks: () => [track] }))
      }) } })
      vi.stubGlobal('MediaRecorder', class {
        mimeType = 'audio/webm'
        ondataavailable: ((e: { data: Blob }) => void) | null = null
        onstop: (() => void) | null = null
        start() {}
        stop() { ends.push(() => { this.ondataavailable?.({ data: new Blob(['x']) }); this.onstop?.() }) }
      })
      let n = 0
      URL.createObjectURL = vi.fn(() => `blob:clip-${++n}`)
      URL.revokeObjectURL = vi.fn()
      return {
        tracks,
        /** answer the permission prompt */
        grant: () => act(async () => { grants.forEach((g) => g()); grants = [] }),
        /** the stopped recorder's data is there */
        handOver: () => act(async () => { ends.forEach((e) => e()); ends = [] }),
      }
    }
    const { createObjectURL, revokeObjectURL } = URL
    afterEach(() => { URL.createObjectURL = createObjectURL; URL.revokeObjectURL = revokeObjectURL })
    const tapRecord = async () => {
      fireEvent.click(screen.getByRole('button', { name: C.attachMenu }))
      fireEvent.click(await screen.findByRole('menuitem', { name: C.record }))
    }
    const clipShown = () => screen.queryByRole('button', { name: C.discardAudio }) != null

    it('is ended by «Erfassen», and the row takes the clip along – once', async () => {
      const mic = slowMic()
      const { onSubmit } = setup()
      type('Rauch im Treppenhaus')
      await tapRecord(); await mic.grant()
      send()
      expect(onSubmit).not.toHaveBeenCalled() // the recorder has not handed its data over yet
      send() // a second tap meanwhile files nothing twice
      await mic.handOver()
      expect(onSubmit).toHaveBeenCalledTimes(1)
      expect(onSubmit.mock.calls[0][0]).toMatchObject({
        text: 'Rauch im Treppenhaus', audioUrl: 'blob:clip-1', audioMeta: { source: 'recorded' },
      })
      expect(mic.tracks[0].stop).toHaveBeenCalled()
      cleanup(); setup() // filed: the next sheet starts empty
      expect(clipShown()).toBe(false)
    })

    it('a plain entry whose storing never answers is written once, and the sheet still closes', async () => {
      const onClose = vi.fn(), onSubmit = vi.fn(() => new Promise<boolean>(() => {}))
      setup({ onSubmit, onClose })
      type('Rauch im Treppenhaus')
      send(); send()
      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
      fireEvent.click(screen.getByRole('button', { name: appConfig.copy.closeDialog }))
      expect(onClose).toHaveBeenCalled()
    })

    it('is an entry on its own: «Erfassen» without a sentence files the clip', async () => {
      const mic = slowMic()
      const { onSubmit } = setup()
      await tapRecord(); await mic.grant()
      send(); await mic.handOver()
      expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ audioUrl: 'blob:clip-1' })
    })

    it('goes along with a Beilage too', async () => {
      const mic = slowMic()
      const { onSubmit } = setup()
      type('Plan vom Eigentümer')
      fireEvent.change(document.querySelectorAll('input[type=file]')[1], { target: { files: [new File(['%PDF-1.7 x'], 'plan.pdf', { type: 'application/pdf' })] } })
      await tapRecord(); await mic.grant()
      send(); await mic.handOver()
      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
      expect(onSubmit.mock.calls[0][0]).toMatchObject({ audioUrl: 'blob:clip-1', files: [{ name: 'plan.pdf' }] })
    })

    it('stays with the draft when the sheet is closed', async () => {
      const mic = slowMic()
      setup()
      type('Rauch')
      await tapRecord(); await mic.grant()
      cleanup()
      await mic.handOver()
      expect(mic.tracks[0].stop).toHaveBeenCalled()
      setup()
      expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Rauch')
      expect(clipShown()).toBe(true)
    })

    it('lands before the one that replaces it starts, so a failed replacement costs nothing', async () => {
      const mic = slowMic()
      setup(); await tapRecord(); await mic.grant()
      cleanup(); const { onSubmit } = setup()
      type('Rauch im Treppenhaus')
      await tapRecord() // the question: «Neu aufnehmen»
      await act(async () => {})
      expect(mic.tracks).toHaveLength(1)
      send() // …and «Erfassen» waits too: the microphone never starts under a sheet being filed
      await mic.handOver()
      expect(onSubmit).not.toHaveBeenCalled()
      expect(clipShown()).toBe(true)
      expect(mic.tracks).toHaveLength(2)
      send() // …nor when its prompt is still open then: that microphone is given straight back
      await mic.grant()
      expect(onSubmit.mock.calls[0][0]).toMatchObject({ audioUrl: 'blob:clip-1' })
      expect(mic.tracks[1].stop).toHaveBeenCalled()
    })

    it('starts no replacement once a memo was pasted while the earlier take still ends', async () => {
      const mic = slowMic()
      setup(); await tapRecord(); await mic.grant()
      cleanup(); setup({ uploadAudio: async () => ({ url: '/media/memo.m4a' }) })
      await tapRecord()
      await act(async () => {})
      await act(async () => { fireEvent.paste(document.querySelector('.journal-composer')!, { clipboardData: { files: [new File(['x'], 'memo.m4a', { type: 'audio/mp4' })] } }) })
      await mic.handOver()
      expect(mic.tracks).toHaveLength(1)
      expect(screen.getByRole('button', { name: C.audioDiscardImport })).toBeTruthy()
    })

    it('comes to the sheet that is open again before the recorder is done, and stays with its draft', async () => {
      const mic = slowMic()
      setup()
      await tapRecord(); await mic.grant()
      cleanup(); setup()
      expect(clipShown()).toBe(false)
      await mic.handOver()
      expect(clipShown()).toBe(true)
      expect(URL.revokeObjectURL).not.toHaveBeenCalled()
      cleanup(); setup()
      expect(clipShown()).toBe(true)
    })

    it.each([[false], [true]])('goes into the row of the sheet opened again, also when that is filed first (Beilage: %s)', async (beilage) => {
      const mic = slowMic()
      setup()
      type('Rauch')
      await tapRecord(); await mic.grant()
      cleanup()
      const { onSubmit } = setup()
      if (beilage) fireEvent.change(document.querySelectorAll('input[type=file]')[1], { target: { files: [new File(['%PDF-1.7 x'], 'plan.pdf', { type: 'application/pdf' })] } })
      send()
      expect(onSubmit).not.toHaveBeenCalled()
      await mic.handOver()
      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
      expect(onSubmit.mock.calls[0][0]).toMatchObject({ text: 'Rauch', audioUrl: 'blob:clip-1' })
      cleanup(); setup() // filed: the next sheet starts empty
      expect(clipShown()).toBe(false)
    })

    it('gives way to a memo picked on the sheet opened again', async () => {
      const mic = slowMic()
      setup()
      await tapRecord(); await mic.grant()
      cleanup(); setup({ uploadAudio: async () => ({ url: '/media/memo.m4a' }) })
      vi.mocked(confirmDialog).mockClear()
      await act(async () => { fireEvent.paste(document.querySelector('.journal-composer')!, { clipboardData: { files: [new File(['x'], 'memo.m4a', { type: 'audio/mp4' })] } }) })
      expect(confirmDialog).toHaveBeenCalledTimes(1) // it is still arriving, and asked for all the same
      await mic.handOver()
      expect(await screen.findByRole('button', { name: C.audioDiscardImport })).toBeTruthy()
      expect(clipShown()).toBe(false)
    })

    it('a take that lands while that question stands stays on «Abbrechen» and goes on «Verwerfen»', async () => {
      for (const answer of [false, true]) {
        const mic = slowMic()
        setup()
        await tapRecord(); await mic.grant()
        cleanup(); setup({ uploadAudio: async () => ({ url: '/media/memo.m4a' }) })
        let decide = (_: boolean) => {}
        vi.mocked(confirmDialog).mockReturnValueOnce(new Promise<boolean>((r) => { decide = r }))
        fireEvent.paste(document.querySelector('.journal-composer')!, { clipboardData: { files: [new File(['x'], 'memo.m4a', { type: 'audio/mp4' })] } })
        await mic.handOver()
        await waitFor(() => expect(clipShown()).toBe(true))
        await act(async () => { decide(answer) })
        await waitFor(() => expect(clipShown()).toBe(!answer))
        cleanup(); clearAllDrafts()
      }
    })

    it('is in the draft before the sheet shows it, so closing in that moment loses nothing', async () => {
      const mic = slowMic()
      setup()
      await tapRecord(); await mic.grant()
      fireEvent.click(screen.getByRole('button', { name: C.recordStop }))
      // one `act`: React has not rendered the clip yet when the sheet goes
      await act(async () => { void mic.handOver(); for (let i = 0; i < 5; i++) await Promise.resolve(); cleanup() })
      setup()
      expect(clipShown()).toBe(true)
    })

    it('never lands in the draft of the Einsatz switched to', async () => {
      const mic = slowMic()
      setup()
      await tapRecord(); await mic.grant()
      cleanup()
      clearAllDrafts('other') // IncidentWorkspace, on the switch – before the recorder is done
      setup()
      await mic.handOver()
      cleanup(); setup()
      expect(clipShown()).toBe(false)
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip-1')
    })

    it('gives the microphone back when the sheet closed before the prompt was answered', async () => {
      const mic = slowMic()
      setup()
      await tapRecord()
      cleanup()
      await mic.grant()
      expect(mic.tracks[0].stop).toHaveBeenCalledTimes(1)
    })

    it('starts once, however often it is asked while the prompt is open', async () => {
      const mic = slowMic()
      setup()
      await tapRecord(); await tapRecord()
      await mic.grant()
      expect(mic.tracks).toHaveLength(1)
    })

    it('goes when a memo is pasted in its place – one recording per entry', async () => {
      const mic = slowMic()
      setup({ uploadAudio: async () => ({ url: '/media/memo.m4a' }) })
      await tapRecord(); await mic.grant()
      const memo = new File(['x'], 'memo.m4a', { type: 'audio/mp4' })
      // the answer to «Aufnahme verwerfen?» first (yes), then the recorder ends
      await act(async () => { fireEvent.paste(document.querySelector('.journal-composer')!, { clipboardData: { files: [memo] } }) })
      await mic.handOver()
      expect(await screen.findByRole('button', { name: C.audioDiscardImport })).toBeTruthy()
      expect(clipShown()).toBe(false)
      expect(screen.queryByRole('button', { name: C.recordStop })).toBeNull()
    })
  })

  // Polish sweep 22.12.2026: one tap on ✕ threw a spoken report away, and a refused microphone had
  // already taken the attached memo with it.
  describe('what nobody can record or photograph again', () => {
    const { createObjectURL, revokeObjectURL } = URL
    beforeEach(() => { let n = 0; URL.createObjectURL = vi.fn(() => `blob:kept-${++n}`); URL.revokeObjectURL = vi.fn() })
    afterEach(() => { URL.createObjectURL = createObjectURL; URL.revokeObjectURL = revokeObjectURL })
    const tapRecord = async () => {
      fireEvent.click(screen.getByRole('button', { name: C.attachMenu }))
      fireEvent.click(await screen.findByRole('menuitem', { name: C.record }))
    }
    const recorded = async () => {
      fakeMic()
      setup({ uploadAudio: async () => ({ url: '/media/memo.m4a' }) })
      await tapRecord()
      fireEvent.click(await screen.findByRole('button', { name: C.recordStop }))
      return screen.findByRole('button', { name: C.discardAudio })
    }
    const memo = () => new File(['x'], 'memo.m4a', { type: 'audio/mp4' })
    const paste = (file: File) => fireEvent.paste(document.querySelector('.journal-composer')!, { clipboardData: { files: [file] } })
    const said = (title: string) => expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ title, confirmLabel: C.discardYes, danger: true, bin: true }))

    it('✕ on a recording asks, and «Abbrechen» keeps it', async () => {
      const x = await recorded()
      vi.mocked(confirmDialog).mockResolvedValueOnce(false)
      await act(async () => { fireEvent.click(x) })
      said(C.discardAudioAsk)
      expect(screen.getByRole('button', { name: C.discardAudio })).toBeTruthy()
      await act(async () => { fireEvent.click(x) })
      expect(screen.queryByRole('button', { name: C.discardAudio })).toBeNull()
    })

    it('a memo pasted over a recording asks first too', async () => {
      await recorded()
      vi.mocked(confirmDialog).mockResolvedValueOnce(false)
      await act(async () => { paste(memo()) })
      said(C.discardAudioAsk)
      expect(screen.getByRole('button', { name: C.discardAudio })).toBeTruthy()
      expect(screen.queryByRole('button', { name: C.audioDiscardImport })).toBeNull()
    })

    it('a second «Aufnehmen» asks before it replaces the finished recording', async () => {
      await recorded()
      vi.mocked(confirmDialog).mockResolvedValueOnce(false)
      await tapRecord()
      await act(async () => {})
      expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ title: C.replaceAudioAsk, confirmLabel: C.replaceAudioYes }))
      expect(screen.queryByRole('button', { name: C.recordStop })).toBeNull()
      expect(screen.getByRole('button', { name: C.discardAudio })).toBeTruthy()
      await tapRecord() // …and on «Neu aufnehmen» it runs
      expect(await screen.findByRole('button', { name: C.recordStop })).toBeTruthy()
    })

    it('«Aufnehmen» without a microphone keeps the attached memo', async () => {
      vi.stubGlobal('navigator', { ...navigator, onLine: true, mediaDevices: { getUserMedia: () => Promise.reject(new DOMException('x', 'NotAllowedError')) } })
      vi.stubGlobal('MediaRecorder', class {})
      setup({ uploadAudio: async () => ({ url: '/media/memo.m4a' }) })
      paste(memo())
      await screen.findByRole('button', { name: C.audioDiscardImport })
      await tapRecord()
      await act(async () => {})
      expect(screen.getByRole('button', { name: C.audioDiscardImport })).toBeTruthy()
    })

    it('an attached memo stays while a recording runs, and goes when it lands', async () => {
      fakeMic()
      setup({ uploadAudio: async () => ({ url: '/media/memo.m4a' }) })
      paste(memo())
      await screen.findByRole('button', { name: C.audioDiscardImport })
      await tapRecord()
      const stop = await screen.findByRole('button', { name: C.recordStop })
      expect(screen.getByRole('button', { name: C.audioDiscardImport })).toBeTruthy()
      fireEvent.click(stop)
      expect(await screen.findByRole('button', { name: C.discardAudio })).toBeTruthy()
      expect(screen.queryByRole('button', { name: C.audioDiscardImport })).toBeNull()
    })

    it('«Erfassen» while it runs files the recording, not the memo it replaces', async () => {
      fakeMic()
      const { onSubmit } = setup({ uploadAudio: async () => ({ url: '/media/memo.m4a' }) })
      paste(memo())
      await screen.findByRole('button', { name: C.audioDiscardImport })
      await tapRecord()
      await screen.findByRole('button', { name: C.recordStop })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: C.send })) })
      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
      expect(onSubmit.mock.calls[0][0]).toMatchObject({ audioMeta: { source: 'recorded' } })
    })

    it('a take without a sound replaces no memo, and is no entry of its own', async () => {
      fakeMic(true)
      const { onSubmit } = setup({ uploadAudio: async () => ({ url: '/media/memo.m4a' }) })
      await tapRecord()
      await screen.findByRole('button', { name: C.recordStop })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: C.send })) })
      expect(onSubmit).not.toHaveBeenCalled()
      paste(memo())
      await screen.findByRole('button', { name: C.audioDiscardImport })
      expect(confirmDialog).not.toHaveBeenCalled() // there is no recording to ask about
      await tapRecord()
      const stop = await screen.findByRole('button', { name: C.recordStop })
      await act(async () => { fireEvent.click(stop) })
      expect(screen.getByRole('button', { name: C.audioDiscardImport })).toBeTruthy()
    })

    it('nothing is added while the entry is being filed – it would not be in it', async () => {
      setup({ incidentStartAt: new Date(Date.now() - 3600_000).toISOString(), uploadAudio: () => new Promise(() => {}) })
      paste(memo())
      fireEvent.click(await screen.findByRole('button', { name: C.audioStartConfirm }))
      expect(screen.getByRole('button', { name: C.attachMenu })).toHaveProperty('disabled', false)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: C.send })) })
      expect(screen.getByRole('button', { name: C.attachMenu })).toHaveProperty('disabled', true)
    })

    it('✕ on a photo just taken asks; one picked from the device goes at once', async () => {
      setup()
      const [camera, picker] = [...document.querySelectorAll<HTMLInputElement>('input[type="file"]')]
      const photo = () => new File(['x'], 'bild.jpg', { type: 'image/jpeg' })
      const x = () => screen.queryByRole('button', { name: C.discardPhoto })
      fireEvent.change(picker, { target: { files: [photo()] } })
      await act(async () => { fireEvent.click(x()!) })
      expect(confirmDialog).not.toHaveBeenCalled()
      expect(x()).toBeNull()
      fireEvent.change(camera, { target: { files: [photo()] } })
      vi.mocked(confirmDialog).mockResolvedValueOnce(false)
      await act(async () => { fireEvent.click(x()!) })
      said(C.discardPhotoAsk)
      expect(x()).toBeTruthy()
    })
  })

  // Sol review, PR #704: «Anhang» and the stop control replace each other, and the focus went with
  // the one that left – to the field (WebKit) when started from the menu, to the page when stopped
  // with Enter. Focus ON the leaving control moves to the one in its place; a caret elsewhere stays.
  it('hands the focus between «Anhang» and the stop control when one replaces the other', async () => {
    fakeMic()
    const createObjectURL = URL.createObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:clip')
    try {
      setup()
      const attach = screen.getByRole('button', { name: C.attachMenu })
      attach.focus()
      fireEvent.click(attach)
      fireEvent.click(await screen.findByRole('menuitem', { name: C.record }))
      const stop = await screen.findByRole('button', { name: C.recordStop })
      await waitFor(() => expect(document.activeElement).toBe(stop))
      fireEvent.click(stop)
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: C.attachMenu })))

      // …and a caret put in the field meanwhile is left where it is: the stop control did not hold it
      fireEvent.click(screen.getByRole('button', { name: C.attachMenu }))
      fireEvent.click(await screen.findByRole('menuitem', { name: C.record }))
      const field = screen.getByRole('textbox')
      const stop2 = await screen.findByRole('button', { name: C.recordStop })
      await waitFor(() => expect(document.activeElement).toBe(stop2))
      field.focus()
      fireEvent.click(stop2)
      await waitFor(() => expect(screen.getByRole('button', { name: C.attachMenu })).toBeTruthy())
      expect(document.activeElement).toBe(field)
    } finally {
      URL.createObjectURL = createObjectURL
    }
  })

  // Sol review round 2, PR #704: started by keyboard, then the caret put in the field while the
  // microphone prompt is still open – the stop control must not take the focus back when access
  // resolves
  it('leaves a caret the user moved during the microphone prompt where it is', async () => {
    fakeMic()
    let grant: (s: MediaStream) => void = () => {}
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: vi.fn(() => new Promise<MediaStream>((r) => { grant = r })) } })
    setup()
    const attach = screen.getByRole('button', { name: C.attachMenu })
    attach.focus()
    fireEvent.click(attach)
    fireEvent.click(await screen.findByRole('menuitem', { name: C.record }))
    const field = screen.getByRole('textbox')
    field.focus()
    grant({ getTracks: () => [{ stop: () => {} }] } as unknown as MediaStream)
    await screen.findByRole('button', { name: C.recordStop })
    expect(document.activeElement).toBe(field)
  })

  // …and the same for focus in ANOTHER menu (the clock's) – only the closing «Anhang» menu counts
  // as «nowhere of its own» (CodeRabbit on #704)
  it('leaves focus in another menu where it is when microphone access resolves', async () => {
    fakeMic()
    let grant: (s: MediaStream) => void = () => {}
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: vi.fn(() => new Promise<MediaStream>((r) => { grant = r })) } })
    setup()
    const attach = screen.getByRole('button', { name: C.attachMenu })
    attach.focus()
    fireEvent.click(attach)
    fireEvent.click(await screen.findByRole('menuitem', { name: C.record }))
    const other = document.body.appendChild(document.createElement('div'))
    other.setAttribute('role', 'menu')
    const row = other.appendChild(document.createElement('button'))
    row.focus()
    grant({ getTracks: () => [{ stop: () => {} }] } as unknown as MediaStream)
    await screen.findByRole('button', { name: C.recordStop })
    expect(document.activeElement).toBe(row)
    other.remove()
  })

  // ⚠️ The rows have to BE the frame's children. They sat inside a `display: contents` wrapper —
  // an element the layout does not give a box, so `.journal-composer > * { flex: none }` addressed
  // the wrapper and nothing else: the predictive band was flex-squeezed to 0 in the real app for
  // as long as that rule has existed, which is «the chips are cut off» as reported.
  // …and since 15.11.2026 (scroll sweep #6) the head hangs off the card and the rows off its ONE
  // scroller under it, so the head stays put while the rows scroll – and «Erfassen» hangs off the
  // card BELOW that scroller, pinned like every sheet's footer
  it('hangs its rows straight off the one scroller under the head, with the send pinned below it', () => {
    setup()
    expect(document.querySelector('.journal-composer > .jc-mode')).toBeTruthy()
    for (const row of ['.jc-text-wrap', '.jc-phrases', '.jc-controls']) {
      expect(document.querySelector(`.journal-composer > .jc-body > ${row}`)).toBeTruthy()
    }
    expect(document.querySelector('.journal-composer > .jc-body + .jc-foot')).toBeTruthy()
  })

  // ⚠️ Where the paste handler LIVES is the other half of that: it used to ride on the wrapper,
  // and moving it onto the card was silently a no-op at first — Base UI portals this popup, so an
  // effect that reads the ref once finds nothing to attach to. The sheet then took a pasted photo
  // everywhere except in the sheet.
  it('takes a pasted photo — the handler is on the card itself', async () => {
    const createObjectURL = URL.createObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:pasted')
    try {
      setup()
      const card = document.querySelector('.journal-composer') as HTMLElement
      const ev = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'clipboardData', {
        value: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] },
      })
      card.dispatchEvent(ev)
      await waitFor(() => expect(document.querySelector('.jc-photo')).toBeTruthy())
      expect(ev.defaultPrevented).toBe(true)
    } finally {
      URL.createObjectURL = createObjectURL
    }
  })

  // a one-time action's busy state (05.11.2026): while a just-picked picture's position is read,
  // «Erfassen» is taken once and cannot be pressed again – it filed the row twice
  it('files a row with a picture whose position is still being read ONCE', async () => {
    const createObjectURL = URL.createObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:fresh')
    let release = () => {}
    geoWait = new Promise<void>((res) => { release = res })
    try {
      const { onSubmit } = setup()
      const card = document.querySelector('.journal-composer') as HTMLElement
      const ev = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'clipboardData', { value: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] } })
      card.dispatchEvent(ev)
      await waitFor(() => expect(document.querySelector('.jc-photo')).toBeTruthy())
      const C = appConfig.copy.journal
      fireEvent.click(screen.getByRole('button', { name: C.send }))
      const busy = screen.getByRole('button', { name: C.photoLocating }) as HTMLButtonElement
      expect(busy.disabled).toBe(true)
      fireEvent.click(busy)
      expect(onSubmit).not.toHaveBeenCalled()
      await act(async () => { release(); await geoWait })
      expect(onSubmit).toHaveBeenCalledTimes(1)
    } finally {
      geoWait = null
      URL.createObjectURL = createObjectURL
    }
  })
})

describe('JournalComposer · «Wer» is read off the sentence', () => {
  it('takes the first vocabulary name, with no field asking for one', () => {
    const { onSubmit } = setup({ vocab: [{ name: 'Werkhof Oberwil', kind: 'partner' }] })
    type('Werkhof Oberwil stellt Absperrmaterial')
    send()
    expect(onSubmit.mock.calls[0][0].assignee).toBe('Werkhof Oberwil')
  })
})

// Accepting a chip used to end the offer: the term was written and the band went quiet until the
// next fragment matched something again — so the second half of a line everybody writes twenty
// times a night was typed by hand every time.
describe('JournalComposer · what comes next', () => {
  const VOCAB = [
    { name: 'Meier Anna', kind: 'person' as const },
    { name: 'Sanität', kind: 'partner' as const },
  ]
  const TIMELINE = [
    { id: 'e1', t: '20:10', icon: 'note', text: 'Meier Anna → Sanität: Patient stabil' },
    { id: 'e2', t: '20:20', icon: 'note', text: 'Meier Anna meldet Sanität eingetroffen' },
  ]
  const field = () => screen.getByRole('textbox') as HTMLTextAreaElement
  const chip = (name: string) => screen.queryAllByRole('button', { name })[0]

  it('offers what has stood beside the accepted term, and appends it cleanly', async () => {
    setup({ vocab: VOCAB, timeline: TIMELINE })
    type('Meier')
    fireEvent.click(chip('Meier Anna'))
    expect(field().value).toBe('Meier Anna ')
    await waitFor(() => expect(chip('Sanität')).toBeTruthy())
    fireEvent.click(chip('Sanität'))
    // one space between what stood and what was added, and the caret is left ready to write on
    expect(field().value).toBe('Meier Anna Sanität ')
  })

  // ⚠️ Evidence only: an Einsatz that has written nothing offers nothing, and the band is as
  // quiet as it was before the feature existed.
  it('stays quiet on an Einsatz with no rows yet', () => {
    setup({ vocab: VOCAB, timeline: [] })
    type('Meier Anna ')
    expect(chip('Sanität')).toBeUndefined()
  })

  it('continues after an arrow without losing the person who was just named', () => {
    setup({ vocab: VOCAB, timeline: TIMELINE })
    type('Meier Anna → ')
    fireEvent.click(chip('Sanität'))
    expect(field().value).toBe('Meier Anna → Sanität ')
  })

  it('edits at the selected cursor position and leaves the following sentence intact', async () => {
    setup({ vocab: VOCAB })
    type('Meier meldet Rauch. Sanität unterwegs')
    field().focus()
    field().setSelectionRange(3, 3)
    fireEvent.select(field())
    fireEvent.click(chip('Meier Anna'))
    expect(field().value).toBe('Meier Anna meldet Rauch. Sanität unterwegs')
    await waitFor(() => expect(field().selectionStart).toBe(10))
    expect(document.activeElement).toBe(field())
  })

  it('Tab accepts the same highest-ranked suggestion that touch sees first', () => {
    setup({ vocab: [{ name: 'Unterstützung', kind: 'group' }] })
    type('Brand un')
    expect(document.querySelector('.jc-phrases button')?.textContent).toBe('Brand unter Kontrolle')
    fireEvent.keyDown(field(), { key: 'Tab' })
    expect(field().value).toBe('Brand unter Kontrolle')
  })

  it('leaves Tab navigation available when only starters or continuations are visible', () => {
    setup({ vocab: VOCAB, timeline: TIMELINE })
    expect(fireEvent.keyDown(field(), { key: 'Tab' })).toBe(true)
    expect(field().value).toBe('')
    type('Meier Anna → ')
    expect(chip('Sanität')).toBeTruthy()
    expect(fireEvent.keyDown(field(), { key: 'Tab' })).toBe(true)
    expect(field().value).toBe('Meier Anna → ')
  })
})

// The band never wraps and regularly holds more than it can show, so side-scroll is how the rest
// of it is reached — and the finger doing that lifts on whatever chip it stopped over.
//
// ⚠️ That scroll is the BROWSER's since 18.09.2026 (see `.jc-phrases` in 18-audio.css): the row is
// an ordinary `overflow-x: auto` scroller with `touch-action: pan-x pan-y`, so it has momentum and
// rubber-band, and the compositor — not a pointermove handler — decides when a gesture became a
// pan. Suppressing the release click is the browser's job too, and jsdom implements none of it, so
// what is worth testing here is the CONTRACT that makes native scrolling possible: nothing on this
// row may capture a pointer or prevent a touch default, or the band stops panning at all — which
// is the bug it has already had twice.
describe('JournalComposer · swiping the suggestion band', () => {
  const VOCAB = [{ name: 'Meier Anna', kind: 'person' as const }]
  const field = () => screen.getByRole('textbox') as HTMLTextAreaElement
  const chip = () => screen.queryAllByRole('button', { name: 'Meier Anna' })[0]

  it('a still tap picks the chip', () => {
    setup({ vocab: VOCAB })
    type('Meier')
    fireEvent.pointerDown(chip(), { pointerType: 'touch', pointerId: 1, button: 0, clientX: 100, clientY: 200 })
    fireEvent.pointerMove(chip(), { pointerType: 'touch', pointerId: 1, button: 0, clientX: 102, clientY: 201 })
    fireEvent.click(chip(), { detail: 1 })
    expect(field().value).toBe('Meier Anna ')
  })

  // ⚠️ WebKit builds its pointer events on the touch stream, so a cancelled pointerdown cancels the
  // touch's default and the band stops panning at all. Nothing on the row — and nothing on a chip —
  // may consume the gesture; the only default this surface takes is the MOUSEdown that would move
  // focus out of the text field.
  it('leaves the swipe to the browser: no chip consumes the pointer gesture', () => {
    setup({ vocab: VOCAB })
    type('Meier')
    const c = chip()
    c.setPointerCapture = () => { throw new Error('a chip must never capture the pan') }
    expect(fireEvent.pointerDown(c, { pointerType: 'touch', pointerId: 1, button: 0, clientX: 100, clientY: 200 })).toBe(true)
    expect(fireEvent.pointerMove(c, { pointerType: 'touch', pointerId: 1, button: 0, clientX: 160, clientY: 204 })).toBe(true)
    expect(fireEvent.pointerUp(c, { pointerType: 'touch', pointerId: 1, button: 0, clientX: 160, clientY: 204 })).toBe(true)
    expect(fireEvent.touchMove(c, { touches: [{ clientX: 160, clientY: 204 }] })).toBe(true)
  })

  // …and the row it all hangs on is a scroller, not a hand-driven strip.
  it('is a real horizontal scroller', () => {
    setup({ vocab: VOCAB })
    type('Meier')
    const row = chip().parentElement as HTMLElement
    expect(row.className).toContain('jc-phrases')
  })
})


describe('the mobile composer caret', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('keeps the sentence focused through a Pendenz pick', async () => {
    stubMatchMedia(() => true)
    setup()
    const field = screen.getByRole('textbox')
    fireEvent.change(field, { target: { value: 'EL meldet' } })
    field.focus()
    fireEvent.mouseDown(ring())
    // the press ends: React holds back every `select` while a mouse button is down (react-dom,
    // module state), also in the tests that run after this one
    fireEvent.mouseUp(ring())
    fireEvent.click(ring())
    // ONE button since B2·40: a relative time is a Pendenz pick
    fireEvent.click(await screen.findByRole('menuitem', { name: /^10 min$/ }))
    await waitFor(() => expect(document.activeElement).toBe(field))
    expect(ring().dataset.state).toBe('1')
  })
})

// `pnpm dev` renders under StrictMode: mount → unmount → mount. The unmount cleanup set `alive`
// to false and nothing set it back, so a picked memo was dropped after its probe (Üben, 27.11.2026).
describe('JournalComposer · under StrictMode', () => {
  it('keeps a picked audio file', async () => {
    URL.createObjectURL = URL.createObjectURL ?? (() => 'blob:memo')
    URL.revokeObjectURL = URL.revokeObjectURL ?? (() => {})
    render(<StrictMode><JournalComposer onSubmit={vi.fn()} onClose={vi.fn()} uploadAudio={vi.fn(async () => ({ url: '/media/memo.m4a' }))} /></StrictMode>)
    const input = document.querySelectorAll('input[type=file]')[1] as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'Memo.m4a', { type: 'audio/mp4' })] } })
    expect(await screen.findByRole('button', { name: 'Aufnahme begann' })).toBeTruthy()
  })
})

// Validated documents travel with the row offline. Invalid and abandoned picks stay visible.
describe('JournalComposer · what did not attach is said at the attach row', () => {
  const pick = (...files: File[]) => {
    const input = document.querySelectorAll('input[type=file]')[1] as HTMLInputElement
    fireEvent.change(input, { target: { files } })
  }
  const warn = () => document.querySelector('.jc-attach-warn')
  // the toast store is module-wide: earlier tests' closes leave their own pills standing
  const toastsSaying = (t: string) => [...document.querySelectorAll('.toast')].filter((el) => el.textContent?.includes(t))
  /** the picked file stands in the composer's list, one time – for the same reason not «anywhere
   *  on the page»: a pill that an earlier test's close left standing can name a file of the same name */
  const staged = (name: RegExp) => waitFor(() => {
    const files = document.querySelector<HTMLElement>('.jc-files')
    if (!files) throw new Error('no file is staged yet')
    within(files).getByText(name)
  })

  it('files the text and document bytes together offline', async () => {
    vi.stubGlobal('navigator', { ...navigator, onLine: false })
    const { onSubmit } = setup()
    const pdf = new File(['%PDF-1.7 x'], 'Plan.pdf', { type: 'application/pdf' })
    pick(pdf)
    await staged(/Plan\.pdf/)
    type('Lüfter gestellt')
    send()
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce())
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ text: 'Lüfter gestellt', files: [pdf] })
  })

  it('retains the draft and its file for retry after a refused save', async () => {
    const onSubmit = vi.fn().mockRejectedValueOnce(new Error('quota')).mockResolvedValueOnce(undefined)
    const onClose = vi.fn()
    setup({ onSubmit, onClose })
    const pdf = new File(['%PDF-1.7 document'], 'Plan.pdf', { type: 'application/pdf' })
    pick(pdf)
    await screen.findByText(/Plan\.pdf/)
    type('Draft')
    send()
    await screen.findByText(appConfig.copy.capture.saveFailed)
    expect(onClose).not.toHaveBeenCalled()
    send()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(onSubmit.mock.calls[1][0]).toMatchObject({ text: 'Draft', files: [pdf] })
  })

  it('a refused pick is said inline, and the next pick clears it', async () => {
    const { Overlays } = await import('../lib/ui')
    setup()
    render(<Overlays />)
    pick(new File(['x'], 'virus.exe', { type: 'application/x-msdownload' }))
    expect(warn()?.textContent).toContain(appConfig.copy.journal.attachUnsupported)
    expect(toastsSaying(appConfig.copy.journal.attachUnsupported)).toHaveLength(0)
    pick(new File(['%PDF-1.7 x'], 'Plan.pdf', { type: 'application/pdf' }))
    await staged(/Plan\.pdf/)
    expect(warn()).toBeNull()
  })

  it('takes a false PDF off again and says so, before an entry waits with a file the server refuses', async () => {
    setup()
    pick(new File(['%PDF-1.7 x'], 'Plan.pdf', { type: 'application/pdf' }), new File(['<html>'], 'Login.pdf', { type: 'application/pdf' }))
    await waitFor(() => expect(warn()?.textContent).toContain(appConfig.copy.journal.attachUnsupported))
    await staged(/Plan\.pdf/)
    expect(screen.queryByText(/Login\.pdf/)).toBeNull()
  })

  it.each([['%PDF-', 1, 'kept'], ['<html', 0, 'kept'], ['%PDF-', 0, 'taken off']])('«Erfassen» waits for the first bytes of a PDF (%s → %i, %s)', async (head, filed, chip) => {
    const { onSubmit } = setup()
    let read = (_: string) => {}
    const pdf = new File([''], 'Plan.pdf', { type: 'application/pdf' })
    Object.defineProperty(pdf, 'size', { value: 9 })
    vi.spyOn(pdf, 'slice').mockReturnValue(Object.assign(new Blob(), { text: () => new Promise<string>((done) => { read = done }) }))
    pick(pdf)
    type('Lageplan')
    await staged(/Plan\.pdf/)
    send()
    expect(onSubmit).not.toHaveBeenCalled()
    if (chip === 'taken off') fireEvent.click(document.querySelector('.jc-files button')!)
    await act(async () => read(head))
    expect(onSubmit).toHaveBeenCalledTimes(filed)
    expect(warn() === null).toBe(head === '%PDF-')
  })

  it('closing with several staged files says it ONCE, naming them all', async () => {
    const { Overlays } = await import('../lib/ui')
    render(<Overlays />)
    const { unmount } = render(<JournalComposer onSubmit={vi.fn()} onClose={vi.fn()} />)
    pick(new File(['%PDF-1.7 x'], 'A.pdf', { type: 'application/pdf' }), new File(['%PDF-1.7 y'], 'B.pdf', { type: 'application/pdf' }))
    await staged(/B\.pdf/)
    unmount()
    const pills = toastsSaying('A.pdf')
    expect(pills).toHaveLength(1)
    expect(pills[0].textContent).toContain('«A.pdf», «B.pdf»')
  })
})

describe('JournalComposer · something shared into the phone app', () => {
  const shared = { id: 's1', note: 'Schlüssel beim Hauswart', files: [new File(['%PDF-1.7 x'], 'Plan.pdf', { type: 'application/pdf' })] }
  const close = () => fireEvent.click(screen.getByRole('button', { name: appConfig.copy.closeDialog }))

  it('is taken once: closed and opened again it holds the same text and the document, and its row settles it', async () => {
    const onSharedSettled = vi.fn()
    setup({ shared, onSharedSettled })
    type('Schlüssel beim Hauswart, 2. OG')
    close()
    expect(onSharedSettled.mock.calls).toEqual([[false]])
    cleanup()

    const { onSubmit } = setup({ shared, onSharedSettled })
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Schlüssel beim Hauswart, 2. OG')
    send()
    await waitFor(() => expect(onSharedSettled).toHaveBeenLastCalledWith(true, 's1'))
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ text: 'Schlüssel beim Hauswart, 2. OG', files: [{ name: 'Plan.pdf' }] })
    expect(onSharedSettled.mock.calls).toEqual([[false], [true, 's1']])
  })

  it('says when its row was written but could not be stored on the phone', async () => {
    const onSharedSettled = vi.fn(), onClose = vi.fn()
    render(<JournalComposer onSubmit={vi.fn(async () => false)} onClose={onClose} shared={{ ...shared, files: [] }} onSharedSettled={onSharedSettled} />)
    send()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onSharedSettled.mock.calls).toEqual([['unstored', 's1']])
  })

  it('is written once, however often «Erfassen» is pressed while its photo is stored', async () => {
    let written!: (stored: boolean) => void
    const stored = new Promise<boolean>((resolve) => { written = resolve })
    const onSubmit = vi.fn(() => stored), onClose = vi.fn()
    render(<JournalComposer onSubmit={onSubmit} onClose={onClose} shared={{ ...shared, files: [] }} onSharedSettled={vi.fn()} />)
    send()
    await act(async () => undefined)
    send()
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', ctrlKey: true })
    await act(async () => written(true))
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('settles the share it wrote, not one that came in during the save', async () => {
    const onSharedSettled = vi.fn()
    let written!: () => void
    const saved = new Promise<void>((resolve) => { written = resolve })
    const props = { onSubmit: vi.fn(() => saved), onClose: vi.fn(), onSharedSettled }
    const { rerender } = render(<JournalComposer {...props} shared={{ ...shared, files: [] }} />)
    send()
    rerender(<JournalComposer {...props} shared={{ id: 's2', note: 'Zweites', files: [] }} />)
    await act(async () => written())
    expect(onSharedSettled.mock.calls).toEqual([[true, 's1'], [false]])
  })

  it('waits for «Eintrag»: a Meldung on a Pendenz neither takes nor settles it', async () => {
    const onSharedSettled = vi.fn()
    const { onSubmit } = setup({ shared, onSharedSettled, noteOn: { id: 'p1', text: OPEN[0].text } })
    type('erledigt')
    await act(async () => send())
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ text: 'erledigt', files: undefined })
    expect(onSharedSettled).not.toHaveBeenCalled()
  })
})
