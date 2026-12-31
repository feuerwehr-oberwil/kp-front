// @vitest-environment jsdom
// The link phone in the hand of somebody who sees it once: which Trupp the page shows, and what the
// band under its head tells them to do.
import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noteOwnContact, recentOwnContact, resetOwnContacts } from '../lib/contactEcho'
import { fillTemplate } from '../lib/format'
import { freshContact, pullTo } from '../lib/linkGuide'
import { useIsPhone } from '../lib/useIsPhone'
import type { Trupp } from '../types'
import { AtemschutzView } from './AtemschutzView'
import { aktivTrupp, az, iso, propsFor, registerAtemschutzViewHooks } from './AtemschutzView.setup'

vi.mock('../lib/useIsPhone', () => ({ useIsPhone: vi.fn(() => true) }))
registerAtemschutzViewHooks()

const MIN = 60_000
const crew = (id: string, name: string, agoMs: number, more: Partial<Trupp> = {}): Trupp =>
  ({ ...aktivTrupp(), id, name, lastContactTime: iso(agoMs), ...more })
const recorded: string[] = []
function Board({ start }: { start: Trupp[] }) {
  const [trupps, setTrupps] = useState(start)
  return <AtemschutzView {...propsFor({
    lite: { subtitle: 'Brand' }, trupps, intervalMin: 5, graceSec: 60,
    recordContact: (id: string) => {
      recorded.push(id)
      // the same tap twice writes nothing, as truppActions · recordContact
      if (recentOwnContact(id, Date.parse(iso(0)))) return
      noteOwnContact(id, iso(0))
      setTrupps((all) => all.map((t) => t.id === id ? { ...t, lastContactTime: iso(0) } : t))
    },
  })} />
}
const shown = () => screen.getByRole('tab', { selected: true }).textContent
const kontakt = () => fireEvent.click(screen.getByRole('button', { name: az.actContact }))

beforeEach(() => {
  recorded.length = 0
  resetOwnContacts()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-09T12:00:00Z'))
  vi.mocked(useIsPhone).mockReturnValue(true)
})
afterEach(() => { vi.useRealTimers() })

describe('the link phone stays on the Trupp in hand', () => {
  it.each([
    ['calm', 3 * MIN, 2 * MIN],
    ['both überfällig', 8 * MIN, 7 * MIN],
  ])('a second tap on «Kontakt» confirms the same Trupp again (%s)', (_, first, second) => {
    render(<Board start={[crew('b', 'Weber', second), crew('a', 'Schmid', first)]} />)
    expect(shown()).toContain('Schmid')
    kontakt(); kontakt()
    expect(recorded).toEqual(['a', 'a'])
    expect(shown()).toContain('Schmid')
  })

  it('brings a Trupp forward the moment it becomes überfällig, also after a Kontakt', () => {
    render(<Board start={[crew('a', 'Schmid', 3 * MIN), crew('b', 'Weber', 2 * MIN)]} />)
    kontakt()
    act(() => { vi.advanceTimersByTime(4 * MIN + 1000) })
    expect(shown()).toContain('Weber')
  })
})

describe('a Trupp that becomes überfällig comes forward', () => {
  it('not between two taps: the second one still confirms the Trupp in hand', () => {
    render(<Board start={[crew('a', 'Schmid', 3 * MIN), crew('b', 'Weber', 6 * MIN - 2000)]} />)
    fireEvent.click(screen.getByRole('tab', { name: /Schmid/ }))
    kontakt()
    act(() => { vi.advanceTimersByTime(3000) })
    kontakt()
    expect(recorded).toEqual(['a', 'a'])
    expect(shown()).toContain('Schmid')
    act(() => { vi.advanceTimersByTime(4500) })
    expect(shown()).toContain('Weber')
  })

  it('not right after a tap on a tab: «Kontakt» is for the Trupp just chosen', () => {
    render(<Board start={[crew('a', 'Schmid', 3 * MIN), crew('b', 'Weber', 6 * MIN - 2000)]} />)
    fireEvent.click(screen.getByRole('tab', { name: /Schmid/ }))
    act(() => { vi.advanceTimersByTime(3000) })
    kontakt()
    expect(recorded).toEqual(['a'])
  })

  it('not under a finger that is still down (a Notfall is a long press)', () => {
    render(<Board start={[crew('a', 'Schmid', 3 * MIN), crew('b', 'Weber', 6 * MIN - 6000)]} />)
    fireEvent.click(screen.getByRole('tab', { name: /Schmid/ }))
    act(() => { vi.advanceTimersByTime(5000) })
    fireEvent.pointerDown(screen.getByRole('button', { name: az.actContact }))
    act(() => { vi.advanceTimersByTime(2000) })
    expect(shown()).toContain('Schmid')
  })

  it('not under the finger either on the Trupp the page opened with', () => {
    const view = (weber: Partial<Trupp>) => <AtemschutzView {...propsFor({ lite: { subtitle: 'Brand' }, intervalMin: 5, graceSec: 60,
      trupps: [crew('a', 'Schmid', 3 * MIN), crew('b', 'Weber', 2 * MIN, weber)] })} />
    const { rerender } = render(view({}))
    expect(shown()).toContain('Schmid')
    fireEvent.pointerDown(screen.getByRole('button', { name: az.actContact }))
    rerender(view({ lastPressureBar: 20 }))
    expect(shown()).toContain('Schmid')
    act(() => { vi.advanceTimersByTime(4500) })
    expect(shown()).toContain('Weber')
  })

  it('also behind an older alarm, from a calm page', () => {
    render(<Board start={[crew('a', 'Schmid', MIN), crew('b', 'Weber', 9 * MIN), crew('c', 'Keller', 5 * MIN + 50_000)]} />)
    fireEvent.click(screen.getByRole('tab', { name: /Schmid/ }))
    act(() => { vi.advanceTimersByTime(15_000) })
    expect(shown()).toContain('Keller')
  })

  it('never away from a page that is red itself', () => {
    render(<Board start={[crew('b', 'Weber', 9 * MIN), crew('c', 'Keller', 5 * MIN + 50_000)]} />)
    act(() => { vi.advanceTimersByTime(15_000) })
    expect(shown()).toContain('Weber')
  })
})

it('turns to a new Notfall of a Trupp that was red already, and not when it ends', () => {
  const red = (id: string, notfall = false) => ({ id, notfall })
  expect(pullTo([red('b', true), red('a')], ['a', 'b'], 'a')).toBe('b')
  expect(pullTo([red('a'), red('b')], ['b!', 'a'], 'a')).toBeNull()
  expect(pullTo([red('a', true), red('b', true)], ['a!', 'b'], 'a')).toBeNull()
})

it('keeps the receipt when the same tap comes twice', () => {
  render(<Board start={[crew('a', 'Schmid', 3 * MIN)]} />)
  kontakt()
  act(() => { vi.advanceTimersByTime(700) })
  kontakt()
  expect(screen.getByText(/^Kontakt gespeichert/)).toBeTruthy()
})

it('takes the receipt back with the Kontakt, also when the one before is seconds old', () => {
  const ack = { id: 'a', at: Date.now(), before: iso(1000) }
  expect(freshContact(crew('a', 'Schmid', 0), ack, Date.now())).toBeTruthy()
  expect(freshContact(crew('a', 'Schmid', 1000), ack, Date.now())).toBeNull()
})

describe('the band says what to do now', () => {
  const g = az.guide
  it('from calm over «jetzt rufen» to «überfällig» with the three steps', () => {
    render(<Board start={[crew('a', 'Schmid', 4 * MIN)]} />)
    expect(screen.getByText(fillTemplate(g.nextSelf, { t: '1:00' }))).toBeTruthy()
    act(() => { vi.advanceTimersByTime(MIN) })
    expect(screen.getByText(g.dueTitle)).toBeTruthy()
    act(() => { vi.advanceTimersByTime(MIN) })
    expect(screen.getByText(g.overdueTitle).parentElement!.textContent).toContain('1 Nochmals rufen 2 EL informieren 3 «Notfall» gedrückt halten')
  })

  it('answers a Kontakt with its receipt and the next Trupp, for half a minute', () => {
    render(<Board start={[crew('a', 'Schmid', 3 * MIN), crew('b', 'Weber', 2 * MIN)]} />)
    kontakt()
    expect(screen.getByText(/^Kontakt gespeichert · \d\d:\d\d Uhr$/)).toBeTruthy()
    expect(screen.getByText(fillTemplate(g.next, { name: 'Weber', t: '3:00' }))).toBeTruthy()
    act(() => { vi.advanceTimersByTime(31_000) })
    expect(screen.queryByText(/^Kontakt gespeichert/)).toBeNull()
  })

  it('leads to another Trupp that is due instead of changing the page', () => {
    render(<Board start={[crew('a', 'Schmid', 8 * MIN), crew('b', 'Weber', 5 * MIN + 10_000)]} />)
    kontakt()
    expect(shown()).toContain('Schmid')
    expect(screen.getByText(fillTemplate(g.otherDue, { name: 'Weber' }))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: g.otherDueGo }))
    expect(shown()).toContain('Weber')
  })

  it('names another Trupp at its Alarmdruck instead of its next call', () => {
    render(<Board start={[crew('a', 'Schmid', 8 * MIN), crew('b', 'Weber', MIN, { lastPressureBar: 20 })]} />)
    fireEvent.click(screen.getByRole('tab', { name: /Schmid/ }))
    kontakt()
    expect(screen.queryByText(/Nächster Kontakt/)).toBeNull()
    expect(screen.getByText(`Weber · ${az.clockAlarmPressure}`)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: g.otherDueGo }))
    expect(shown()).toContain('Weber')
  })

  it('says nothing over an Alarmdruck, for a viewer or on a closed Einsatz', () => {
    const low = crew('a', 'Schmid', MIN, { lastPressureBar: 20 })
    const { unmount } = render(<Board start={[low]} />)
    expect(screen.queryByText(/Nächster Kontakt/)).toBeNull()
    unmount()
    render(<AtemschutzView {...propsFor({ lite: { subtitle: 'Brand' }, trupps: [crew('a', 'Schmid', MIN)], canEdit: false })} />)
    expect(screen.queryByText(/Nächster Kontakt/)).toBeNull()
  })
})

it('offers «Trupp anmelden» in the middle of an empty board', () => {
  render(<Board start={[]} />)
  expect(document.querySelector('.empty-state-act button')!.textContent).toBe(az.newTrupp)
})
