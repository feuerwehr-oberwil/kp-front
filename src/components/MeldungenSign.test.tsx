// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Meldeleiste } from './Meldeleiste'
import { MeldungenSign } from './MeldungenSign'
import { SafetyMissingMeldung } from './SafetyMissingMeldung'
import { IncidentClosedMeldung } from './IncidentClosedMeldung'
import { appConfig } from '../config/appConfig'
import { unfoldMeldungen, useMeldung } from '../lib/useMeldung'
import { isFoldPush } from '../lib/useSwipeFold'
import type { Meldung } from '../lib/meldungen'
import type { Trupp } from '../types'

// Putting messages aside (owner's picks and note, 24.12.2026): the strip goes into ONE sign, every
// row of it, and a row comes back alone when it gets worse – never by itself otherwise.

const C = appConfig.copy.meldeleiste
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); act(unfoldMeldungen); vi.unstubAllGlobals(); vi.useRealTimers() })

const contact = (...facts: string[]): Meldung => ({ id: 'atemschutz:contact', kind: 'atemschutz', tone: 'alarm', icon: 'gauge', title: 'Atemschutz überfällig', facts })
const update: Meldung = { id: 'update', kind: 'update', tone: 'calm', icon: 'info', title: 'Neue Version bereit', dismiss: { label: 'Ausblenden', onClick: () => {} } }
const review: Meldung = { id: 'review', kind: 'review', tone: 'info', icon: 'flag', title: 'Einsatzdaten prüfen' }

const Row = ({ m }: { m: Meldung }) => { useMeldung(m); return null }
const Screen = ({ items, sign = true }: { items: Meldung[]; sign?: boolean }) => (
  <>{items.map((m) => <Row key={m.id} m={m} />)}{sign && <MeldungenSign />}<Meldeleiste /></>
)
const titles = () => [...document.querySelectorAll('.ml .ml-title')].map((t) => t.textContent)
const sign = () => document.querySelector<HTMLButtonElement>('.tb-sign')
/** the arrow, and the strip's way out */
const putAside = () => {
  fireEvent.click(screen.getByRole('button', { name: C.fold }))
  act(() => { vi.advanceTimersByTime(300) })
}

describe('messages put aside', () => {
  it('takes every row into one sign, the alarm too, and a tap brings them back', () => {
    render(<Screen items={[update, contact('a')]} />)
    expect(sign()).toBeNull()
    putAside()
    expect(titles()).toEqual([])
    // the most important one speaks for them
    expect(sign()!.className).toContain('t-alarm')
    expect(sign()!.getAttribute('aria-label')).toBe(`${C.region} (2): Atemschutz überfällig`)
    // …with one short word and the number: its own words were cut on a tablet
    expect(sign()!.textContent).toBe(`${C.region}2`)
    fireEvent.click(sign()!)
    expect(titles()).toEqual(['Atemschutz überfällig', 'Neue Version bereit'])
    expect(sign()).toBeNull()
  })

  it('a new message comes in full, the others stay aside', () => {
    const { rerender } = render(<Screen items={[update]} />)
    putAside()
    rerender(<Screen items={[update, contact('a')]} />)
    expect(titles()).toEqual(['Atemschutz überfällig'])
    expect(sign()!.getAttribute('aria-label')).toContain('Neue Version bereit')
  })

  it('a row comes back when it gets worse: one more Trupp, or a louder tone', () => {
    const { rerender } = render(<Screen items={[contact('a', 'b'), review]} />)
    putAside()
    // other words, one Trupp less: nothing new
    rerender(<Screen items={[{ ...contact('b'), title: 'Atemschutz überfällig – 1' }, { ...review, sub: 'Neu' }]} />)
    expect(titles()).toEqual([])
    // …and the Trupp that ended is new when it is overdue again
    rerender(<Screen items={[contact('a', 'b'), review]} />)
    expect(titles()).toEqual(['Atemschutz überfällig'])
    rerender(<Screen items={[contact('a', 'b'), { ...review, tone: 'warn' }]} />)
    expect(titles()).toEqual(['Atemschutz überfällig', 'Einsatzdaten prüfen'])
  })

  it('a message that ended and comes again comes in full', async () => {
    const { rerender } = render(<Screen items={[contact('a')]} />)
    putAside()
    rerender(<Screen items={[]} />)
    await act(async () => {}) // forgotten once the effects of this pass are through
    rerender(<Screen items={[contact('a')]} />)
    expect(titles()).toEqual(['Atemschutz überfällig'])
  })

  // the board says it itself while it is in front; leaving it must not bring the row back in full
  it('a row withheld by the surface in front stays aside', () => {
    const inside = { id: 'a', no: 1, name: 'Weber Nina', status: 'aktiv', entryTime: '2026-12-24T02:00:00Z', auftrag: 'loeschen' } as Trupp
    const both = (withheld: boolean, trupps = [inside]) => <><SafetyMissingMeldung trupps={trupps} withheld={withheld} /><MeldungenSign /><Meldeleiste /></>
    const { rerender } = render(both(false))
    putAside()
    rerender(both(true))
    expect(sign()).toBeNull()
    rerender(both(false))
    expect(titles()).toEqual([])
    expect(sign()).not.toBeNull()
    rerender(both(false, [inside, { ...inside, id: 'b' }]))
    expect(titles()).toHaveLength(1)
  })

  it('a closed Einsatz comes back when it refuses more entries of this device', () => {
    const closed = (refused: number) => <><IncidentClosedMeldung event="closed" at={0} refused={refused} onExport={() => {}} onDismiss={() => {}} /><MeldungenSign /><Meldeleiste /></>
    const { rerender } = render(closed(2))
    putAside()
    rerender(closed(1))
    expect(titles()).toEqual([])
    rerender(closed(2))
    expect(titles()).toHaveLength(1)
  })

  it('a tap brings back what the sign counts, a row withheld right now stays aside', () => {
    const { rerender } = render(<Screen items={[contact('a'), update]} />)
    putAside()
    rerender(<Screen items={[{ ...contact('a'), withheld: true }, update]} />)
    fireEvent.click(sign()!)
    rerender(<Screen items={[contact('a'), update]} />)
    expect(titles()).toEqual(['Neue Version bereit'])
    expect(sign()?.textContent).toContain('1')
  })

  it('a screen without a sign offers no arrow and shows every row', () => {
    const { rerender } = render(<Screen items={[contact('a')]} />)
    putAside()
    rerender(<Screen items={[contact('a')]} sign={false} />)
    expect(titles()).toEqual(['Atemschutz überfällig'])
    expect(screen.queryByRole('button', { name: C.fold })).toBeNull()
  })
})

describe('the swipe into the bar', () => {
  let finger = 0 // a phone numbers every touch anew
  /** jsdom has no PointerEvent: built by hand, as in overlays/swipeDismiss.test */
  const touch = (type: string, clientY: number, on: Element = document.querySelector('.ml .ml-title')!, clientX = 100) => {
    if (type === 'pointerdown') finger++
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY })
    for (const [k, value] of Object.entries({ timeStamp: Date.now(), pointerType: 'touch', pointerId: finger })) Object.defineProperty(ev, k, { value })
    fireEvent(on, ev)
  }
  const swipe = (to: number) => {
    Object.defineProperty(document.querySelector('.ml')!, 'offsetHeight', { value: 100, configurable: true })
    touch('pointerdown', 200)
    for (const y of [195, 185, to]) { act(() => { vi.advanceTimersByTime(100) }); touch('pointermove', y) }
    act(() => { vi.advanceTimersByTime(100) })
    touch('pointerup', to)
    act(() => { vi.advanceTimersByTime(300) })
  }

  it('follows the finger and puts the strip aside; a short push does not', () => {
    render(<Screen items={[contact('a')]} />)
    swipe(175)
    expect(titles()).toHaveLength(1)
    expect(document.querySelector<HTMLElement>('.ml')!.style.transform).toBe('')
    swipe(140)
    expect(titles()).toEqual([])
    expect(sign()).not.toBeNull()
  })

  it('beside the bar it goes left, into the bar, and up is not its way', () => {
    render(<Screen items={[contact('a')]} />)
    document.querySelector<HTMLElement>('.ml')!.dataset.beside = 'row'
    swipe(100)
    expect(titles()).toHaveLength(1)
    const drag = (to: number) => {
      touch('pointerdown', 200, undefined, 400)
      for (const x of [395, 385, to]) { act(() => { vi.advanceTimersByTime(100) }); touch('pointermove', 200, undefined, x) }
      act(() => { vi.advanceTimersByTime(100) })
      touch('pointerup', 200, undefined, to)
      act(() => { vi.advanceTimersByTime(300) })
    }
    drag(370)
    expect(titles()).toHaveLength(1)
    drag(300)
    expect(titles()).toEqual([])
  })

  it('with reduced motion a message that came during the swipe stands in its place', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
    const { rerender } = render(<Screen items={[update]} />)
    touch('pointerdown', 200)
    touch('pointermove', 185)
    rerender(<Screen items={[update, contact('a')]} />)
    touch('pointermove', 80)
    touch('pointerup', 80)
    expect(titles()).toEqual(['Atemschutz überfällig'])
    const { transform, opacity } = document.querySelector<HTMLElement>('.ml')!.style
    expect({ transform, opacity }).toEqual({ transform: '', opacity: '' })
  })

  it('a strip that ends mid-swipe lets go: the finger comes up elsewhere, the next swipe works', () => {
    const { rerender } = render(<Screen items={[contact('a')]} />)
    touch('pointerdown', 200)
    touch('pointermove', 185)
    rerender(<Screen items={[]} />)
    touch('pointerup', 150, document.body)
    rerender(<Screen items={[contact('a')]} />)
    expect(titles()).toHaveLength(1)
    swipe(140)
    expect(titles()).toEqual([])
  })

  it('a flick is enough, bringing it back is not a push', () => {
    expect(isFoldPush(20, 0.8, 100)).toBe(true)
    expect(isFoldPush(20, 0.1, 100)).toBe(false)
    expect(isFoldPush(60, -0.8, 100)).toBe(false)
  })
})
