// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, fireEvent, act, screen } from '@testing-library/react'
import { AtemschutzNotfallMeldungen, NOTFALL_FIRED_MS, NOTFALL_TAP_HINT_MS, NotfallBanner, NotfallHold } from './AtemschutzNotfall'
import { ageWords, freshNotfallKeys, notfallFactLine } from '../lib/notfall'
import { atemschutzAlarmRows } from './AtemschutzAlarmMeldung'
import { Meldeleiste } from './Meldeleiste'
import { NODE_HOLD_ARM_MS, NODE_HOLD_FIRE_MS } from '../lib/nodeHold'
import type { Trupp } from '../types'

// The Atemschutznotfall (F1, 08.10.2026): raised by a HOLD, never a tap; the top row of the strip
// on every surface but the Tafel; and on the Tafel a banner whose first offer is the
// Sicherungstrupp. These pin the three claims a reviewer would test by hand.

const NOW = Date.parse('2026-10-08T02:20:00Z')
const ago = (sec: number) => new Date(NOW - sec * 1000).toISOString()
const trupp = (over: Partial<Trupp> & Pick<Trupp, 'id' | 'name'>): Trupp => ({
  status: 'aktiv', entryTime: ago(900), lastContactTime: ago(60), entryPressureBar: 300, ...over,
} as Trupp)
const inNotfall = trupp({
  id: 'a', no: 2, name: 'Keller Anna', members: ['Frei Nina'], notfallAt: ago(130),
  lastPressureBar: 180, lastPressureTime: ago(400), funkkanal: 11,
})
const sitr = trupp({ id: 's', no: 4, name: 'Meier Beat', status: 'angemeldet', entryTime: '', lastContactTime: '', auftrag: 'sichern' })

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('NotfallHold — a hold, never a tap', () => {
  it('fires once the ring is full, and not a moment before', () => {
    vi.useFakeTimers()
    const fired = vi.fn()
    const { getByRole } = render(<NotfallHold onFire={fired} />)
    const btn = getByRole('button')
    fireEvent.pointerDown(btn, { clientX: 10, clientY: 10 })
    act(() => { vi.advanceTimersByTime(NODE_HOLD_FIRE_MS - 100) })
    expect(fired).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(200) })
    expect(fired).toHaveBeenCalledTimes(1)
    // the click that ends the completed hold does nothing more
    fireEvent.pointerUp(window)
    fireEvent.click(btn, { detail: 1 })
    expect(fired).toHaveBeenCalledTimes(1)
  })

  it('lets go early ⇒ nothing happened, and the fill runs back', () => {
    vi.useFakeTimers()
    const fired = vi.fn()
    const { getByRole } = render(<NotfallHold onFire={fired} />)
    const btn = getByRole('button')
    fireEvent.pointerDown(btn, { clientX: 10, clientY: 10 })
    act(() => { vi.advanceTimersByTime(400) })
    fireEvent.pointerUp(window)
    act(() => { vi.advanceTimersByTime(1000) })
    fireEvent.click(btn, { detail: 1 })
    expect(fired).not.toHaveBeenCalled()
    expect(btn.style.getPropertyValue('--hold')).toBe('0')
    // a let-go hold is not a tap: no «Gedrückt halten»
    expect(btn.textContent).toBe('Notfall')
  })

  it('the whole tile is the progress: --hold follows the hand, full for a beat once it fired', () => {
    vi.useFakeTimers()
    const { getByRole } = render(<NotfallHold onFire={() => {}} />)
    const btn = getByRole('button')
    expect(btn.style.getPropertyValue('--hold')).toBe('0')
    fireEvent.pointerDown(btn, { clientX: 10, clientY: 10 })
    act(() => { vi.advanceTimersByTime(NODE_HOLD_ARM_MS + (NODE_HOLD_FIRE_MS - NODE_HOLD_ARM_MS) / 2) })
    const mid = Number(btn.style.getPropertyValue('--hold'))
    expect(mid).toBeGreaterThan(0.35)
    expect(mid).toBeLessThan(0.65)
    // the word never changes while the hand holds
    expect(btn.textContent).toBe('Notfall')
    act(() => { vi.advanceTimersByTime(NODE_HOLD_FIRE_MS) })
    expect(btn.style.getPropertyValue('--hold')).toBe('1')
    act(() => { vi.advanceTimersByTime(NOTFALL_FIRED_MS + 10) })
    expect(btn.style.getPropertyValue('--hold')).toBe('0')
  })

  it('a plain tap says how IN the tile — «Gedrückt halten» for a moment, then its word again', () => {
    vi.useFakeTimers()
    const fired = vi.fn()
    const { getByRole } = render(<NotfallHold onFire={fired} />)
    const btn = getByRole('button')
    fireEvent.pointerDown(btn, { clientX: 10, clientY: 10 })
    fireEvent.pointerUp(window)
    fireEvent.click(btn, { detail: 1 })
    expect(fired).not.toHaveBeenCalled()
    expect(btn.textContent).toBe('Gedrückt halten')
    act(() => { vi.advanceTimersByTime(NOTFALL_TAP_HINT_MS + 10) })
    expect(btn.textContent).toBe('Notfall')
  })

  it('names itself AND the gesture for a screen reader, and keeps the hold-tooltip off it', () => {
    const { getByRole } = render(<NotfallHold end onFire={() => {}} />)
    const btn = getByRole('button')
    expect(btn.getAttribute('aria-label')).toBe('Notfall beendet – Gedrückt halten beendet den Notfall')
    expect(btn.hasAttribute('data-holdaction')).toBe(true)
  })
})

describe('the facts', () => {
  it('reads like the radio: since when, where, how much air and how old, which channel', () => {
    const [since, place, bar, kanal] = notfallFactLine(inNotfall, NOW, 'Löschen – 2. OG links · Gebäude · 2. OG')
    expect(since).toMatch(/^seit \d\d:\d\d Uhr$/)
    expect(place).toBe('Löschen – 2. OG links · Gebäude · 2. OG')
    expect(bar).toBe('180 bar (vor 7 min)')
    expect(kanal).toBe('Kanal 11')
    // never reported: the Eingangsdruck says so instead of an age
    expect(notfallFactLine({ ...inNotfall, lastPressureBar: undefined, lastPressureTime: undefined }, NOW)[1]).toBe('300 bar (Eingangsdruck)')
  })

  it('ages in the shortest honest unit', () => {
    expect([ageWords(12), ageWords(400), ageWords(3600), ageWords(5400)]).toEqual(['12 s', '7 min', '1 h', '1 h 30 min'])
  })
})

describe('NotfallBanner — the first offer is the Sicherungstrupp', () => {
  it('sends the one ready Sicherungstrupp in, naming it on the button', () => {
    const deployed: string[] = []
    const { getByText, container } = render(
      <NotfallBanner t={inNotfall} now={NOW} ready={[sitr]} inside={[]} canEdit
        onDeploySafety={(id) => deployed.push(id)} onGo={() => {}} />,
    )
    const alert = container.querySelector('[role="alert"]')!
    // the facts are the screen reader's on every board…
    expect(alert.getAttribute('aria-label')).toMatch(/^Notfall: Trupp 2 \(Keller Anna \/ Frei Nina\) · Notfall seit \d\d:\d\d Uhr · 180 bar \(vor 7 min\) · Kanal 11$/)
    // the card's head line, and the WHOLE line is the way to the card
    const head = alert.querySelector('button')!
    // …named as the crew's own card head names it (the card below is the SAME crew); the full
    // log name is the accessible one
    expect(head.textContent).toBe('Keller Anna2:10')
    expect(head.getAttribute('aria-label')).toBe('Zum Trupp 2 (Keller Anna / Frei Nina)')
    // …but not on the phone's face: the card right below shows Druck and Kanal; nor the people
    expect(alert.textContent).not.toContain('Kanal 11')
    expect(alert.textContent).not.toContain('Frei Nina')
    expect(alert.textContent).not.toContain('Trupp 2')
    expect(container.textContent).toContain('2:10') // the Notfall clock
    fireEvent.click(getByText('Sicherungstrupp einsetzen'))
    expect(deployed).toEqual(['s'])
    expect(container.textContent).toContain('Meier Beat')
  })

  it('a wide board gets ONE slim row: «⚠ name» + the facts, the act, the clock — both sides lead to the card', () => {
    const went: string[] = []
    const { container, getByText } = render(
      <NotfallBanner t={inNotfall} now={NOW} ready={[]} inside={[]} canEdit wide onDefineSafety={() => {}}
        onDeploySafety={() => {}} onGo={(id) => went.push(id)} />,
    )
    const buttons = [...container.querySelectorAll('button')]
    expect(buttons.map((b) => b.textContent)).toEqual([
      expect.stringMatching(/^Keller AnnaNotfall seit \d\d:\d\d Uhr · 180 bar \(vor 7 min\) · Kanal 11$/),
      'Sicherungstrupp bestimmenKein Sicherungstrupp bereit',
      '2:10',
    ])
    expect(buttons[0].getAttribute('aria-label')).toBe('Zum Trupp 2 (Keller Anna / Frei Nina)')
    // the clock side is the same door, out of the tab order and hidden from the screen reader
    expect(buttons[2].tabIndex).toBe(-1)
    expect(buttons[2].getAttribute('aria-hidden')).toBe('true')
    fireEvent.click(buttons[0])
    fireEvent.click(buttons[2])
    expect(went).toEqual(['a', 'a'])
    expect(getByText('Sicherungstrupp bestimmen')).toBeTruthy()
  })

  it('says when nobody is ready, and offers the board’s own «Bestimmen» door', () => {
    const defined = vi.fn()
    const { getByText, queryByText } = render(
      <NotfallBanner t={inNotfall} now={NOW} ready={[]} inside={[]} canEdit onDefineSafety={defined}
        onDeploySafety={() => {}} onGo={() => {}} />,
    )
    // the reason rides IN the button, as its second line
    expect(getByText('Kein Sicherungstrupp bereit').closest('button')).toBe(getByText('Sicherungstrupp bestimmen').closest('button'))
    expect(queryByText('Sicherungstrupp einsetzen')).toBeNull()
    fireEvent.click(getByText('Sicherungstrupp bestimmen'))
    expect(defined).toHaveBeenCalled()
  })

  it('a viewer is told «nobody ready» only when nobody is, and gets no act but «Zum Trupp»', () => {
    const none = render(<NotfallBanner t={inNotfall} now={NOW} ready={[]} inside={[]} canEdit={false} onDeploySafety={() => {}} onGo={() => {}} />)
    expect(none.getByText('Kein Sicherungstrupp bereit').closest('button')).toBeNull()
    expect([...none.container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Zum Trupp 2 (Keller Anna / Frei Nina)'])
    cleanup()
    const one = render(<NotfallBanner t={inNotfall} now={NOW} ready={[sitr]} inside={[]} canEdit={false} onDeploySafety={() => {}} onGo={() => {}} />)
    expect(one.queryByText('Kein Sicherungstrupp bereit')).toBeNull()
    expect([...one.container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Zum Trupp 2 (Keller Anna / Frei Nina)'])
  })

  it('several at once: each banner is its head line over its act', () => {
    const { container } = render(<NotfallBanner t={inNotfall} now={NOW} ready={[]} inside={[]} canEdit dense
      onDefineSafety={() => {}} onDeploySafety={() => {}} onGo={() => {}} />)
    expect(container.textContent).toContain('Keller Anna')
    expect(container.textContent).not.toContain('Kanal 11')
    expect(container.textContent).toContain('Sicherungstrupp bestimmen')
    cleanup()
    // …and a wide board drops the facts too when several run
    const wide = render(<NotfallBanner t={inNotfall} now={NOW} ready={[]} inside={[]} canEdit dense wide
      onDefineSafety={() => {}} onDeploySafety={() => {}} onGo={() => {}} />)
    expect(wide.container.textContent).not.toContain('Kanal 11')
  })

  it('names a Sicherungstrupp already inside instead of offering a second one; a viewer gets no act', () => {
    const inside = { ...sitr, status: 'aktiv' as const, entryTime: ago(50), lastContactTime: ago(50) }
    const { container, queryByText } = render(
      <NotfallBanner t={inNotfall} now={NOW} ready={[]} inside={[inside]} canEdit={false}
        onDeploySafety={() => {}} onGo={() => {}} />,
    )
    expect(container.textContent).toMatch(/Sicherungstrupp Meier Beat drin seit \d\d:\d\d/)
    expect(queryByText('Sicherungstrupp einsetzen')).toBeNull()
    expect(queryByText('Sicherungstrupp bestimmen')).toBeNull()
  })
})

describe('the Notfall on the Meldeleiste', () => {
  it('stands at the TOP, above the überfällig row, with no ✕ and «Sicherungstrupp einsetzen» first', () => {
    const went: string[] = []
    const deployed: string[] = []
    const overdue = trupp({ id: 'b', name: 'Huber', lastContactTime: ago(900) })
    render(
      <>
        <AtemschutzNotfallMeldungen trupps={[overdue, inNotfall, sitr]} onGoToTrupp={(id) => went.push(id)}
          onDeploySafety={(id) => deployed.push(id)} />
        <Meldeleiste />
      </>,
    )
    const rows = [...document.querySelectorAll('.ml-row')]
    expect(rows[0].querySelector('.ml-title')?.textContent).toMatch(/^Notfall – Trupp 2 \(Keller Anna \/ Frei Nina\)/)
    expect(document.querySelectorAll('.ml-x')).toHaveLength(0)
    const acts = [...rows[0].querySelectorAll('.ml-act button')].map((b) => b.textContent)
    expect(acts).toEqual(['Sicherungstrupp einsetzen', 'Zum Trupp'])
    fireEvent.click([...rows[0].querySelectorAll('.ml-act button')][0])
    expect(deployed).toEqual(['s'])
    expect(went).toEqual(['a'])
  })

  // its clock and the age of its pressure grow every second; a screen reader would read each change
  it('is spoken once, with its facts, and not again for a running clock', () => {
    vi.useFakeTimers({ now: NOW })
    render(<><AtemschutzNotfallMeldungen trupps={[inNotfall]} placeOf={() => '2. OG'} onGoToTrupp={() => {}} /><Meldeleiste /></>)
    act(() => { vi.advanceTimersByTime(100) })
    const spoken = screen.getByRole('status').firstElementChild!
    const said = spoken.textContent
    const shown = document.querySelector('.ml-row')!.textContent
    expect(said).toMatch(/^Notfall – Trupp 2 \(Keller Anna \/ Frei Nina\)\. seit .* Uhr · 2\. OG · 180 bar · Kanal 11\.$/)
    act(() => { vi.advanceTimersByTime(65_000) })
    expect(document.querySelector('.ml-row')!.textContent).not.toBe(shown)
    expect(spoken.textContent).toBe(said)
  })

  // during a replay the Notfall is NOW, not part of the replayed past (AtemschutzAlarmMeldung · live)
  it('says «Jetzt» before its title during a replay', () => {
    render(<><AtemschutzNotfallMeldungen trupps={[inNotfall]} live onGoToTrupp={() => {}} /><Meldeleiste /></>)
    expect(document.querySelector('.ml-title')?.textContent).toMatch(/^Jetzt · Notfall – Trupp 2 /)
  })

  // …and an editor replaying it ends it on the live board: no viewer's «Zur Kenntnis genommen»
  // (which would mute the Notfall), and no «Sicherungstrupp einsetzen» – a replay writes nothing
  it('a device that can end it on the live board but not write now gets neither ack nor deploy', () => {
    render(<><AtemschutzNotfallMeldungen trupps={[inNotfall, sitr]} canEdit={false} canEnd live
      onGoToTrupp={() => {}} onDeploySafety={() => {}} /><Meldeleiste /></>)
    const acts = [...document.querySelectorAll('.ml-act button')].map((b) => b.textContent)
    expect(acts).toEqual(['Zum Trupp'])
  })

  it('steps aside on the Tafel, whose banner stands there instead', () => {
    render(<><AtemschutzNotfallMeldungen trupps={[inNotfall]} onBoard onGoToTrupp={() => {}} /><Meldeleiste /></>)
    expect(document.querySelectorAll('.ml-row')).toHaveLength(0)
  })

  it('is never ALSO an überfällig/Alarmdruck row — one emergency, one row', () => {
    const late = { ...inNotfall, lastContactTime: ago(900), lastPressureBar: 40 }
    expect(atemschutzAlarmRows([late], { a: 2 }, NOW, 5, 60, { alarmBar: 100, alarmBarRueckzug: 50 })).toEqual([])
  })
})

describe('the bell is armed by every Notfall a device has not met — and by one that came back', () => {
  it('arms once per Notfall, and again when ↶ restores an ended one with its original trigger', () => {
    const met = new Set<string>()
    expect(freshNotfallKeys(met, ['a:t1'])).toEqual(['a:t1'])
    expect(freshNotfallKeys(met, ['a:t1'])).toEqual([]) // still running: nothing new
    expect(freshNotfallKeys(met, [])).toEqual([]) // ended («beendet» or «Raus»)…
    expect(freshNotfallKeys(met, ['a:t1'])).toEqual(['a:t1']) // …↶: the same key, armed again
    expect(freshNotfallKeys(met, ['a:t1', 'b:t2'])).toEqual(['b:t2'])
  })
})
