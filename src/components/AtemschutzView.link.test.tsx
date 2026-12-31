// @vitest-environment jsdom
// The link phone in the hand of somebody who sees it once: which Trupp the page shows, and what the
// band under its head tells them to do.
import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fillTemplate } from '../lib/format'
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
      setTrupps((all) => all.map((t) => t.id === id ? { ...t, lastContactTime: iso(0) } : t))
    },
  })} />
}
const shown = () => screen.getByRole('tab', { selected: true }).textContent
const kontakt = () => fireEvent.click(screen.getByRole('button', { name: az.actContact }))

beforeEach(() => {
  recorded.length = 0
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
