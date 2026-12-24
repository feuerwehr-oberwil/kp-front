// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, type Mock } from 'vitest'
import { render, screen, cleanup, createEvent, fireEvent, within } from '@testing-library/react'
import { ContextPanel, type PatchPhase, type SymbolPatch, type SymbolView } from './ContextPanel'
import type { SymbolControl } from '../types'
import { appConfig } from '../config/appConfig'
import { fillTemplate, formatSymbolName, stripUnprintable } from '../lib/format'
import { personsOverview } from '../lib/personsOverview'
// The ADR/ERG datasets are fetched static assets now (lib/staticData) — inject them the
// way the boot prefetch would, so the autofill/readout under test sees the real tables.
import unData from '../../public/un-hazard.json'
import ergData from '../../public/erg.json'
import { __setUnHazardData, type UnHazardEntry } from '../lib/unHazard'
import { __setErgData, type ErgData } from '../lib/erg'
__setUnHazardData(unData as UnHazardEntry[])
__setErgData(ergData as unknown as ErgData)

afterEach(cleanup)

// Steppers are keyed by their German labels (appConfig.copy.contextPanel).
const L = { floor: 'Geschoss', floorFrom: 'Von Geschoss', floorTo: 'Bis Geschoss', count: 'Anzahl', rotation: 'Drehung' }

type Writes = Record<'onTitle' | 'onTitleLive' | 'onFields' | 'onNotes', Mock>

/** The panel's one write door (`onPatch`), with a spy per field it writes, so a test asserts the
 *  write it is about: `onTitle` a committed name, `onTitleLive` a keystroke in it, `onFields` the
 *  detail record, `onNotes` the Notizen. Every other write is read off `onPatch` itself. */
function writes(given: Partial<Writes> = {}) {
  const w: Writes = {
    onTitle: given.onTitle ?? vi.fn(), onTitleLive: given.onTitleLive ?? vi.fn(),
    onFields: given.onFields ?? vi.fn(), onNotes: given.onNotes ?? vi.fn(),
  }
  const onPatch = vi.fn((patch: SymbolPatch, phase: PatchPhase) => {
    if ('label' in patch) (phase === 'typing' ? w.onTitleLive : w.onTitle)(patch.label)
    if ('fields' in patch) w.onFields(patch.fields)
    if ('notes' in patch) w.onNotes(patch.notes)
  })
  return { ...w, onPatch }
}

/** A symbol's panel – the storey control is Von/Bis (15.09.2026); a `floor` preset shows it just
 *  like `floorRange` – so stepper visibility is driven purely by `controls`. */
function setup({ onTitle, onTitleLive, onFields, onNotes, ...over }: Partial<React.ComponentProps<typeof ContextPanel>> & Partial<Writes> = {}) {
  const entity: SymbolView = { id: 's1', symbol: 'VKF Feuer', label: 'Brand', ...(over.entity ?? {}) }
  const w = writes({ onTitle, onTitleLive, onFields, onNotes })
  const props: React.ComponentProps<typeof ContextPanel> = {
    entity,
    subject: 'symbol',
    onPatch: w.onPatch,
    onClose: vi.fn(),
    onDelete: vi.fn(),
    ...over,
  }
  render(<ContextPanel {...props} />)
  return { ...props, ...w }
}

// a stepper is present iff its label text is rendered
const hasStepper = (label: string) => screen.queryByText(label) !== null

describe('ContextPanel — stepper gating by the `controls` prop', () => {
  it('shows only the steppers the symbol declares (rotation-only)', () => {
    setup({ controls: new Set<SymbolControl>(['rotation']) })
    expect(hasStepper(L.rotation)).toBe(true)
    expect(hasStepper(L.floor)).toBe(false)
    expect(hasStepper(L.count)).toBe(false)
  })

  it('shows the storeys + count when both are declared, hides rotation', () => {
    setup({ controls: new Set<SymbolControl>(['floor', 'count']) })
    expect(hasStepper(L.floorFrom)).toBe(true)
    expect(hasStepper(L.count)).toBe(true)
    expect(hasStepper(L.rotation)).toBe(false)
  })

  it('hides every glyph-stepper when controls is an empty set', () => {
    setup({ controls: new Set<SymbolControl>([]) })
    expect(hasStepper(L.floor)).toBe(false)
    expect(hasStepper(L.count)).toBe(false)
    expect(hasStepper(L.rotation)).toBe(false)
  })

  it('with no controls prop, shows every stepper', () => {
    setup({ controls: undefined })
    expect(hasStepper(L.floorFrom)).toBe(true)
    expect(hasStepper(L.count)).toBe(true)
    // …the second rotation among them, which names the first one «Fahrzeug»
    expect(hasStepper(appConfig.copy.contextPanel.rotationVehicle)).toBe(true)
  })

  it('shows the von/bis storeys for a symbol that declares ONLY floorRange (the Lift)', () => {
    // ⚠️ regression: floorRange was missing from the gate around the stepper row, so a Lift —
    // whose preset lists no other control — rendered no steppers at all and its storey span was
    // unreachable on both surfaces.
    setup({ controls: new Set<SymbolControl>(['floorRange']) })
    expect(hasStepper(L.floorFrom)).toBe(true)
    expect(hasStepper(L.floorTo)).toBe(true)
    expect(hasStepper(L.floor)).toBe(false) // the single «Geschoss» stepper is gone (15.09.): Von/Bis IS the storey control
  })

  it('an object that is no symbol offers no glyph control, whatever its preset says', () => {
    setup({ subject: 'object', controls: new Set<SymbolControl>(['floor', 'rotation']) })
    expect(hasStepper(L.floorFrom)).toBe(false)
    expect(hasStepper(L.rotation)).toBe(false)
  })
})

describe('ContextPanel — basic wiring', () => {
  it('names the SYMBOL in the header, and it cannot be edited', () => {
    // ⚠️ The header is a name, not a field: renaming a «Rauch» to «Küche» made the panel lie
    // about which symbol was selected. Anything worth saying about one symbol goes in Notizen.
    const p = setup({ controls: new Set<SymbolControl>(['rotation']) })
    expect(screen.getByText('Feuer')).toBeTruthy()          // the symbol's own name
    expect(screen.queryByDisplayValue('Brand')).toBeNull()  // …and no input to overwrite it
    fireEvent.click(screen.getByLabelText('Schliessen'))
    expect(p.onClose).toHaveBeenCalled()
  })

  it('gives a user-labelled symbol its own Bezeichnung field instead', () => {
    // the generic Fahrzeug is the one symbol whose label IS its identity — recognised by the
    // station having configured a title list for it
    setup({ entity: { id: 'v1', symbol: 'VKF Fahrzeug', label: 'TLF' }, titleOptions: ['TLF', 'MTF'] })
    expect(screen.getByText('Bezeichnung')).toBeTruthy()
  })

  // Sol review 26.11.2026: a name picked or typed in the list commits what the field shows – the
  // Kroki's Helvetica draws a black box for an emoji (lib/format · stripUnprintable)
  it('commits a typed Bezeichnung without its emoji', () => {
    const p = setup({ entity: { id: 'v1', symbol: 'VKF Fahrzeug', label: 'TLF' }, titleOptions: ['TLF', 'MTF'] })
    fireEvent.click(screen.getByText('TLF').closest('button')!)
    fireEvent.change(screen.getByPlaceholderText(appConfig.copy.combo.searchOrType), { target: { value: 'TLF 🔥' } })
    fireEvent.click(screen.getByRole('button', { name: /«TLF 🔥»/ }))
    expect(p.onTitle).toHaveBeenCalledExactlyOnceWith(stripUnprintable('TLF 🔥'))
    expect(stripUnprintable('TLF 🔥')).not.toContain('🔥')
  })

  // The «Personenübersicht» names a row by the symbol's Bezeichnung (lib/personsOverview): the
  // card of a «Rettung» and of a counted collection point offers the field, the vehicle's row.
  it('the card of a «Rettung» writes its Bezeichnung, and the overview names the row by it', () => {
    const own = formatSymbolName(appConfig.symbols.rescueName)
    const entity = { id: 'r1', kind: 'symbol' as const, layer: 'taktisch', coord: [7.6, 47.5] as [number, number], symbol: appConfig.symbols.rescueName, label: own, count: 22 }
    const rowName = (label: string) =>
      personsOverview([{ id: 'r1', entity: { ...entity, label } }], { plan: (id) => id, storey: String, karte: 'Karte' }).groups[0].rows[0].label
    const p = setup({ entity })
    // placed with its own name, which is no Bezeichnung: the field is empty, and leaving it writes nothing
    const field = screen.getByPlaceholderText(appConfig.copy.contextPanel.titlePlaceholder)
    expect((field as HTMLInputElement).value).toBe('')
    fireEvent.blur(field)
    expect(p.onPatch).not.toHaveBeenCalled()
    // spaces alone, or the symbol's own name, are no Bezeichnung: nothing is written, the field is empty again
    for (const value of ['   ', own]) {
      fireEvent.change(field, { target: { value } })
      fireEvent.blur(field)
      expect((field as HTMLInputElement).value).toBe('')
    }
    expect(p.onTitle).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: 'Klasse 3a' } })
    fireEvent.blur(field)
    expect(p.onTitle).toHaveBeenCalledExactlyOnceWith('Klasse 3a')
    expect(rowName(p.onTitle.mock.calls[0][0])).toBe('Klasse 3a')
    // emptied: the symbol's own name stands again, and the row has no name – also when the stored
    // name has spaces around it (an older record), which the ✕ must not write back trimmed
    cleanup()
    const named = setup({ entity: { ...entity, label: ' Klasse 3a ' } })
    // untouched, a focus and a blur write nothing
    fireEvent.blur(screen.getByPlaceholderText(appConfig.copy.contextPanel.titlePlaceholder))
    expect(named.onTitle).not.toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText(appConfig.copy.clear))
    expect(named.onTitle).toHaveBeenCalledExactlyOnceWith(own)
    expect(rowName(own)).toBe('')
    // the card closes on the field while it holds the symbol's own name: no write either
    cleanup()
    const closed = setup({ entity })
    fireEvent.change(screen.getByPlaceholderText(appConfig.copy.contextPanel.titlePlaceholder), { target: { value: own } })
    cleanup()
    expect(closed.onTitle).not.toHaveBeenCalled()
  })

  it('offers the Bezeichnung on the five counted collection points, and on no other symbol', () => {
    for (const symbol of ['VKF Patientensammelstelle', 'VKF Sanitaetshilfsstelle', 'FW Verwundetennest', 'VKF Sammelstelle', 'VKF Totensammelstelle']) {
      setup({ entity: { id: 'p1', symbol, label: 'Turnhalle' } })
      expect(screen.getByDisplayValue('Turnhalle'), symbol).toBeTruthy()
      cleanup()
    }
    setup({ entity: { id: 's1', symbol: 'VKF Feuer', label: 'Brand' } })
    expect(screen.queryByText('Bezeichnung')).toBeNull()
  })

  // sweep K12 (29.09.2026): the head showed «TLF» as an underlined button AND the field said «TLF»
  it('heads a Fahrzeug with its TYPE like every symbol — the name only in the Bezeichnung field', () => {
    setup({ entity: { id: 'v1', symbol: 'VKF Fahrzeug', label: 'TLF' }, titleOptions: ['TLF', 'MTF'] })
    expect(document.querySelector('.ctx-title-ro')!.textContent).toBe('Fahrzeug')
    expect(document.querySelector('.ctx-title-btn')).toBeNull()
    expect(screen.getAllByText('TLF')).toHaveLength(1) // the Bezeichnung field, and only there
  })

  // design pass D5 (18.11.2026): a long compound breaks at its seams, never under the ✕
  it('puts soft hyphens at the seams of a long symbol name in the header', () => {
    setup({ entity: { id: 'a1', symbol: 'ZS Angehoerigensammelstelle' } })
    expect(document.querySelector('.ctx-title-ro')!.textContent).toBe('Angehörigen\u00ADsammel\u00ADstelle')
  })

  it('keeps the read-only (viewer) Fahrzeug header the type as well', () => {
    setup({ entity: { id: 'v1', symbol: 'VKF Fahrzeug', label: 'TLF' }, titleOptions: ['TLF', 'MTF'], readOnly: true })
    expect(document.querySelector('.ctx-title-ro')!.textContent).toBe('Fahrzeug')
  })

  it("a live vehicle's Fahrer sits in the same label+picker row as a placed vehicle's", () => {
    // it used to be its own full-width block — the one field a GPS vehicle offers looked like
    // a different kind of thing than the identical preset field next door
    setup({
      entity: { id: 'v1', symbol: 'VKF Fahrzeug', label: 'TLF' },
      readOnly: true,
      driver: { value: '', options: ['Müller Hans'], onChange: vi.fn() },
    })
    expect(screen.getByText('Fahrer').closest('.field')).toBeTruthy()
  })

  // owner pick 3A (05.11.2026): the Herkunft is a dropdown WITH free typing, whatever the list's
  // length – a Feuerwehr the station never listed is typed, and empty says «Eigene Feuerwehr»
  it('a vehicle\'s Herkunft row takes a station option or a typed one, and reads «Eigene Feuerwehr» empty', () => {
    const onFields = vi.fn()
    setup({
      entity: { id: 'v1', symbol: 'VKF Drehleiter', fields: { Fahrer: '', Herkunft: '' } },
      protectedKeys: new Set(['Fahrer', 'Herkunft']),
      fieldOptions: { Fahrer: [], Herkunft: ['Stützpunkt', 'Zivilschutz'] },
      onFields,
    })
    const pick = screen.getByText('Eigene Feuerwehr').closest('button')!
    fireEvent.click(pick)
    fireEvent.click(screen.getByText('Stützpunkt'))
    expect(onFields).toHaveBeenLastCalledWith(expect.objectContaining({ Herkunft: 'Stützpunkt' }))
    fireEvent.click(screen.getByText('Stützpunkt').closest('button')!)
    fireEvent.change(screen.getByPlaceholderText(appConfig.copy.combo.searchOrType), { target: { value: 'Wache Nord' } })
    fireEvent.click(screen.getByRole('button', { name: /«Wache Nord»/ }))
    expect(onFields).toHaveBeenLastCalledWith(expect.objectContaining({ Herkunft: 'Wache Nord' }))
  })

  it("a live vehicle's Herkunft is its own row under the Fahrer, not repeated among the feed's", () => {
    const onChange = vi.fn()
    setup({
      entity: { id: 'v1', label: 'TLF', fields: { Status: 'Fahrt', Fahrer: 'Graf Stefan', Herkunft: 'Stützpunkt' } },
      readOnly: true,
      driver: { value: 'Graf Stefan' },
      origin: { value: 'Stützpunkt', options: ['Stützpunkt'], onChange },
    })
    expect(screen.getAllByText('Herkunft')).toHaveLength(1)
    expect(screen.getAllByText('Graf Stefan')).toHaveLength(1)
    expect(screen.getByText('Herkunft').closest('.field')).toBeTruthy()
  })

  // RBAC audit 22.10.2026: a locked session READS the Fahrer – no picker, no empty box
  it("a locked panel states a live vehicle's Fahrer as a read-out", () => {
    setup({ entity: { id: 'v1', symbol: 'VKF Fahrzeug', label: 'TLF' }, readOnly: true, driver: { value: 'Graf Stefan' } })
    expect(screen.getByText('Graf Stefan').className).toContain('kv-val-ro')
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  // mono means a figure (UI sweep 29.11.2026, F15): the editor and the read-out decide alike, from the
  // value – a preset's «Melder-Nr.» and «Kapazität», a live vehicle's GPS read-outs, never the words
  it('a figure keeps the mono class in the editor and the read-out, words do not', () => {
    const fields = { 'Melder-Nr.': '12/3', 'Kapazität': '80 m³', Geschwindigkeit: '42 km/h', Kurs: '90°', 'Letzte Position': '10:00:15', Lage: 'Keller Nord', Tiere: '2 Katzen' }
    const figures = ['12/3', '80 m³', '42 km/h', '90°', '10:00:15']
    const isFig = (el: Element) => el.classList.contains('kv-figure')
    setup({ entity: { id: 'b1', symbol: 'GB BMA Melder', fields } })
    for (const v of figures) expect(isFig(screen.getByDisplayValue(v)), v).toBe(true)
    for (const v of ['Keller Nord', '2 Katzen']) expect(isFig(screen.getByDisplayValue(v)), v).toBe(false)
    cleanup()
    setup({ entity: { id: 'b1', symbol: 'GB BMA Melder', fields }, readOnly: true })
    for (const v of figures) expect(isFig(screen.getByText(v)), v).toBe(true)
    for (const v of ['Keller Nord', '2 Katzen']) expect(isFig(screen.getByText(v)), v).toBe(false)
  })

  // …and the Beschriftung / the Schutzabstand: the answer in words, not three faded buttons
  it('a locked panel states the Beschriftung and the Schutzabstand, and offers no switch', () => {
    const C = appConfig.copy.contextPanel
    setup({
      entity: { id: 'g1', symbol: 'FW Gefahr Tafel', fields: { 'UN-Nr.': '1005' }, ergRings: 'large' },
      protectedKeys: new Set(['UN-Nr.', 'Stoff']),
      readOnly: true, captionDefault: 'auto', erg: {},
    })
    expect(screen.queryAllByRole('group', { name: C.caption })).toEqual([])
    expect(screen.getAllByText(C.captionAuto)[0].className).toContain('kv-val-ro')
    expect(screen.queryByRole('group', { name: C.ergRingsLabel })).toBeNull()
    expect(screen.getByText(C.ergRingsLarge).className).toContain('kv-val-ro')
  })

  it('stepping rotation up commits the new rotation', () => {
    const p = setup({ controls: new Set<SymbolControl>(['rotation']), entity: { id: 's1', rotation: 0 } })
    fireEvent.pointerDown(screen.getByLabelText('mehr')) // hold-to-repeat: first step fires on pointer-down
    expect(p.onPatch).toHaveBeenCalledWith({ rotation: 15 }, 'commit') // ROT_STEP
  })

  // 30.09.2026 (owner's screenshot: «−46.50917745051447°»): a hand-turned symbol shows whole
  // degrees, and ± lands on the 15° marks from there — the stored value is only DISPLAYED rounded
  it('shows a hand-turned rotation in whole degrees and steps onto the 15° grid', () => {
    const p = setup({ controls: new Set<SymbolControl>(['rotation']), entity: { id: 's1', rotation: 360 - 46.50917745051447 } })
    expect(screen.getByText('-47°')).toBeTruthy()
    expect(screen.queryByText(/46\.5/)).toBeNull()
    fireEvent.pointerDown(screen.getByLabelText('mehr'))
    expect(p.onPatch).toHaveBeenLastCalledWith({ rotation: 360 - 45 }, 'commit')
    fireEvent.pointerUp(screen.getByLabelText('mehr'))
    fireEvent.pointerDown(screen.getByLabelText('weniger'))
    expect(p.onPatch).toHaveBeenLastCalledWith({ rotation: 360 - 60 }, 'commit')
    expect(p.onPatch).toHaveBeenCalledTimes(2)
  })
})

describe('ContextPanel — Geschoss (Untergeschosse are as reachable as Obergeschosse)', () => {
  const floorOnly = new Set<SymbolControl>(['floor'])
  // Von and Bis on screen ⇒ the FIRST − / + / clear is Von's
  const tapLess = () => fireEvent.pointerDown(screen.getAllByLabelText('weniger')[0])

  it('the first tap on − sets EG (0), not nothing', () => {
    // ⚠️ − used to be dead on an unset Geschoss, so a Kellerbrand could only be reached by
    // stepping UP to 0 first and back down again.
    const p = setup({ controls: floorOnly, entity: { id: 's1' } })
    tapLess()
    expect(p.onPatch).toHaveBeenCalledWith({ floorFrom: 0 }, 'commit')
  })

  it('the first tap on + sets EG (0) too', () => {
    const p = setup({ controls: floorOnly, entity: { id: 's1' } })
    fireEvent.pointerDown(screen.getAllByLabelText('mehr')[0])
    expect(p.onPatch).toHaveBeenCalledWith({ floorFrom: 0 }, 'commit')
  })

  it('steps on down into the Untergeschosse', () => {
    const p = setup({ controls: floorOnly, entity: { id: 's1', floorFrom: 0 } })
    tapLess()
    expect(p.onPatch).toHaveBeenCalledWith({ floorFrom: -1 }, 'commit')
  })

  it('takes a typed Untergeschoss', () => {
    const p = setup({ controls: floorOnly, entity: { id: 's1' } })
    fireEvent.click(screen.getAllByTitle('Tippen zum Eingeben')[0])
    const input = screen.getByRole('textbox', { name: L.floorFrom }) as HTMLInputElement
    fireEvent.change(input, { target: { value: '-2' } })
    fireEvent.blur(input)
    expect(p.onPatch).toHaveBeenCalledWith({ floorFrom: -2 }, 'commit')
  })

  it('clears back to unset', () => {
    const p = setup({ controls: floorOnly, entity: { id: 's1', floorFrom: -2 } })
    fireEvent.click(screen.getAllByLabelText('zurücksetzen')[0])
    expect(p.onPatch).toHaveBeenCalledWith({ floorFrom: undefined }, 'commit')
  })

  it('has nothing to clear while unset', () => {
    setup({ controls: floorOnly, entity: { id: 's1' } })
    expect((screen.getAllByLabelText('zurücksetzen')[0] as HTMLButtonElement).disabled).toBe(true)
  })

  it('steps both ends of a von/bis span independently', () => {
    const p = setup({
      controls: new Set<SymbolControl>(['floorRange']),
      entity: { id: 's1', floorFrom: 0, floorTo: 2 },
    })
    const less = screen.getAllByLabelText('weniger')  // [Von, Bis]
    fireEvent.pointerDown(less[less.length - 2])
    expect(p.onPatch).toHaveBeenLastCalledWith({ floorFrom: -1, floorTo: 2 }, 'commit')
    fireEvent.pointerDown(less[less.length - 1])
    expect(p.onPatch).toHaveBeenLastCalledWith({ floorFrom: 0, floorTo: 1 }, 'commit')
  })

  it('seeds each end of an empty von/bis span on the first − tap', () => {
    const p = setup({
      controls: new Set<SymbolControl>(['floorRange']),
      entity: { id: 's1' },
    })
    screen.getAllByLabelText('weniger').forEach((b) => fireEvent.pointerDown(b))
    expect(p.onPatch).toHaveBeenCalledWith({ floorFrom: 0 }, 'commit')
    expect(p.onPatch).toHaveBeenCalledWith({ floorTo: 0 }, 'commit')
  })
})

describe('ContextPanel — preset fields always surface', () => {
  // an Offizier placed before «Funktion» existed stores only { Name } — the panel must still
  // show the missing preset field (seeded empty), in canonical order (Funktion before Name).
  it('seeds a missing preset field row from protectedKeys', () => {
    setup({
      entity: { id: 'o1', symbol: 'FW Offizier', fields: { Name: 'Hans' } },
      protectedKeys: new Set(['Funktion', 'Name']),
    })
    const keys = screen.getAllByText((_t, el) => el?.className === 'kv-key-ro').map((el) => el.textContent)
    expect(keys).toEqual(['Funktion', 'Name'])
    expect((screen.getByDisplayValue('Hans') as HTMLInputElement).value).toBe('Hans')
  })

  it('does not duplicate a preset field that is already stored', () => {
    setup({
      entity: { id: 'o2', symbol: 'FW Offizier', fields: { Funktion: 'Front', Name: 'Hans' } },
      protectedKeys: new Set(['Funktion', 'Name']),
    })
    const keys = screen.getAllByText((_t, el) => el?.className === 'kv-key-ro').map((el) => el.textContent)
    expect(keys).toEqual(['Funktion', 'Name'])
  })

  // a trailing preset field (Einsatzleiter «Stv.», added after Name) must stay AFTER Name even
  // when it's blank/missing — not hoisted above it just because it isn't stored yet.
  // (The stored keys are still Name/Stv.; this glyph LABELS them by the job — see «the
  // Einsatzleiter pair» below — so the order is read off those labels.)
  it('keeps a missing trailing preset field in canonical order (EL before Stv.)', () => {
    setup({
      entity: { id: 'el1', symbol: 'VKF Einsatzleiter', fields: { Name: 'Müller' } },
      protectedKeys: new Set(['Name', 'Stv.']),
    })
    const keys = screen.getAllByText((_t, el) => el?.className === 'kv-key-ro').map((el) => el.textContent)
    expect(keys).toEqual(['EL', 'Stv. EL'])
  })

  // The KP Front carries the same EL/Stv. pair as the Einsatzleiter glyph (14.09.): same row
  // labels, same ⇄ handover, and the swap re-files both fields in ONE commit.
  it('the KP Front is labelled EL / Stv. EL and hands over with ⇄', () => {
    const { onFields } = setup({
      entity: { id: 'kp1', symbol: 'VKF KP Front', fields: { Name: 'Müller', 'Stv.': 'Weber' } },
      protectedKeys: new Set(['Name', 'Stv.']),
    })
    const keys = screen.getAllByText((_t, el) => el?.className === 'kv-key-ro').map((el) => el.textContent)
    expect(keys).toEqual(['EL', 'Stv. EL'])
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.contextPanel.swapEl }))
    expect(onFields).toHaveBeenCalledWith({ Name: 'Weber', 'Stv.': 'Müller' })
  })

  it('keeps blank preset rows in the read-only version of the same sidebar', () => {
    setup({
      entity: { id: 'o3', symbol: 'FW Offizier', fields: { Name: 'Hans' } },
      protectedKeys: new Set(['Funktion', 'Name']),
      readOnly: true,
    })
    expect(screen.getByText('Funktion')).toBeTruthy()
    expect(screen.getAllByText('–').length).toBeGreaterThan(0)
  })
})

// The Gefahrentafel's UN-Nr. row drives the ADR chain (Stoff autofill, hazard readout, the
// orange-plate glyph). Operators transcribe the physical plate top-to-bottom — Gefahrnummer,
// then UN — so the classic mis-entry is the swap; fillFromUN repairs it when it is unambiguous.
// «Anzahl Tiere» on the Rettung is a count like the person count beside it (sweep 27.10.2026 #14):
// a ± stepper, stored as the string it always was — and free text from before keeps its field.
describe('ContextPanel — a count field is a stepper', () => {
  const rescue = (fields: Record<string, string>) => ({
    entity: { id: 'r1', symbol: 'VKF Rettungen', fields },
    protectedKeys: new Set(['Status', 'Anzahl Tiere']),
  })
  const st = appConfig.copy.stepper
  const tiere = () => screen.getByRole('group', { name: 'Anzahl Tiere' })

  it('steps an empty count to 1, then up, and clears it', () => {
    const onFields = vi.fn()
    setup({ ...rescue({ Status: 'vermisst' }), onFields })
    fireEvent.click(tiere().querySelector(`[aria-label="${st.more}"]`)!)
    expect(onFields).toHaveBeenLastCalledWith({ Status: 'vermisst', 'Anzahl Tiere': '1' })
    cleanup()
    const again = vi.fn()
    setup({ ...rescue({ Status: 'vermisst', 'Anzahl Tiere': '3' }), onFields: again })
    fireEvent.click(tiere().querySelector(`[aria-label="${st.more}"]`)!)
    expect(again).toHaveBeenLastCalledWith({ Status: 'vermisst', 'Anzahl Tiere': '4' })
    fireEvent.click(tiere().querySelector(`[aria-label="${st.reset}"]`)!)
    expect(again).toHaveBeenLastCalledWith({ Status: 'vermisst', 'Anzahl Tiere': '' })
  })

  it('keeps an old free-text value in a text field', () => {
    setup(rescue({ Status: 'gerettet', 'Anzahl Tiere': '2 Katzen' }))
    expect(screen.queryByRole('group', { name: 'Anzahl Tiere' })).toBeNull()
    expect(screen.getByDisplayValue('2 Katzen')).toBeTruthy()
  })
})

// A station list (fleet.attributeLists) only prefills: however short it is, the field is the
// dropdown with free typing, never Segmented tabs that cannot say anything unlisted (05.11.2026).
describe('ContextPanel — a station list field is a dropdown with free typing', () => {
  const sanitaet = (onFields = vi.fn()) => setup({
    entity: { id: 'b1', symbol: 'VKF Bereich Sanitaet', fields: { Einheit: '' } },
    protectedKeys: new Set(['Einheit']),
    fieldOptions: { Einheit: ['RDNWS', 'Rettung Basel-Stadt', 'Rega', 'Care-Team'] },
    onFields,
  })
  const open = () => {
    const trigger = document.querySelector<HTMLButtonElement>('.combo-pick')!
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    fireEvent.click(trigger)
  }

  it('picks a listed value from the menu', () => {
    const onFields = vi.fn()
    sanitaet(onFields)
    expect(screen.queryByRole('group', { name: 'Einheit' })).toBeNull() // no Segmented
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Rega' }))
    expect(onFields).toHaveBeenLastCalledWith({ Einheit: 'Rega' })
  })

  it('takes a value the station did not list', () => {
    const onFields = vi.fn()
    sanitaet(onFields)
    open()
    fireEvent.change(screen.getByRole('textbox', { name: appConfig.copy.combo.searchOrType }), { target: { value: 'Rettungsdienst Dornach' } })
    fireEvent.click(screen.getByRole('button', { name: fillTemplate(appConfig.copy.combo.useTyped, { name: 'Rettungsdienst Dornach' }) }))
    expect(onFields).toHaveBeenLastCalledWith({ Einheit: 'Rettungsdienst Dornach' })
  })
})

describe('ContextPanel — Gefahrentafel UN-Nr. autofill', () => {
  const tafel = (fields: Record<string, string>) => ({
    entity: { id: 'g1', symbol: 'FW Gefahr Tafel', fields } as SymbolView,
    protectedKeys: new Set(['UN-Nr.', 'Stoff']),
  })

  it('fills an empty Stoff from a typed UN number', () => {
    const onFields = vi.fn()
    setup({ ...tafel({ 'UN-Nr.': '1', Stoff: '' }), onFields })
    const un = screen.getByDisplayValue('1') as HTMLInputElement
    fireEvent.change(un, { target: { value: '1233' } })
    fireEvent.blur(un)
    expect(onFields).toHaveBeenCalledWith({ 'UN-Nr.': '1233', Stoff: 'METHYLAMYLACETAT' })
  })

  it('repairs the plate-order swap: Kemler in UN-Nr., UN in Stoff', () => {
    const onFields = vi.fn()
    setup({ ...tafel({ 'UN-Nr.': '3', Stoff: '1233' }), onFields })
    const un = screen.getByDisplayValue('3') as HTMLInputElement
    fireEvent.change(un, { target: { value: '30' } }) // 30 = the ADR Kemler of UN 1233
    fireEvent.blur(un)
    expect(onFields).toHaveBeenCalledWith({ 'UN-Nr.': '1233', Stoff: 'METHYLAMYLACETAT' })
  })

  it('leaves a non-matching pair alone — no swap on a guess', () => {
    const onFields = vi.fn()
    setup({ ...tafel({ 'UN-Nr.': '4', Stoff: '1233' }), onFields })
    const un = screen.getByDisplayValue('4') as HTMLInputElement
    fireEvent.change(un, { target: { value: '44' } }) // 44 is not 1233's Kemler
    fireEvent.blur(un)
    expect(onFields).toHaveBeenCalledWith({ 'UN-Nr.': '44', Stoff: '1233' })
  })

  // the other half of the 08.09. pair (see the Stoff → UN-Nr. block below): a CHANGED UN-Nr.
  // replaces the substance name instead of leaving the previous Stoff standing beside it
  it('a changed UN-Nr. replaces the stale Stoff', () => {
    const onFields = vi.fn()
    setup({ ...tafel({ 'UN-Nr.': '0027', Stoff: 'SCHWARZPULVER, gekörnt oder in Mehlform' }), onFields })
    const un = screen.getByDisplayValue('0027') as HTMLInputElement
    fireEvent.change(un, { target: { value: '1203' } })
    fireEvent.blur(un)
    expect(onFields).toHaveBeenCalledWith({ 'UN-Nr.': '1203', Stoff: 'BENZIN oder OTTOKRAFTSTOFF' })
  })

  // owner, UX sweep #894 (29.11.2026): the other half filled a ✕'d one straight back, so the pair
  // only emptied together by hand
  it.each(['UN-Nr.', 'Stoff'])('a ✕ on %s empties both halves', (half) => {
    const onFields = vi.fn()
    setup({ ...tafel({ 'UN-Nr.': '1203', Stoff: 'BENZIN oder OTTOKRAFTSTOFF' }), onFields })
    const field = screen.getByText(half, { selector: '.kv-key-ro' }).closest<HTMLElement>('.field')!
    fireEvent.click(within(field).getByRole('button', { name: appConfig.copy.clear }))
    expect(onFields).toHaveBeenLastCalledWith({ 'UN-Nr.': '', Stoff: '' })
  })

  // Sol R2: a UN-Nr. another device filled while the blank field here held the caret was never
  // shown in this panel – a blur on the untouched blank does not empty the Stoff with it
  it('a blur on an untouched blank UN-Nr. after a sync keeps the Stoff', () => {
    const onFields = vi.fn()
    const w = writes({ onFields })
    const props = { subject: 'symbol' as const, onPatch: w.onPatch, onClose: vi.fn(), onDelete: vi.fn(), protectedKeys: new Set(['UN-Nr.', 'Stoff']) }
    const tafelWith = (un: string): SymbolView => ({ id: 'g1', symbol: 'FW Gefahr Tafel', fields: { 'UN-Nr.': un, Stoff: 'Altöl' } })
    const { rerender } = render(<ContextPanel {...props} entity={tafelWith('')} />)
    const un = within(screen.getByText('UN-Nr.', { selector: '.kv-key-ro' }).closest<HTMLElement>('.field')!).getByRole('textbox')
    un.focus()
    rerender(<ContextPanel {...props} entity={tafelWith('1203')} />)
    fireEvent.blur(un)
    expect(onFields).toHaveBeenLastCalledWith(expect.objectContaining({ Stoff: 'Altöl' }))
  })

  // The panel does not follow the entity while somebody types in it: a commit wrote its old copy of
  // every other field over what another tablet had set meanwhile (backlog 23.12.2026)
  describe('two tablets edit different fields of one symbol', () => {
    const at = (fields: Record<string, string>): SymbolView => ({ id: 'g1', symbol: 'FW Einsatzleiter', fields })
    const panel = (before: Record<string, string>, meanwhile: Record<string, string>, keys = ['Von', 'Bis', 'Funktion']) => {
      const onFields = vi.fn()
      const props = { subject: 'symbol' as const, onPatch: writes({ onFields }).onPatch, onClose: vi.fn(), onDelete: vi.fn(), protectedKeys: new Set(keys) }
      const { rerender, unmount } = render(<ContextPanel {...props} entity={at(before)} />)
      const field = (value: string) => screen.getByDisplayValue(value)
      const store = () => rerender(<ContextPanel {...props} entity={at(onFields.mock.lastCall![0] as Record<string, string>)} />)
      return { onFields, unmount, store, type: (value: string, to: string, synced = meanwhile) => {
        const input = field(value)
        input.focus()
        fireEvent.change(input, { target: { value: to } })
        rerender(<ContextPanel {...props} entity={at(synced)} />)
        return input
      } }
    }

    it('keeps both values: the typed one, and what the other tablet set, added or removed', () => {
      const { onFields, type } = panel({ Von: 'a', Bis: 'b', Funktion: 'c', Alt: 'x' }, { Von: 'a', Bis: 'b2', Funktion: '', Neu: 'n' })
      fireEvent.blur(type('a', 'a2'))
      expect(onFields).toHaveBeenLastCalledWith({ Von: 'a2', Bis: 'b2', Funktion: '', Neu: 'n' })
      expect(screen.getByDisplayValue('b2')).toBeTruthy() // …and the panel shows it from then on
    })

    it('does so too when the panel goes without a blur', () => {
      const { onFields, type, unmount } = panel({ Von: 'a', Bis: 'b', Funktion: 'c' }, { Von: 'a', Bis: 'b2', Funktion: 'c' })
      type('a', 'a2')
      unmount()
      expect(onFields).toHaveBeenLastCalledWith({ Von: 'a2', Bis: 'b2', Funktion: 'c' })
    })

    // the bin under the finger must stay the bin of its row: the tap comes after the blur's commit
    it('a row the other tablet removed does not move another one under a tap', () => {
      const { onFields, type, store } = panel({ Von: 'a', Alt: 'x', Neu: 'n', Rest: 'r' }, { Von: 'a', Neu: 'n', Rest: 'r' }, ['Von'])
      const bin = screen.getAllByRole('button', { name: appConfig.copy.contextPanel.removeField })[1] // «Neu»
      fireEvent.blur(type('a', 'a2'))
      store()
      fireEvent.click(bin)
      expect(onFields).toHaveBeenLastCalledWith({ Von: 'a2', Rest: 'r' })
    })

    // two rows on one React key: one of them would not be drawn as itself
    it.each([
      ['a field of this panel', { Von: 'a', Alt: 'x' }],
      ['a field another tablet added', { Von: 'a' }],
    ])('%s, renamed here and its old name added there, are two rows', (_, before) => {
      const { onFields, type, store } = panel(before, { Von: 'a', Alt: 'x' }, ['Von'])
      fireEvent.blur(type('a', 'a2'))
      store()
      const name = screen.getByDisplayValue('Alt')
      name.focus()
      fireEvent.change(name, { target: { value: 'Neu' } })
      fireEvent.blur(name)
      store()
      const twice = vi.spyOn(console, 'error').mockImplementation(() => {})
      fireEvent.blur(type('x', 'x2', { Von: 'a2', Neu: 'x', Alt: 'other' }))
      const said = twice.mock.calls.map((c) => String(c[0]))
      twice.mockRestore()
      expect(onFields).toHaveBeenLastCalledWith({ Von: 'a2', Neu: 'x2', Alt: 'other' })
      expect(said).toEqual([])
    })

    it('the same field: the later write stands', () => {
      const { onFields, type } = panel({ Von: 'a', Bis: 'b', Funktion: 'c' }, { Von: 'other', Bis: 'b', Funktion: 'c' })
      fireEvent.blur(type('a', 'a2'))
      expect(onFields).toHaveBeenLastCalledWith({ Von: 'a2', Bis: 'b', Funktion: 'c' })
    })
  })

  // …nor fill it again, when the other tablet emptied that half (its ↶, say) and nobody touched the pair here
  it('a blur on an untouched UN-Nr. does not fill a Stoff the other tablet emptied', () => {
    const onFields = vi.fn()
    const props = { subject: 'symbol' as const, onPatch: writes({ onFields }).onPatch, onClose: vi.fn(), onDelete: vi.fn(), protectedKeys: new Set(['UN-Nr.', 'Stoff']) }
    const tafelWith = (stoff: string): SymbolView => ({ id: 'g1', symbol: 'FW Gefahr Tafel', fields: { 'UN-Nr.': '1203', Stoff: stoff } })
    const { rerender } = render(<ContextPanel {...props} entity={tafelWith('BENZIN oder OTTOKRAFTSTOFF')} />)
    const un = screen.getByDisplayValue('1203')
    un.focus()
    rerender(<ContextPanel {...props} entity={tafelWith('')} />)
    fireEvent.blur(un)
    expect(onFields).toHaveBeenLastCalledWith({ 'UN-Nr.': '1203', Stoff: '' })
  })

  // …and a pair the other tablet emptied does not take the UN-Nr. typed here with it
  it('a UN-Nr. typed while another tablet empties the pair stays, with its own Stoff', () => {
    const onFields = vi.fn()
    const props = { subject: 'symbol' as const, onPatch: writes({ onFields }).onPatch, onClose: vi.fn(), onDelete: vi.fn(), protectedKeys: new Set(['UN-Nr.', 'Stoff']) }
    const tafelWith = (un: string, stoff: string): SymbolView => ({ id: 'g1', symbol: 'FW Gefahr Tafel', fields: { 'UN-Nr.': un, Stoff: stoff } })
    const { rerender } = render(<ContextPanel {...props} entity={tafelWith('1203', 'BENZIN oder OTTOKRAFTSTOFF')} />)
    const un = screen.getByDisplayValue('1203')
    un.focus()
    fireEvent.change(un, { target: { value: '1233' } })
    rerender(<ContextPanel {...props} entity={tafelWith('', '')} />)
    fireEvent.blur(un)
    expect(onFields).toHaveBeenLastCalledWith({ 'UN-Nr.': '1233', Stoff: 'METHYLAMYLACETAT' })
  })

  // a symbol saved before the key gained its dot stores 'UN-Nr' — the panel absorbs it into
  // the canonical preset row (no duplicate) and the next commit writes it back renamed
  it('absorbs the legacy dotless UN-Nr key into the preset row', () => {
    const onFields = vi.fn()
    setup({ ...tafel({ 'UN-Nr': '1233' }), onFields })
    const keys = screen.getAllByText((_t, el) => el?.className === 'kv-key-ro').map((el) => el.textContent)
    expect(keys).toEqual(['UN-Nr.', 'Stoff'])
    const un = screen.getByDisplayValue('1233') as HTMLInputElement
    fireEvent.blur(un)
    expect(onFields).toHaveBeenCalledWith({ 'UN-Nr.': '1233', Stoff: 'METHYLAMYLACETAT' })
  })
})

/* The ADR readout explains its codes (Feldtest 07.09.: «keine Ahnung, was 6.1 heisst»), and
 * every ERG distance carries an «Absperrkreis übernehmen» button that turns it into a real one. */
describe('ContextPanel — ADR meanings and ERG «Absperrkreis übernehmen»', () => {
  const tafel = (fields: Record<string, string>) => ({
    entity: { id: 'g1', symbol: 'FW Gefahr Tafel', fields } as SymbolView,
    protectedKeys: new Set(['UN-Nr.', 'Stoff']),
  })

  // review round 7: the words first, the code in brackets behind them — «3 – Entzündbare …» read
  // as a code with a footnote, which is the wrong way round at 3am
  it('prints each code as its meaning with the code in brackets', () => {
    // UN 1230 (METHANOL): class 3, labels 3 + 6.1, packing group II
    setup(tafel({ 'UN-Nr.': '1230', Stoff: '' }))
    expect(screen.getAllByText(/Entzündbare flüssige Stoffe \(3\)/).length).toBeGreaterThan(0)
    expect(screen.getByText(/Giftige Stoffe \(6\.1\)/)).toBeTruthy()
    expect(screen.getByText(/mittlere Gefahr \(II\)/)).toBeTruthy()
  })

  // review round 7, owner: «move the bullet points of the Stoff to the very bottom» — the figures
  // (tiles) first, the Kemler reading last, above the source line
  it('puts the Stoff\'s bullet points after the figure tiles', () => {
    // UN 1203 (Benzin): Gefahrnummer 33 → two Kemler bullets, five figures
    setup(tafel({ 'UN-Nr.': '1203', Stoff: '' }))
    const section = document.querySelector('.un-haz')!
    const kids = [...section.children]
    const tiles = kids.findIndex((el) => el.classList.contains('un-haz-tiles'))
    const bullets = kids.findIndex((el) => el.classList.contains('un-haz-list'))
    const source = kids.findIndex((el) => el.classList.contains('un-erg-src'))
    expect(tiles).toBeGreaterThan(-1)
    expect(bullets).toBeGreaterThan(tiles)
    expect(source).toBeGreaterThan(bullets)
    // the Gefahrnummer keeps its bare number, the coded figures carry their words first
    expect(screen.getByText('33')).toBeTruthy()
  })

  it('«Absperrkreis übernehmen» hands the parsed distance to the surface', () => {
    const onAdoptRadius = vi.fn()
    // UN 1005 (Ammoniak): si 30 m / pd 0.1 km / pn 0.2 km
    setup({ ...tafel({ 'UN-Nr.': '1005', Stoff: '' }), erg: { onAdopt: onAdoptRadius } })
    const buttons = screen.getAllByRole('button', { name: appConfig.copy.contextPanel.ergAdopt })
    expect(buttons.length).toBe(3)
    // worded (button sweep SHEETS.6, 17.11.2026): it was an icon-only square
    expect(buttons[0].textContent).toBe(appConfig.copy.contextPanel.ergAdopt)
    fireEvent.click(buttons[0])
    expect(onAdoptRadius).toHaveBeenCalledWith(30)
    fireEvent.click(buttons[2])
    expect(onAdoptRadius).toHaveBeenCalledWith(200)
  })

  it('without the Karte\'s ERG door the rows stay plain (Plan side)', () => {
    setup(tafel({ 'UN-Nr.': '1005', Stoff: '' }))
    expect(screen.queryByRole('button', { name: appConfig.copy.contextPanel.ergAdopt })).toBeNull()
  })

  // the transcribed yellow pages drop the class-1 explosives (no id numbers in the source), so
  // the guide is synthesized from the printed rule: class 1 → 112, division 1.4 → 114
  // (Feldtest 08.09.: UN 0027 — Schwarzpulver — showed no ERG guide at all)
  it('synthesizes the ERG guide for class-1 explosives', () => {
    setup(tafel({ 'UN-Nr.': '0027', Stoff: '' })) // 1.1D
    expect(screen.getByText(appConfig.copy.contextPanel.ergGuide)).toBeTruthy()
    expect(screen.getByText('112')).toBeTruthy()
  })

  it('…and 114 for division 1.4', () => {
    setup(tafel({ 'UN-Nr.': '0012', Stoff: '' })) // PATRONEN FÜR HANDFEUERWAFFEN, 1.4S
    expect(screen.getByText('114')).toBeTruthy()
  })
})

/* The reverse door (Feldtest Manuel, 07.09.): on the Gas/Chemie hazard symbols the operator
 * knows the SUBSTANCE, not the number. The Stoff row is a search combobox — the station-common
 * list first, the full ADR table behind the search — and a committed Stoff resolves its UN-Nr.,
 * which is what lights the ADR readout and the Schutzabstand rings. */
describe('ContextPanel — Stoff → UN-Nr. (Gas/Chemie substance search)', () => {
  const chemie = (fields: Record<string, string>) => ({
    entity: { id: 'c1', symbol: 'FW Gefahr C', fields } as SymbolView,
    protectedKeys: new Set(['Stoff', 'UN-Nr.']),
  })
  const openStoff = () => fireEvent.click(screen.getByRole('button', { name: /^Stoff …/ }))

  it('a common substance is one pick away and fills its UN number', () => {
    const onFields = vi.fn()
    setup({ ...chemie({ Stoff: '', 'UN-Nr.': '' }), onFields })
    openStoff()
    fireEvent.click(screen.getByRole('button', { name: 'Salzsäure' }))
    expect(onFields).toHaveBeenCalledWith({ Stoff: 'Salzsäure', 'UN-Nr.': '1789' })
  })

  it('an official ADR name found through the search resolves by name', () => {
    const onFields = vi.fn()
    setup({ ...chemie({ Stoff: '', 'UN-Nr.': '' }), onFields })
    openStoff()
    fireEvent.change(screen.getByPlaceholderText(appConfig.copy.contextPanel.stoffSearch), { target: { value: 'Methylamylacetat' } })
    fireEvent.click(screen.getByRole('button', { name: 'METHYLAMYLACETAT' }))
    expect(onFields).toHaveBeenCalledWith({ Stoff: 'METHYLAMYLACETAT', 'UN-Nr.': '1233' })
  })

  it('an unknown substance stays as typed, the UN row honestly empty', () => {
    const onFields = vi.fn()
    setup({ ...chemie({ Stoff: '', 'UN-Nr.': '' }), onFields })
    openStoff()
    fireEvent.change(screen.getByPlaceholderText(appConfig.copy.contextPanel.stoffSearch), { target: { value: 'Wundermittel' } })
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.combo.useTyped.replace('{name}', 'Wundermittel') }))
    expect(onFields).toHaveBeenCalledWith({ Stoff: 'Wundermittel', 'UN-Nr.': '' })
  })

  /* Fill-only-if-empty left the plate lying twice over (Feldtest 08.09.): a new UN-Nr. kept the
   * previous Stoff standing, a newly picked Stoff kept the previous UN-Nr. — and the readout and
   * the rings follow the UN, so the mismatch was live on the Karte. Whichever of the pair the
   * commit touched pulls the other one along. */
  it('a newly picked Stoff replaces the standing UN-Nr.', () => {
    const onFields = vi.fn()
    setup({ ...chemie({ Stoff: 'Salzsäure', 'UN-Nr.': '1789' }), onFields })
    fireEvent.click(screen.getByRole('button', { name: /Salzsäure/ }))
    fireEvent.change(screen.getByPlaceholderText(appConfig.copy.contextPanel.stoffSearch), { target: { value: 'Methylamylacetat' } })
    fireEvent.click(screen.getByRole('button', { name: 'METHYLAMYLACETAT' }))
    expect(onFields).toHaveBeenCalledWith({ Stoff: 'METHYLAMYLACETAT', 'UN-Nr.': '1233' })
  })

  it('an unresolvable substance clears the standing UN-Nr. rather than leaving the old one', () => {
    const onFields = vi.fn()
    setup({ ...chemie({ Stoff: 'Salzsäure', 'UN-Nr.': '1789' }), onFields })
    fireEvent.click(screen.getByRole('button', { name: /Salzsäure/ }))
    fireEvent.change(screen.getByPlaceholderText(appConfig.copy.contextPanel.stoffSearch), { target: { value: 'Wundermittel' } })
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.combo.useTyped.replace('{name}', 'Wundermittel') }))
    expect(onFields).toHaveBeenCalledWith({ Stoff: 'Wundermittel', 'UN-Nr.': '' })
  })
})

// A NOTE is the surface that still types into `label` — its text IS its content. Every other
// symbol's header became read-only on 11.08., so this is where the live-edit path lives now.
describe('ContextPanel — live text editing on a note', () => {
  it('streams every keystroke live and finalises once on blur', () => {
    const onTitleLive = vi.fn(); const onTitle = vi.fn()
    setup({ entity: { id: 'n1', label: '' }, subject: 'note', onTitleLive, onTitle })
    const input = screen.getByDisplayValue('') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'A' } })
    fireEvent.change(input, { target: { value: 'An' } })
    expect(onTitleLive).toHaveBeenCalledTimes(2)
    expect(onTitleLive).toHaveBeenLastCalledWith('An')
    expect(onTitle).not.toHaveBeenCalled() // not committed mid-typing
    fireEvent.blur(input)
    expect(onTitle).toHaveBeenCalledTimes(1)
    expect(onTitle).toHaveBeenCalledWith('An')
  })
})

// The note's typing session ends with its FIELD, and only a local edit writes (Notiz Verlauf
// round, sweep 25.11.2026). `onDelete` gets an open typing to end itself (the surfaces end it
// without its Verlauf row, then remove).
describe('ContextPanel — the end of a note’s typing', () => {
  const note = (label: string) => ({ id: 'n1', label })
  const field = () => document.querySelector<HTMLTextAreaElement>('.ctx-note-input')!
  /** «Entfernen» – the panel draws its actions twice (inline and as the footer, by layout) */
  const removeButton = () => screen.getAllByRole('button', { name: appConfig.copy.remove })[0]
  const props = (label: string, over: Partial<React.ComponentProps<typeof ContextPanel>> = {}) => {
    const w = writes()
    return { ...w, panel: { entity: note(label), subject: 'note' as const, onPatch: w.onPatch, onClose: vi.fn(), onDelete: vi.fn(), ...over } }
  }

  // another device wrote the text while this field only had the focus: the blur writes nothing,
  // and the field shows that text from then on
  it('a focus and a blur with no keystroke write nothing, also after another device’s text', () => {
    const { panel, onTitle } = props('Alt')
    const { rerender } = render(<ContextPanel {...panel} />)
    field().focus()
    rerender(<ContextPanel {...panel} entity={note('Neu von Tablet 2')} />)
    fireEvent.blur(field())
    expect(onTitle).not.toHaveBeenCalled()
    expect(field().value).toBe('Neu von Tablet 2')
  })

  // the tactical lock swaps the field for its read-only text while the panel stays
  it('typed, then the field goes (read-only): the typing ends once, with its text', () => {
    const { panel, onTitle } = props('Alt')
    const { rerender } = render(<ContextPanel {...panel} />)
    fireEvent.change(field(), { target: { value: 'Wasser ab 14:20' } })
    rerender(<ContextPanel {...panel} readOnly />)
    expect(field()).toBeNull()
    expect(onTitle.mock.calls).toEqual([['Wasser ab 14:20']])
  })

  it('«Entfernen» hands an open typing to onDelete: no commit before it, none after', () => {
    const { panel, onTitle } = props('Alt')
    const { unmount } = render(<ContextPanel {...panel} />)
    fireEvent.change(field(), { target: { value: 'Wasser ab 14:20' } })
    fireEvent.click(removeButton())
    unmount()
    expect(panel.onDelete).toHaveBeenCalledTimes(1)
    expect(onTitle).not.toHaveBeenCalled()
  })

  // a mouse press moves the focus unless its default is prevented – and the blur would end the
  // typing as an act of its own before the removal; a tap keeps the caret anyway
  it('a mouse press on «Entfernen» keeps the focus in the text field', () => {
    const { panel } = props('Alt')
    render(<ContextPanel {...panel} />)
    const press = createEvent.mouseDown(removeButton())
    fireEvent(removeButton(), press)
    expect(press.defaultPrevented).toBe(true)
  })
})

// Details are stored as a key→value map, so two rows sharing a Bezeichnung collapse into one
// (last wins). The panel doesn't block or rename — it just says so on the later row.
describe('ContextPanel — duplicate custom field names', () => {
  const hint = (key: string) =>
    screen.queryByText(`«${key}» gibt es schon – nur der letzte Wert bleibt erhalten.`)

  it('stays quiet while every Bezeichnung is unique', () => {
    setup({ entity: { id: 's1', symbol: 'VKF Feuer', fields: { Test: 'a', 'Test 2': 'b' } } })
    expect(hint('Test')).toBeNull()
    expect(hint('Test 2')).toBeNull()
  })

  it('flags the SECOND row once a key is typed twice, and clears once it is made unique', () => {
    setup({ entity: { id: 's1', symbol: 'VKF Feuer', fields: { Test: 'a', Andere: 'b' } } })
    const key2 = screen.getByDisplayValue('Andere') as HTMLInputElement
    fireEvent.change(key2, { target: { value: 'Test' } })
    expect(hint('Test')).not.toBeNull()
    // exactly one warning — the first occurrence keeps its plain row
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    fireEvent.change(key2, { target: { value: 'Test 3' } })
    expect(hint('Test')).toBeNull()
  })

  it('warns but still commits — nothing is blocked or silently renamed', () => {
    const onFields = vi.fn()
    setup({ entity: { id: 's1', symbol: 'VKF Feuer', fields: { Test: 'a', Andere: 'b' } }, onFields })
    const key2 = screen.getByDisplayValue('Andere') as HTMLInputElement
    fireEvent.change(key2, { target: { value: 'Test' } })
    fireEvent.blur(key2)
    expect(onFields).toHaveBeenCalledWith({ Test: 'b' })
  })
})

// The Einsatzleiter glyph carries the two halves of ONE job. «Name» beside «Stv.» named the value
// on one row and the job on the other, and a handover meant clearing both dropdowns and finding
// both names again — at the one moment nobody has thirty seconds.
describe('ContextPanel — the Einsatzleiter pair', () => {
  const el = (fields: Record<string, string>) => ({
    entity: { id: 's1', symbol: 'VKF Einsatzleiter', fields },
    protectedKeys: new Set(['Name', 'Stv.']),
    fieldOptions: { Name: ['Widmer Céline', 'Müller Hans'], 'Stv.': ['Widmer Céline', 'Müller Hans'] },
  })
  const SWAP = appConfig.copy.contextPanel.swapEl

  it('labels the rows by the JOB, not by «Name»', () => {
    setup(el({ Name: 'Widmer Céline', 'Stv.': 'Müller Hans' }))
    expect(screen.getByText('EL')).toBeTruthy()
    expect(screen.getByText('Stv. EL')).toBeTruthy()
    expect(screen.queryByText('Name')).toBeNull()
  })

  it('hands the Einsatz over in one tap — both fields, one commit', () => {
    const onFields = vi.fn()
    setup({ ...el({ Name: 'Widmer Céline', 'Stv.': 'Müller Hans' }), onFields })
    fireEvent.click(screen.getByRole('button', { name: SWAP }))
    expect(onFields).toHaveBeenCalledTimes(1)
    expect(onFields).toHaveBeenCalledWith({ Name: 'Müller Hans', 'Stv.': 'Widmer Céline' })
  })

  // rare-user r2 F17 (17.11.2026): the handover is its own worded line, not a tile beside the EL name
  it('puts «Führung übergeben» under the names, not inside the EL row', () => {
    setup(el({ Name: 'Widmer Céline', 'Stv.': 'Müller Hans' }))
    const swap = screen.getByRole('button', { name: SWAP })
    expect(swap.textContent).toBe(SWAP)
    expect(swap.closest('.field')).toBeNull()
  })

  it('works with only one of the two filled — that is a handover to nobody yet', () => {
    const onFields = vi.fn()
    setup({ ...el({ Name: 'Widmer Céline', 'Stv.': '' }), onFields })
    fireEvent.click(screen.getByRole('button', { name: SWAP }))
    expect(onFields).toHaveBeenCalledWith({ Name: '', 'Stv.': 'Widmer Céline' })
  })

  it('offers nothing to swap while both are empty', () => {
    setup(el({ Name: '', 'Stv.': '' }))
    expect(screen.queryByRole('button', { name: SWAP })).toBeNull()
  })

  it('leaves every other symbol alone', () => {
    setup({
      entity: { id: 's1', symbol: 'VKF Fahrzeug', fields: { Fahrer: 'Müller Hans' } },
      protectedKeys: new Set(['Fahrer']),
      fieldOptions: { Fahrer: ['Müller Hans'] },
    })
    expect(screen.getByText('Fahrer')).toBeTruthy()
    expect(screen.queryByRole('button', { name: SWAP })).toBeNull()
  })
})

// D-06: a Georeferenz twin's plaque is read-only because its KIND has no editor on this surface,
// not because the object is protected — and its original's own panel offers Löschen.
describe('ContextPanel — Löschen on an otherwise read-only panel', () => {
  // rendered twice on purpose (pinned footer + the phone's inline copy); CSS shows exactly one
  const del = () => screen.queryAllByRole('button', { name: appConfig.copy.remove })

  it('is hidden on a read-only panel, as it always was', () => {
    setup({ readOnly: true })
    expect(del()).toHaveLength(0)
  })

  it('…and back when the caller says so, without unlocking anything else', () => {
    const props = setup({ readOnly: true, allowDelete: true })
    fireEvent.click(del()[0])
    expect(props.onDelete).toHaveBeenCalled()
    // the fields stay read-only: `allowDelete` is about ONE button, not about the panel
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})

// A just-placed Notiz opens with the caret in its text field — and on a phone the sheet has to be
// FULL for that field to be above the iOS keyboard (05.09.). `.sheet-full` rides on the panel's
// own `.ctx` root (SheetGrip · CtxShell), which is the element the sheet height hangs off and the
// one the grip's tap toggles. `subject="note"` is what makes this panel a note editor.
describe('ContextPanel — a placed Notiz opens the sheet full', () => {
  const note = (autoFocusNote: boolean) => {
    render(
      <ContextPanel entity={{ id: 'n1', label: '' }} subject="note" onPatch={vi.fn()} onClose={vi.fn()}
        onDelete={vi.fn()} autoFocusNote={autoFocusNote} />,
    )
    return document.querySelector('.ctx')!
  }

  it('expands the sheet and puts the caret in the note text', () => {
    const ctx = note(true)
    expect(ctx.classList.contains('sheet-full')).toBe(true)
    expect(document.activeElement).toBe(screen.getByPlaceholderText(appConfig.copy.whiteboard.textPlaceholder))
  })

  it('leaves a sheet reopened on an existing Notiz at whatever height it had', () => {
    const ctx = note(false)
    expect(ctx.classList.contains('sheet-full')).toBe(false)
  })
})

describe('ContextPanel — Notizen survive every way the sheet can close', () => {
  const notesBox = () =>
    screen.getByPlaceholderText(appConfig.copy.contextPanel.notesPlaceholder) as HTMLTextAreaElement

  // Regression (Feldtest 07.09.): the field committed only on BLUR, and a swipe-dismiss /
  // slot swap unmounts the focused textarea without one — the typed Notiz died with the sheet.
  it('commits a draft on unmount, when no blur ever fired', () => {
    const onNotes = vi.fn()
    const { unmount } = render(
      <ContextPanel entity={{ id: 's1', symbol: 'VKF Feuer', label: 'Brand' }} onClose={vi.fn()}
        subject="symbol" onPatch={writes({ onNotes }).onPatch} onDelete={vi.fn()} />,
    )
    fireEvent.change(notesBox(), { target: { value: 'EG stark verraucht' } })
    unmount()
    expect(onNotes).toHaveBeenCalledExactlyOnceWith('EG stark verraucht')
  })

  it('does not commit twice when blur already wrote the value (the ordinary close)', () => {
    const onNotes = vi.fn()
    const { unmount } = render(
      <ContextPanel entity={{ id: 's1', symbol: 'VKF Feuer', label: 'Brand' }} onClose={vi.fn()}
        subject="symbol" onPatch={writes({ onNotes }).onPatch} onDelete={vi.fn()} />,
    )
    fireEvent.change(notesBox(), { target: { value: 'EG stark verraucht' } })
    fireEvent.blur(notesBox())
    unmount()
    expect(onNotes).toHaveBeenCalledExactlyOnceWith('EG stark verraucht')
  })

  it('writes nothing on unmount when nothing was typed', () => {
    const onNotes = vi.fn()
    const { unmount } = render(
      <ContextPanel entity={{ id: 's1', symbol: 'VKF Feuer', label: 'Brand', notes: 'alt' }} onClose={vi.fn()}
        subject="symbol" onPatch={writes({ onNotes }).onPatch} onDelete={vi.fn()} />,
    )
    unmount()
    expect(onNotes).not.toHaveBeenCalled()
  })
})

// The same hole on the detail fields (27.10.): a Messpunkt reading typed, then a tap on the Karte
// deselected the point – the panel unmounted with the caret still in the field and the value was gone.
describe('ContextPanel — a typed field survives the panel closing', () => {
  const coBox = () => screen.getByText('CO').parentElement?.querySelector('input') as HTMLInputElement
  const mount = (onFields = vi.fn()) => ({
    onFields,
    ...render(
      <ContextPanel entity={{ id: 'm1', symbol: 'FW Messpunkt', label: '' }} onClose={vi.fn()}
        subject="symbol" onPatch={writes({ onFields }).onPatch} onDelete={vi.fn()}
        protectedKeys={new Set(['Raum', 'CO', 'Ex', 'O₂', 'H₂S'])} />,
    ),
  })

  it('commits a typed reading on unmount, when no blur ever fired', () => {
    const { onFields, unmount } = mount()
    fireEvent.change(coBox(), { target: { value: '34' } })
    unmount()
    expect(onFields).toHaveBeenCalledOnce()
    expect(onFields.mock.calls[0][0]).toMatchObject({ CO: '34' })
  })

  it('does not commit twice after an ordinary blur', () => {
    const { onFields, unmount } = mount()
    fireEvent.change(coBox(), { target: { value: '34' } })
    fireEvent.blur(coBox())
    unmount()
    expect(onFields).toHaveBeenCalledOnce()
  })

  it('writes nothing on unmount when nothing was typed', () => {
    const { onFields, unmount } = mount()
    unmount()
    expect(onFields).not.toHaveBeenCalled()
  })
})

// Owner picks 3B / 4A (10.11.2026): a measured field takes a number only, «über Messbereich» is a
// tick beside it, and «Gleich gemessen» hands the surface a Nachmessung of the values as they stand.
// The tick is a bare box named per gas; its words stand once, above the column (review 10.11.2026).
describe('ContextPanel — a Messpunkt\'s measured fields', () => {
  const C = appConfig.copy.contextPanel
  const coBox = () => screen.getByRole('textbox', { name: 'CO' }) as HTMLInputElement
  const coTick = () => within(coBox().parentElement as HTMLElement).getByRole('checkbox', { name: `CO: ${C.readingOver}` })
  const mount = (fields: Record<string, string> = {}, extra: { onReadingAgain?: () => void } = {}) => {
    const onFields = vi.fn()
    render(
      <ContextPanel entity={{ id: 'm1', symbol: 'FW Messpunkt', label: '', fields }} onClose={vi.fn()}
        subject="symbol" onPatch={writes({ onFields }).onPatch} onDelete={vi.fn()} {...extra}
        protectedKeys={new Set(['Raum', 'CO', 'Ex', 'O₂', 'H₂S'])} />,
    )
    return onFields
  }

  it('takes digits only – «OL» and «>100» cannot be typed, «999» and «20,9» can', () => {
    mount()
    expect(coBox().inputMode).toBe('decimal')
    fireEvent.change(coBox(), { target: { value: 'OL' } })
    expect(coBox().value).toBe('')
    fireEvent.change(coBox(), { target: { value: '>100' } })
    expect(coBox().value).toBe('100')
    fireEvent.change(coBox(), { target: { value: '20,9' } })
    expect(coBox().value).toBe('20,9')
  })

  it('the tick commits the value as over range at once, and un-ticking gives the number back', () => {
    const onFields = mount({ CO: '100' })
    fireEvent.click(coTick())
    expect(onFields).toHaveBeenLastCalledWith(expect.objectContaining({ CO: '>100' }))
    expect(coTick().getAttribute('aria-checked')).toBe('true')
    expect(coBox().value).toBe('100') // the box keeps the number, the tick carries the «>»
    fireEvent.click(coTick())
    expect(onFields).toHaveBeenLastCalledWith(expect.objectContaining({ CO: '100' }))
  })

  it('every gas has a bare tick named for it, and the words stand once above the column', () => {
    mount()
    const ticks = screen.getAllByRole('checkbox')
    expect(ticks.map((t) => t.getAttribute('aria-label'))).toEqual(['CO', 'Ex', 'O₂', 'H₂S'].map((g) => `${g}: ${C.readingOver}`))
    for (const t of ticks) expect(t.textContent).toBe('')
    expect(screen.getAllByText(C.readingOver)).toHaveLength(1)
  })

  it('shows what an older record typed: «OL» ticked, «ca. 60» kept and called unreadable', () => {
    mount({ CO: 'OL', Ex: 'ca. 60' })
    expect(coTick().getAttribute('aria-checked')).toBe('true')
    expect(coBox().value).toBe('')
    expect((screen.getByRole('textbox', { name: 'Ex' }) as HTMLInputElement).value).toBe('ca. 60')
    expect(screen.getAllByText(C.readingUnreadable)).toHaveLength(1)
  })

  it('offers «Gleich gemessen» once a value stands, and hands the tap to the surface', () => {
    const onReadingAgain = vi.fn()
    mount({ CO: '0' }, { onReadingAgain })
    fireEvent.click(screen.getByRole('button', { name: C.readingAgain }))
    expect(onReadingAgain).toHaveBeenCalledOnce()
  })

  it('offers no «Gleich gemessen» before the first value', () => {
    mount({}, { onReadingAgain: vi.fn() })
    expect(screen.queryByRole('button', { name: C.readingAgain })).toBeNull()
  })
})

/**
 * Angedockte Trupps am HOST (15.09.2026) — the bond read from the symbol's side. It mirrors the
 * «Leitung 2 · Trupp 4 — Lösen» slot on the marker's own bar: a row names BOTH sides before its
 * «Lösen» separates them, and several docked crews get a row each.
 */
describe('ContextPanel — the Trupps docked onto this symbol', () => {
  const az = appConfig.copy.atemschutz
  const row = (who: string) => az.dockLabel.replace('{who}', who).replace('{host}', 'Hydrant')

  it('states each bond in words and offers «Lösen» per row', () => {
    const release = vi.fn()
    setup({
      entity: { id: 'h1', symbol: 'VKF Feuer', label: 'Hydrant' },
      dockedTeams: [
        { id: 'e1', label: row('Trupp 4'), onRelease: release },
        { id: 'e2', label: row('Trupp 2'), onRelease: vi.fn() },
      ],
    })
    expect(screen.getByText(az.dockedTeams)).toBeTruthy()
    expect(screen.getByText(row('Trupp 4'))).toBeTruthy()
    expect(screen.getByText(row('Trupp 2'))).toBeTruthy()
    expect(screen.getAllByText(appConfig.copy.contextPanel.dockedRelease)).toHaveLength(2)
    // the name only states the bond; «Lösen» at the row's end is the framed button that cuts it
    // (button sweep SHEETS.3) – a tap on the name to read it no longer lets go
    fireEvent.click(screen.getByText(row('Trupp 4')))
    expect(release).not.toHaveBeenCalled()
    const cut = screen.getByRole('button', { name: `${appConfig.copy.contextPanel.dockedRelease}: ${row('Trupp 4')}` })
    expect(cut.classList.contains('danger')).toBe(false)
    fireEvent.click(cut)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('a locked surface states the bond without a door out of it', () => {
    setup({
      entity: { id: 'h1', symbol: 'VKF Feuer', label: 'Hydrant' },
      dockedTeams: [{ id: 'e1', label: row('Trupp 4') }],
    })
    expect(screen.getByText(row('Trupp 4'))).toBeTruthy()
    expect(screen.queryByText(appConfig.copy.contextPanel.dockedRelease)).toBeNull()
  })

  it('draws no section at all when nothing is docked', () => {
    setup({ entity: { id: 'h1', symbol: 'VKF Feuer', label: 'Hydrant' } })
    expect(screen.queryByText(az.dockedTeams)).toBeNull()
  })
})

// «Gelöscht / erledigt» (review item 21b, 24.09.2026): the row the Übung's EG Feuer needed instead
// of «Löschen». ONE panel for both surfaces, so these hold on the Karte and the Plan alike.
describe('ContextPanel — «Gelöscht / erledigt»', () => {
  const O = appConfig.copy.objectDone
  const AT = '2026-09-23T18:40:00.000Z'

  // owner pick UX journeys M·6 (25.11.2026): a «Zustand» row like «Beschriftung», not a foot tile —
  // the tile «Erledigt» read like «close the panel». The foot is [Zentrieren · Entfernen].
  it('offers «Zustand [Brennt | Gelöscht]» on a Feuer — a row, not a foot tile; the foot is [Zentrieren · Entfernen]', () => {
    const p = setup({ onDone: vi.fn(), onCenter: vi.fn(), entity: { id: 's1', symbol: 'VKF Feuer', label: 'Brand' } })
    const row = screen.getAllByRole('group', { name: O.stateLabel })[0]
    expect(row.closest('.ctx-actions')).toBeNull()
    expect(within(row).getByRole('button', { name: O.stateActive.fire, pressed: true })).toBeTruthy()
    // the second half carries its hold sentence (audit A1), never a `title` a tablet cannot show
    const out = within(row).getByRole('button', { name: fillTemplate(O.stateDoneHint, { word: O.word.fire.title }) })
    expect(out.textContent).toBe(O.word.fire.title)
    expect(out.hasAttribute('data-holdexplain')).toBe(true)
    const foot = document.querySelector('.ctx > .ctx-actions')!
    expect([...foot.querySelectorAll('button')].map((b) => b.textContent))
      .toEqual([appConfig.copy.contextPanel.center, appConfig.copy.remove])
    // the pressed half again is no act
    fireEvent.click(within(row).getByRole('button', { name: O.stateActive.fire }))
    expect(p.onDone).not.toHaveBeenCalled()
    fireEvent.click(out)
    expect(p.onDone).toHaveBeenCalledWith(true)
    const bin = screen.getAllByRole('button', { name: `${appConfig.copy.remove} – ${O.removeHint}` })[0]
    expect(bin.classList.contains('danger')).toBe(true)
  })

  it('set, the row stands on «Gelöscht» and its first half takes it back; the header says when; any other symbol is «Aktiv | Erledigt»', () => {
    const p = setup({ onDone: vi.fn(), onCenter: vi.fn(), entity: { id: 's1', symbol: 'VKF Feuer', label: 'Brand', subtitle: 'Schadenlage', done: { at: AT } } })
    const row = screen.getAllByRole('group', { name: O.stateLabel })[0]
    expect(within(row).getByRole('button', { pressed: true }).textContent).toBe(O.word.fire.title)
    expect(document.querySelector('.ctx-head p')?.textContent).toMatch(new RegExp(`^Schadenlage · ${O.word.fire.inline} \\d\\d:\\d\\d$`))
    fireEvent.click(within(row).getByRole('button', { name: O.stateActive.fire }))
    expect(p.onDone).toHaveBeenCalledWith(false)
    cleanup()
    setup({ onDone: vi.fn(), entity: { id: 's2', symbol: 'VKF Rettungen' } })
    const other = screen.getAllByRole('group', { name: O.stateLabel })[0]
    expect([...other.querySelectorAll('button')].map((b) => b.textContent)).toEqual([O.stateActive.other, O.word.other.title])
  })

  it('a read-only panel states it and offers nothing; a surface that does not wire it has no row, and its delete is «Entfernen» too', () => {
    setup({ readOnly: true, onDone: vi.fn(), entity: { id: 's1', symbol: 'VKF Rettungen', done: { at: AT } } })
    expect(screen.getByText(new RegExp(`^${O.word.other.inline} \\d\\d:\\d\\d$`))).toBeTruthy()
    expect(screen.queryByRole('group', { name: O.stateLabel })).toBeNull()
    cleanup()
    setup()
    expect(screen.queryByRole('group', { name: O.stateLabel })).toBeNull()
    expect(screen.getAllByRole('button', { name: appConfig.copy.remove }).length).toBeGreaterThan(0)
  })
})

// owner pick 28 (17.11.2026): the free field's ✕ is one ↶ step (the fields write), so no toast doubles it
describe('ContextPanel – removing a free field', () => {
  it('writes the fields without the row, and raises no toast', async () => {
    const { Overlays } = await import('../lib/ui')
    render(<Overlays />)
    const onFields = vi.fn()
    setup({ entity: { id: 's1', symbol: 'VKF Feuer', label: 'Brand', fields: { Funk: 'K2' } }, onFields })
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.contextPanel.removeField }))
    expect(onFields).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.toast')).toBeNull()
  })
})

// UX pattern sweep 29.11.2026: a ✕ only ever empties – the row goes by the quiet row-end bin, and a
// typed value has THE field ✕ that empties it (one commit, like leaving the field)
describe('ContextPanel – a typed row', () => {
  it('empties its value with the field ✕ and removes the row with the bin', () => {
    const onFields = vi.fn()
    setup({ entity: { id: 's1', symbol: 'VKF Feuer', label: 'Brand', fields: { Funk: 'K2' } }, onFields })
    const row = screen.getByDisplayValue('K2').closest('.kv-row') as HTMLElement
    expect(within(row).getByRole('button', { name: appConfig.copy.contextPanel.removeField }).querySelector('use')?.getAttribute('href')).toBe('#trash')
    fireEvent.click(within(row).getByRole('button', { name: appConfig.copy.clear }))
    expect(onFields).toHaveBeenCalledExactlyOnceWith({ Funk: '' })
  })

  it('a count still holding free text («2 Katzen») commits once when emptied, focused or not – the stepper takes the row', () => {
    for (const focus of [false, true]) {
      const onFields = vi.fn()
      setup({ entity: { id: 's1', symbol: 'VKF Rettungen', fields: { 'Anzahl Tiere': '2 Katzen' } }, onFields })
      const input = screen.getByDisplayValue('2 Katzen')
      if (focus) input.focus()
      fireEvent.click(within(input.closest('.ci') as HTMLElement).getByRole('button', { name: appConfig.copy.clear }))
      expect(onFields).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ 'Anzahl Tiere': '' }))
      cleanup()
    }
  })
})
