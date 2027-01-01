// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubMatchMedia } from '../test/dom.test-utils'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AnwesenheitView } from './AnwesenheitView'
import { appConfig } from '../config/appConfig'
import { setWorkspaceCacheOwner } from '../lib/api/workspaceCacheOwner'
import { applyLocale } from '../config/copy'
import { fillTemplate, hhmm } from '../lib/format'
import type { AttendanceState, Person } from '../types'
import { PHONE_QUERY } from '../lib/useIsPhone'

afterEach(cleanup)
/** the surface asks whether it is on a phone (useIsPhone) */
let phone = false
beforeAll(() => {
  stubMatchMedia((q) => phone && q === PHONE_QUERY)
})

const people: Person[] = [{ id: 'p1', displayName: 'Meier Anna', active: true, updatedAt: 't' }]
const noop = () => {}
const mount = (over: Partial<Parameters<typeof AnwesenheitView>[0]> = {}) => {
  const props = {
    people, attendance: {} as AttendanceState, canEdit: true, loading: false, error: false,
    blockedIds: new Set<string>(), truppOfPerson: new Map<string, string>(), onMarkPresent: noop, onMarkLeft: noop, onClear: noop,
    onJumpToTrupp: noop, onReload: vi.fn(),
    ...over,
  }
  render(<AnwesenheitView {...props} />)
  return props
}

describe('the roster refreshes itself, so the header carries no refresh button', () => {
  it('shows nothing while the roster is fine', () => {
    mount()
    // «Aktualisieren» said the wrong thing twice: attendance follows live and never needed it, and
    // the roster it really refreshed only moves when an admin syncs Divera — which usePersonnel
    // now picks up in the background.
    expect(screen.queryByRole('button', { name: appConfig.copy.anwesenheit.reload })).toBeNull()
  })

  it('offers a retry once a fetch has actually failed', () => {
    const props = mount({ error: true })
    const retry = screen.getByRole('button', { name: appConfig.copy.anwesenheit.reload })
    expect(retry.textContent).toContain(appConfig.copy.anwesenheit.retry)
    fireEvent.click(retry)
    expect(props.onReload).toHaveBeenCalled()
  })

  it('says it is working while the retry is in flight, and cannot be pressed twice', () => {
    mount({ error: true, loading: true })
    const retry = screen.getByRole('button', { name: appConfig.copy.anwesenheit.reload })
    expect(retry.textContent).toContain(appConfig.copy.anwesenheit.loading)
    expect(retry.hasAttribute('disabled')).toBe(true)
  })
})

// A guest is not on the Mannschaftsliste — they exist only as an attendance entry, synthesised
// into a row. The clock button looked its person up in the ROSTER, so for a guest it found
// nobody and the sheet silently did not open. That sheet is also the only place «Person
// entfernen» lives (the row's tap deliberately refuses to cycle a guest back to «frei», because
// that tap would delete the only record they were ever here) — so a guest could be added and
// then never removed, with both routes out failing quietly.
describe('a guest can be opened and removed like anybody else', () => {
  const A = appConfig.copy.anwesenheit
  const withGuest: AttendanceState = {
    g1: { status: 'present', displayNameSnapshot: 'Muster Felix', intervals: [{ from: '2026-08-07T10:00:00.000Z' }] },
  } as unknown as AttendanceState

  it('opens the Zeiten sheet for a guest', () => {
    mount({ attendance: withGuest })
    const clock = screen.getByRole('button', { name: A.openBlocks.replace('{name}', 'Muster Felix') })
    fireEvent.click(clock)
    expect(screen.getByRole('button', { name: new RegExp(A.removeGuest) })).toBeTruthy()
  })

  it('cuts a block to whole minutes, as the Rapport counts it', () => {
    mount({ attendance: { g1: { ...withGuest.g1, status: 'left', intervals: [{ from: '2026-08-07T10:00:00.000Z', to: '2026-08-07T10:35:30.000Z' }] } } as AttendanceState })
    fireEvent.click(screen.getByRole('button', { name: A.openBlocks.replace('{name}', 'Muster Felix') }))
    expect(screen.getByText('35 min')).toBeTruthy()
  })

  it('removes the guest through it', () => {
    const onClear = vi.fn()
    mount({ attendance: withGuest, onClear })
    fireEvent.click(screen.getByRole('button', { name: A.openBlocks.replace('{name}', 'Muster Felix') }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(A.removeGuest) }))
    expect(onClear).toHaveBeenCalledWith(expect.objectContaining({ id: 'g1', guest: true }))
  })
})

/* The search field is also the entry for somebody who is not on the Mannschaftsliste (11.09.):
 * the «+» and its dialog are gone, so a typed name that the roster cannot answer is offered as the
 * last row of the list. What has to hold is that the name lands ONCE, exactly as typed — the
 * dialog it replaced committed on a button, this commits on a row that carries the query itself. */
describe('the search field records somebody who is not on the Mannschaftsliste', () => {
  const A = appConfig.copy.anwesenheit
  const offer = (name: string) => new RegExp(A.addGuest.replace('{name}', name))
  const search = () => screen.getByPlaceholderText(A.searchPlaceholder)

  it('offers nothing until a name is typed', () => {
    mount({ onAddGuest: vi.fn() })
    expect(screen.queryByRole('button', { name: /als Gast|as a guest/ })).toBeNull()
  })

  it('takes the typed name as a guest exactly once, and clears the search', () => {
    const onAddGuest = vi.fn()
    mount({ onAddGuest })
    fireEvent.change(search(), { target: { value: 'Muster Felix' } })
    fireEvent.click(screen.getByRole('button', { name: offer('Muster Felix') }))
    expect(onAddGuest).toHaveBeenCalledTimes(1)
    expect(onAddGuest).toHaveBeenCalledWith('Muster Felix')
    expect((search() as HTMLInputElement).value).toBe('')
  })

  it('does not offer a name that is already standing in the list', () => {
    mount({ onAddGuest: vi.fn() })
    fireEvent.change(search(), { target: { value: 'Meier Anna' } })
    expect(screen.getByRole('button', { name: /Meier Anna/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: offer('Meier Anna') })).toBeNull()
  })

  it('stays a plain search for a session that may not write', () => {
    mount({ canEdit: false })
    fireEvent.change(search(), { target: { value: 'Muster Felix' } })
    expect(screen.queryByRole('button', { name: offer('Muster Felix') })).toBeNull()
    expect(screen.getByText(fillTemplate(appConfig.copy.noHits, { q: 'Muster Felix' }))).toBeTruthy()
  })
})

/* An empty Mannschaftsliste (a fresh tablet offline, a roster import that has not run yet) used to
 * hide the whole surface: «28 anwesend» in the head over «Noch kein Personal erfasst.», no list, no
 * search – so that device could neither see who was here nor record anybody (sweep F.1, 23.10.2026). */
describe('an empty roster still shows who is recorded and lets a name be entered', () => {
  const A = appConfig.copy.anwesenheit
  const recorded: AttendanceState = {
    g1: { status: 'present', displayNameSnapshot: 'Muster Felix', intervals: [{ from: '2026-08-07T10:00:00.000Z' }] },
  } as unknown as AttendanceState
  const retry = () => screen.queryByRole('button', { name: new RegExp(A.retry) })

  it('lists the attendance entries and keeps the search', () => {
    mount({ people: [], attendance: recorded, onAddGuest: vi.fn() })
    expect(screen.getByText('Muster Felix')).toBeTruthy()
    expect(screen.queryByText(A.emptyTitle)).toBeNull()
    expect(screen.getByPlaceholderText(A.searchPlaceholder)).toBeTruthy()
  })

  it('with nobody at all: teaches, keeps the Gast entry, and offers no retry without an error', () => {
    const onAddGuest = vi.fn()
    mount({ people: [], onAddGuest })
    expect(screen.getByText(A.emptyTitle)).toBeTruthy()
    expect(retry()).toBeNull()
    fireEvent.change(screen.getByPlaceholderText(A.searchPlaceholder), { target: { value: 'Muster Felix' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(A.addGuest.replace('{name}', 'Muster Felix')) }))
    expect(onAddGuest).toHaveBeenCalledWith('Muster Felix')
  })

  it('offers the retry when the roster fetch actually failed', () => {
    mount({ people: [], error: true })
    expect(screen.getByText(A.loadFailedTitle)).toBeTruthy()
    expect(retry()).toBeTruthy()
  })
})

/* Owner, 23.10.2026: people are found by typing one name after another, not by scrolling – so a
 * status set from a search hands the field back empty and focused for the next name. */
describe('a status set from the search clears it for the next name', () => {
  const A = appConfig.copy.anwesenheit
  const crew: Person[] = [...people, { id: 'p2', displayName: 'Studer Corinne', active: true, updatedAt: 't' }]
  const search = () => screen.getByPlaceholderText(A.searchPlaceholder) as HTMLInputElement

  it('empties and focuses the field after the tap, and the whole list is back', () => {
    const onMarkPresent = vi.fn()
    mount({ people: crew, onMarkPresent })
    fireEvent.change(search(), { target: { value: 'meier' } })
    expect(screen.queryByText('Studer Corinne')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Meier Anna/ }))
    expect(onMarkPresent).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }))
    expect(search().value).toBe('')
    expect(document.activeElement).toBe(search())
    expect(screen.getByText('Studer Corinne')).toBeTruthy()
  })

  it('leaves the focus alone when nothing was typed', () => {
    mount({ people: crew })
    fireEvent.click(screen.getByRole('button', { name: /Meier Anna/ }))
    expect(document.activeElement).not.toBe(search())
  })

  it('hands the field back after a Gast is recorded from it, too', () => {
    mount({ onAddGuest: vi.fn() })
    fireEvent.change(search(), { target: { value: 'Muster Felix' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(A.addGuest.replace('{name}', 'Muster Felix')) }))
    expect(search().value).toBe('')
    expect(document.activeElement).toBe(search())
  })
})

// The print-dialog line («24 Personen · 1 Schicht · Stand 13:13», PaperSheet's `sheetContent(Bands)`)
// used to interpolate a bare count, so «1 Schichten»/«1 Personen» printed on paper. Both counts now
// inflect on their own (`zeitplan.peopleCount`/`bandsCount`, same function-per-count idiom as
// `intake.objectPlans`) before they are dropped into the template — this pins the singular AND the
// composed sentence PaperSheet actually renders, in German and in one overlay locale.
describe('the Zeitplan print sheet inflects its two counts correctly', () => {
  afterEach(() => applyLocale('de-CH'))

  it('says «1 Person» / «1 Schicht», not the bare number, in German', () => {
    const Z = appConfig.copy.zeitplan
    expect(Z.peopleCount(1)).toBe('1 Person')
    expect(Z.peopleCount(2)).toBe('2 Personen')
    expect(Z.bandsCount(1)).toBe('1 Schicht')
    expect(Z.bandsCount(2)).toBe('2 Schichten')
  })

  it('composes the Schichtplan sheet line the way PaperSheet does', () => {
    const Z = appConfig.copy.zeitplan
    expect(fillTemplate(Z.sheetContentBands, { people: Z.peopleCount(24), bands: Z.bandsCount(1), t: '13:13' }))
      .toBe('24 Personen · 1 Schicht · Stand 13:13')
    expect(fillTemplate(Z.sheetContentBands, { people: Z.peopleCount(1), bands: Z.bandsCount(1), t: '13:13' }))
      .toBe('1 Person · 1 Schicht · Stand 13:13')
  })

  it('composes the Verfügbarkeiten sheet line (no Schichten count) the same way', () => {
    const Z = appConfig.copy.zeitplan
    expect(fillTemplate(Z.sheetContent, { people: Z.peopleCount(1), t: '13:13' })).toBe('1 Person · Stand 13:13')
  })

  it('inflects in English too, once the locale overlay applies', async () => {
    await applyLocale('en')
    const Z = appConfig.copy.zeitplan
    expect(Z.peopleCount(1)).toBe('1 person')
    expect(Z.bandsCount(1)).toBe('1 shift')
    expect(fillTemplate(Z.sheetContentBands, { people: Z.peopleCount(1), bands: Z.bandsCount(1), t: '13:13' }))
      .toBe('1 person · 1 shift · as of 13:13')
  })
})

/* «Nur Anwesende» (18.09.2026) — the one-tap ✓ between the search field and the funnel. It
 * replaced a planning-tab-only toggle that started ON, so the two things that have to hold are
 * that it starts OFF (a list that opens already hiding people lies about the Mannschaft) and
 * that it ANDs with everything else on the line instead of becoming a second, competing mode. */
describe('«Nur Anwesende» — the one-tap quick filter', () => {
  const A = appConfig.copy.anwesenheit
  const crew: Person[] = [
    { id: 'p1', displayName: 'Meier Anna', active: true, updatedAt: 't' },
    { id: 'p2', displayName: 'Muster Felix', active: true, updatedAt: 't' },
    { id: 'p3', displayName: 'Meier Beat', active: true, updatedAt: 't' },
    { id: 'p4', displayName: 'Keller Rita', active: true, updatedAt: 't' },
  ]
  // Anna is here, Felix is at the Magazin, Beat has gone home, Rita was never ticked.
  const attendance = {
    p1: { status: 'present', intervals: [{ from: '2026-09-18T10:00:00.000Z' }] },
    p2: { status: 'present', ort: 'station', intervals: [{ from: '2026-09-18T10:00:00.000Z' }] },
    p3: { status: 'left', intervals: [{ from: '2026-09-18T09:00:00.000Z', to: '2026-09-18T10:00:00.000Z' }] },
  } as unknown as AttendanceState
  const toggle = () => screen.getByRole('button', { name: A.onlyPresent })
  const names = () => crew.filter((p) => screen.queryByText(p.displayName)).map((p) => p.displayName)

  beforeEach(() => sessionStorage.clear())

  it('starts off and shows the whole Mannschaft', () => {
    mount({ people: crew, attendance })
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(names()).toHaveLength(4)
  })

  it('narrows to whoever is «Vor Ort» — not the Magazin, not the gegangenen', () => {
    mount({ people: crew, attendance })
    fireEvent.click(toggle())
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(names()).toEqual(['Meier Anna'])
  })

  it('composes with the search (AND, never OR)', () => {
    mount({ people: crew, attendance })
    fireEvent.click(toggle())
    fireEvent.change(screen.getByPlaceholderText(A.searchPlaceholder), { target: { value: 'Meier' } })
    // «Meier» alone answers Anna AND Beat; Beat has gone home, so the ✓ takes him out
    expect(names()).toEqual(['Meier Anna'])
    fireEvent.change(screen.getByPlaceholderText(A.searchPlaceholder), { target: { value: 'Muster' } })
    expect(screen.getByText(fillTemplate(appConfig.copy.noHits, { q: 'Muster' }))).toBeTruthy()
  })

  // duck sweep LISTS.4: the quick ✓ while nobody is present yet printed «Keine Treffer für «».»
  // – the way out is the «Gefiltert:» strip above the line (button sweep HEADS.3, 17.11.2026)
  it('with only the filter on and no hit, says so and offers the way out', () => {
    mount({ people: crew, attendance: {} as AttendanceState })
    fireEvent.click(toggle())
    expect(screen.queryByText(fillTemplate(appConfig.copy.noHits, { q: '' }))).toBeNull()
    expect(screen.getByText(appConfig.copy.filterNoHits)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.filterStrip.showAll }))
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(names()).toHaveLength(4)
  })

  // button sweep HEADS.3 (17.11.2026): a touch device shows no tooltip, so a narrowed Mannschaft
  // read as the whole one – the strip names the pick and counts what is left
  it('names what narrows the list and how much is left, and only while something does', () => {
    mount({ people: crew, attendance })
    expect(screen.queryByText(appConfig.copy.filterStrip.filtered)).toBeNull()
    fireEvent.click(toggle())
    const strip = screen.getByText(appConfig.copy.filterStrip.filtered).parentElement!
    expect(strip.textContent).toContain(A.onlyPresentWord)
    expect(strip.textContent).toContain(fillTemplate(appConfig.copy.filterStrip.count, { n: 1, m: 4 }))
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.filterStrip.showAll }))
    expect(screen.queryByText(appConfig.copy.filterStrip.filtered)).toBeNull()
    expect(names()).toHaveLength(4)
  })

  // owner pick 19 (button round 17.11.2026): Grad and Status are ONE «Filter» tile, one menu with
  // a group per question – «Alle» first in each – and the groups still AND with each other
  it('folds Grad and Status into one «Filter» menu whose groups AND, the strip naming both', () => {
    const ranked = crew.map((p, i) => ({ ...p, rank: i < 2 ? 'Of' : 'Wm' }))
    mount({ people: ranked, attendance })
    expect(screen.getAllByRole('button', { name: A.filterLabel })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: A.filterLabel }))
    const groups = screen.getAllByRole('group').map((g) => [...g.querySelectorAll('[role=menuitemcheckbox]')].map((r) => r.textContent))
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-labelledby') && document.getElementById(g.getAttribute('aria-labelledby')!)?.textContent))
      .toEqual([A.rankFilterWord, A.statusFilterWord])
    expect(groups.map((g) => g[0])).toEqual([A.rankAll, A.statusAll])
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Of' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: A.statusPresent }))
    // Of = Anna + Felix, both anwesend (Felix at the Magazin); Beat and Rita are Wm
    expect(names()).toEqual(['Meier Anna', 'Muster Felix'])
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: A.statusPresent }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: A.ortStation }))
    expect(names()).toEqual(['Muster Felix'])
    const strip = screen.getByText(appConfig.copy.filterStrip.filtered).parentElement!
    expect(strip.textContent).toContain('Of')
    expect(strip.textContent).toContain(A.ortStation)
  })

  it('is offered on the crew list, not only while planning', () => {
    mount({ people: crew, attendance })
    expect(toggle()).toBeTruthy()
  })

  it('is remembered for this incident and forgotten for the next one', () => {
    mount({ people: crew, attendance, incidentId: 'i1' })
    fireEvent.click(toggle())
    cleanup()

    mount({ people: crew, attendance, incidentId: 'i1' })
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(names()).toEqual(['Meier Anna'])
    cleanup()

    // a different Einsatz starts on the whole Mannschaft again — the stamp is what makes the
    // memory a reload-survivor rather than a setting that follows you around
    mount({ people: crew, attendance, incidentId: 'i2' })
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(names()).toHaveLength(4)
  })
})

/* The three readings (Anwesenheit · Zeitplan · Schichten) moved to the FOOT of the page on a
 * phone (27.09.2026, owner: «same as for the einsatzrapport») — the Rapport's docked strip
 * (PhoneTabBar · `.rp-tabs`), which 15-mobile.css pins above the nav bar and reserves a lane for.
 * jsdom applies no stylesheet, so what is pinned is the pair the CSS keys off: on a phone the
 * <Segmented> stands in `.rp-tabs` and NOT in the head; on a tablet the other way round. Both
 * offer the same three, from one list, and switch the same state. */
describe('the view tabs — in the head on a tablet, in the docked strip on a phone', () => {
  const A = appConfig.copy.anwesenheit
  // a Zeitplan wired up, so the tabs are offered at all (planAvailable), Schichten included
  const planned = () => ({
    shifts: [], bands: [], onAddShift: vi.fn(), onAddShiftSpan: vi.fn(), onReplaceShift: vi.fn(),
    onSetShiftTime: vi.fn(), onRemoveShift: vi.fn(), onCreateBand: vi.fn(), onSaveBand: vi.fn(),
    onRemoveBand: vi.fn(), onCycleCell: vi.fn(), onSetCellState: vi.fn(),
  })
  const group = () => screen.getByRole('group', { name: A.viewLabel })
  afterEach(() => { phone = false; sessionStorage.clear() })

  it('tablet: the segment sits in the head and no strip is rendered', () => {
    mount(planned())
    const g = group()
    expect(g.closest('header')).toBeTruthy()
    expect(g.closest('.rp-tabs')).toBeNull()
    expect(document.querySelector('.rp-tabs')).toBeNull()
  })

  it('phone: the same three stand in the docked strip, and the head carries none', () => {
    phone = true
    mount(planned())
    const g = group()
    expect(g.closest('.rp-tabs')).toBeTruthy()
    expect(g.closest('header')).toBeNull()
    expect(screen.getAllByRole('group', { name: A.viewLabel })).toHaveLength(1)
    const labels = [...g.querySelectorAll('button')].map((b) => b.textContent)
    expect(labels).toEqual([A.viewList, A.viewPlan, A.viewBands])
  })

  it('phone: the strip is a sibling of the head, not inside the scrolling grid, so it can be docked', () => {
    phone = true
    mount(planned())
    const strip = document.querySelector('.rp-tabs') as HTMLElement
    expect(strip.parentElement).toBe(document.querySelector('header')!.parentElement)
  })

  it('phone: picking «Zeitplan» in the strip switches the reading', () => {
    phone = true
    mount(planned())
    fireEvent.click(screen.getByRole('button', { name: A.viewPlan }))
    expect(screen.getByRole('button', { name: A.viewPlan }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: A.viewList }).getAttribute('aria-pressed')).toBe('false')
  })

  it('offers no tabs at all without a Zeitplan wired up, on either device', () => {
    mount()
    expect(screen.queryByRole('group', { name: A.viewLabel })).toBeNull()
    cleanup()
    phone = true
    mount()
    expect(screen.queryByRole('group', { name: A.viewLabel })).toBeNull()
    expect(document.querySelector('.rp-tabs')).toBeNull()
  })
})

/* A session that may not write (viewer) READS the record (RBAC audit 22.10.2026): the Zeitplan is
 * gated on its data, not on writers it was never given, and a person's sheet – the only place
 * the Zeiten and the Bemerkung stand – opens read-only. */
describe('a viewer reads the Zeitplan and the Zeiten', () => {
  const A = appConfig.copy.anwesenheit
  afterEach(() => sessionStorage.clear())

  it('gets the Zeitplan tab from the shift data alone, and Schichten only once there is one', () => {
    mount({ canEdit: false, shifts: [], bands: [] })
    const labels = [...screen.getByRole('group', { name: A.viewLabel }).querySelectorAll('button')].map((b) => b.textContent)
    expect(labels).toEqual([A.viewList, A.viewPlan])
    cleanup()
    mount({ canEdit: false, shifts: [], bands: [{ id: 'b1', label: 'Früh', from: '2026-09-18T06:00:00.000Z', to: '2026-09-18T14:00:00.000Z' }] })
    expect(screen.getByRole('button', { name: A.viewBands })).toBeTruthy()
  })

  it('keeps the shift of somebody a link reader does not get by name, and only there', () => {
    const shift = (id: string, personId: string) => ({ id, personId, from: '2026-09-18T06:00:00.000Z', to: '2026-09-18T14:00:00.000Z' })
    const plan = { canEdit: false, startedAt: '2026-09-18T05:00:00.000Z', shifts: [shift('s1', 'p1'), shift('s2', 'gone')], bands: [] }
    const { plannedOnly, openFor } = appConfig.copy.zeitplan
    mount({ ...plan, plannedUnnamed: true })
    expect(screen.queryByText(plannedOnly)).toBeNull() // the crew list names people, not plans
    fireEvent.click(screen.getByRole('button', { name: A.viewPlan }))
    expect(screen.getByRole('button', { name: fillTemplate(openFor, { name: plannedOnly }) })).toBeTruthy()
    expect(screen.getByRole('button', { name: fillTemplate(openFor, { name: 'Meier Anna' }) })).toBeTruthy()
    cleanup()
    sessionStorage.clear()
    mount({ ...plan, people: [], plannedUnnamed: true }) // nobody came
    fireEvent.click(screen.getByRole('button', { name: A.viewPlan }))
    expect(screen.getAllByText(plannedOnly)).toHaveLength(2)
    cleanup()
    sessionStorage.clear()
    mount(plan) // an editor whose crew list is still on its way
    fireEvent.click(screen.getByRole('button', { name: A.viewPlan }))
    expect(screen.queryByText(plannedOnly)).toBeNull()
  })

  it('opens a person’s Zeiten and Bemerkung read-only', () => {
    const attendance = {
      p1: { status: 'present', note: 'Fahrer TLF', intervals: [{ from: '2026-09-18T10:00:00.000Z' }] },
    } as unknown as AttendanceState
    mount({ canEdit: false, attendance })
    fireEvent.click(screen.getByRole('button', { name: fillTemplate(A.openBlocksNote, { name: 'Meier Anna' }) }))
    expect(screen.getByText('Fahrer TLF')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})

// Duck sweep LISTS.1, 17.11.2026: «Noch kein Personal erfasst» flashed while the roster was
// still on its way – empty only after the answer
describe('an empty roster that is still loading', () => {
  it('says it is loading, not that nobody is recorded', () => {
    mount({ people: [], loading: true })
    expect(screen.getAllByText(appConfig.copy.anwesenheit.loading).length).toBeGreaterThan(0)
    expect(screen.queryByText(appConfig.copy.anwesenheit.emptyTitle)).toBeNull()
  })
  it('says empty once the answer came back empty', () => {
    mount({ people: [], loading: false })
    expect(screen.getByText(appConfig.copy.anwesenheit.emptyTitle)).toBeTruthy()
  })
})

// Owner pick UX journeys M·7, 25.11.2026: a roll call goes by name – the list is A–Z, not grouped by
// Grad; the Grad stays a chip on the row
describe('the list goes by name, A–Z', () => {
  it('orders by name across ranks and guests', () => {
    const crew: Person[] = [
      { id: 'p1', displayName: 'Wyss Daniel', rank: 'kdt', active: true, updatedAt: 't' },
      { id: 'p2', displayName: 'Amrein Patrick', rank: 'fwm', active: true, updatedAt: 't' },
      { id: 'p3', displayName: 'Egger Roger', rank: 'wm', active: true, updatedAt: 't' },
    ]
    const attendance = {
      g1: { status: 'present', displayNameSnapshot: 'Bieri Lukas', intervals: [{ from: '2026-11-25T10:00:00.000Z' }] },
    } as unknown as AttendanceState
    mount({ people: crew, attendance })
    const shown = ['Amrein Patrick', 'Bieri Lukas', 'Egger Roger', 'Wyss Daniel'].map((n) => screen.getByText(n))
    for (let i = 1; i < shown.length; i++) {
      // each name follows the one before it in the document
      expect(shown[i - 1].compareDocumentPosition(shown[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })
})

// Owner pick UX journeys M·8, 25.11.2026: a stray tap on the row's Ort moved somebody to the Magazin
// without a word, so a tap only opens the two-row choice. Owner note 26.11.2026: the row shows the
// place's glyph alone – the words are in the menu and in the button's name.
describe('the Ort is a glyph and a choice, never a one-tap flip', () => {
  const A = appConfig.copy.anwesenheit
  const here = {
    p1: { status: 'present', intervals: [{ from: '2026-11-25T10:00:00.000Z' }] },
  } as unknown as AttendanceState
  const chip = () => screen.getByRole('button', { name: new RegExp(fillTemplate(A.ortPick, { name: 'Meier Anna' })) })

  it('shows no word, names the place, and the tap only opens the menu', () => {
    const onSetOrt = vi.fn()
    mount({ attendance: here, onSetOrt })
    expect(chip().textContent).toBe('')
    expect(chip().getAttribute('aria-label')).toContain(A.ortScene)
    fireEvent.click(chip())
    expect(onSetOrt).not.toHaveBeenCalled()
    expect(screen.getByRole('menuitemradio', { name: A.ortScene })).toBeTruthy()
  })

  it('moves the person only when the other place is picked', () => {
    const onSetOrt = vi.fn()
    mount({ attendance: here, onSetOrt })
    fireEvent.click(chip())
    fireEvent.click(screen.getByRole('menuitemradio', { name: A.ortScene }))
    expect(onSetOrt).not.toHaveBeenCalled()
    cleanup()
    mount({ attendance: here, onSetOrt })
    fireEvent.click(chip())
    fireEvent.click(screen.getByRole('menuitemradio', { name: A.ortToStationPick }))
    expect(onSetOrt).toHaveBeenCalledTimes(1)
  })

  // owner note 26.11.2026: the menu stayed open over the row it had just moved
  it('closes the menu on a pick', async () => {
    const onSetOrt = vi.fn()
    mount({ attendance: here, onSetOrt })
    fireEvent.click(chip())
    fireEvent.click(screen.getByRole('menuitemradio', { name: A.ortToStationPick }))
    expect(onSetOrt).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('menuitemradio')).toBeNull())
  })

  it('returns to the Rapport before Android Back can exit', () => {
    const back = vi.fn()
    mount({ onBackToRapport: back })
    expect(fireEvent(window, new Event('kp-native-back', { cancelable: true }))).toBe(false)
    expect(back).toHaveBeenCalledOnce()
    cleanup()
    mount()
    expect(fireEvent(window, new Event('kp-native-back', { cancelable: true }))).toBe(true)
  })

  it('carries «‹ Rapport» in the head only while the Rapport opened the page', () => {
    const back = vi.fn()
    mount({ onBackToRapport: back })
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.abschluss.backToRapport }))
    expect(back).toHaveBeenCalledTimes(1)
    cleanup()
    mount()
    expect(screen.queryByRole('button', { name: appConfig.copy.abschluss.backToRapport })).toBeNull()
  })
})

// Owner pick UX journeys B3·22, 25.11.2026: a person ticked after the close read «noch da · läuft
// 1 h 37», and both walkers set a «bis» by hand. Once there is an Einsatzende an open stretch runs
// to it – the sheet says so, the record stays as it is.
describe('an open stretch in an Einsatz with an Einsatzende', () => {
  const A = appConfig.copy.anwesenheit
  const startedAt = '2026-11-25T11:58:00.000Z'
  const endedAt = '2026-11-25T13:27:00.000Z'
  const open = (from: string) => {
    mount({
      startedAt, endedAt,
      attendance: { p1: { status: 'present', intervals: [{ from }] } } as unknown as AttendanceState,
    })
    fireEvent.click(screen.getByRole('button', { name: fillTemplate(A.openBlocks, { name: 'Meier Anna' }) }))
  }
  // The «bis» field names the day when it is not today, so the clock stands on the Einsatzende's day.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-25T14:00:00.000Z'))
  })
  afterEach(() => { vi.useRealTimers() })

  it('reads «Ganzer Einsatz», ends at the Einsatzende and counts to it', () => {
    open(startedAt)
    expect(screen.getByText(A.wholeIncident)).toBeTruthy()
    expect(screen.getByText('1 h 29')).toBeTruthy()
    // the field names the day when it is not today (CI runs past midnight too)
    expect(screen.getByRole('button', { name: new RegExp(`${A.bis} – Meier Anna: ${A.incidentEnd} .*${hhmm(new Date(endedAt))}`) })).toBeTruthy()
    expect(screen.queryByText(A.running)).toBeNull()
    expect(screen.queryByText(A.stillHere)).toBeNull()
  })

  it('reads «bis Einsatzende» for a stretch that started later', () => {
    open('2026-11-25T12:27:00.000Z')
    expect(screen.getByText(A.untilIncidentEnd)).toBeTruthy()
    expect(screen.getByText('1 h 00')).toBeTruthy()
  })

  it('still runs while there is no Einsatzende', () => {
    mount({ startedAt, attendance: { p1: { status: 'present', intervals: [{ from: startedAt }] } } as unknown as AttendanceState })
    fireEvent.click(screen.getByRole('button', { name: fillTemplate(A.openBlocks, { name: 'Meier Anna' }) }))
    expect(screen.getByText(A.running)).toBeTruthy()
  })
})

// Owner pick UX journeys B3·24, 25.11.2026: in a closed Einsatz a tap on a row did nothing, without a
// word. The Rapport's closed strip stands above the search, with the same «Wieder öffnen».
describe('a closed Einsatz says so before the first tap', () => {
  const C = appConfig.copy.archived
  it('shows the Rapport’s strip and reopens from it', () => {
    const onReopen = vi.fn(() => Promise.resolve('ok' as const))
    mount({ closed: true, canEdit: false, onReopen })
    expect(screen.getByText(C.rapportClosedHint)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: C.reactivate }))
    expect(onReopen).toHaveBeenCalledTimes(1)
  })
  it('says «nur ansehen» without a button for a session that cannot reopen, and nothing while open', () => {
    mount({ closed: true, canEdit: false })
    expect(screen.getByText(C.rapportClosedViewOnly)).toBeTruthy()
    expect(screen.queryByRole('button', { name: C.reactivate })).toBeNull()
    cleanup()
    mount()
    expect(screen.queryByText(C.rapportClosedHint)).toBeNull()
  })
})

describe('a crew photo in the row', () => {
  it('stands before the name, and a row without one is as it was', async () => {
    const two = [...people, { id: 'p2', displayName: 'Muster Beat', active: true, updatedAt: 't' }]
    vi.stubGlobal('fetch', async () => new Response('{"photos":{"p2":"QQ=="}}'))
    setWorkspaceCacheOwner('me')
    try {
      mount({ people: two })
      const row = (id: string) => document.querySelector(`[data-person="${id}"]`)
      await waitFor(() => expect(row('p2')?.querySelector('img')?.getAttribute('src')).toBe('data:image/jpeg;base64,QQ=='))
      expect(row('p1')?.querySelector('img')).toBeNull()
    } finally { act(() => setWorkspaceCacheOwner(null)); vi.unstubAllGlobals() }
  })
})
