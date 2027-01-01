// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SplitEdge } from '../components/SplitEdge'
import { usePageQuery, PageWidth } from './pageWidth'
import { loadPrefs, savePrefs } from './prefs'
import { moveToSide } from './splitView'
import { useSplit } from './useSplit'
import type { WorkspaceMode } from '../workspace/types'

let width = 3440
let motion = false
const resize = (to: number) => act(() => { width = to; vi.stubGlobal('innerWidth', to); window.dispatchEvent(new Event('resize')) })
beforeEach(() => {
  width = 3440
  motion = false
  vi.stubGlobal('innerWidth', width)
  vi.stubGlobal('matchMedia', (q: string) => ({ // (reduced motion: nothing glides)
    get matches() { return q.includes('reduced-motion') ? !motion : width >= Number(/min-width: (\d+)px/.exec(q)?.[1] ?? Infinity) }, addEventListener: () => {}, removeEventListener: () => {},
  }))
  savePrefs({ ...loadPrefs(), splitWidth: undefined, splitFull: undefined })
})
Element.prototype.setPointerCapture = () => {}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

function Page() {
  const wide = usePageQuery('(min-width: 1920px)')
  return <><input aria-label="Notiz" /><p>{wide ? 'weit' : 'eng'}</p></>
}
function Shell({ mode: first = 'atemschutz', alone = false }: { mode?: WorkspaceMode; alone?: boolean }) {
  const [mode, setMode] = useState<WorkspaceMode>(first)
  const split = useSplit(mode, alone, false, () => setMode('map'))
  return (
    <div className="app">
      <PageWidth.Provider value={split.px}><div className="page-pane">{mode !== 'map' && <Page />}</div></PageWidth.Provider>
      {split.layout && <SplitEdge key={mode} split={split} page="Trupps" />}
      <div className="map-pane"><button>Linie</button></div>
      <output>{`${mode} ${split.layout === 'beside' ? split.px : split.layout} ${split.side}`}</output>
      <button onClick={() => setMode('plans')}>Modul 1</button>
    </div>
  )
}
const state = () => screen.getByRole('status').textContent
const edge = () => screen.getByRole('separator')

const splitX = () => document.documentElement.style.getPropertyValue('--split-x')
const press = (...keys: string[]) => { keys.forEach((key) => fireEvent.keyDown(edge(), { key })); fireEvent.keyUp(edge(), { key: keys[keys.length - 1] }) }
const drag = (from: number, ...to: number[]) => {
  fireEvent.pointerDown(edge(), { clientX: from, pointerId: 1, button: 0 })
  to.forEach((clientX) => fireEvent.pointerMove(edge(), { clientX, pointerId: 1 }))
}
const drop = () => fireEvent.pointerUp(edge(), { pointerId: 1 })

test('a drag moves the panes at once and renders nothing until it is let go, then the device keeps the width', () => {
  render(<Shell />)
  drag(1044, 1300, 1504)
  expect([splitX(), state()]).toEqual(['1500px', 'atemschutz 1040 page'])
  drop()
  expect([splitX(), state()]).toEqual(['1500px', 'atemschutz 1500 page'])
  expect(loadPrefs()).toMatchObject({ splitWidth: 1500, splitFull: false })
  expect(document.documentElement.dataset.splitLive).toBeUndefined()
})

test('the Verlauf lies on the Karte only beside a page, and not where it has a column of its own', () => {
  const on = (screen: number, mode: WorkspaceMode, verlauf: boolean) => {
    vi.stubGlobal('innerWidth', width = screen)
    const { result, unmount } = renderHook(() => useSplit(mode, false, verlauf, () => {}))
    unmount()
    return result.current.verlaufOnMap
  }
  expect([on(2200, 'anwesenheit', true), on(2560, 'anwesenheit', true)]).toEqual([true, true])
  // shut, the Karte alone, a third column, a tablet
  expect([on(2200, 'anwesenheit', false), on(2200, 'map', true), on(3000, 'anwesenheit', true), on(1180, 'anwesenheit', true)]).toEqual([false, false, false, false])
})

test('a page’s own breakpoint follows the edge while it moves', () => {
  render(<Shell />)
  drag(1040, 2000)
  expect(screen.getByText('weit')).toBeTruthy()
  drag(2000, 1400)
  expect(screen.getByText('eng')).toBeTruthy()
})

test('past the ends the word at the edge says what letting go does', () => {
  render(<Shell />)
  drag(1040, 1500); drop()
  drag(1500, 3200)
  expect(edge().textContent).toBe('Loslassen: nur Trupps')
  drop()
  expect(state()).toBe('atemschutz full page')
  fireEvent.click(screen.getByLabelText('Karte daneben zeigen'))
  expect(state()).toBe('atemschutz 1500 page')
  drag(1500, 700)
  expect(edge().textContent).toBe('Loslassen: nur Karte')
  drop()
  expect(state()).toBe('map null page')
  expect([document.documentElement.dataset.split, splitX()]).toEqual([undefined, ''])
  expect(loadPrefs().splitWidth).toBe(1500) // the next page opens there
})

test('Escape takes a drag back; a pointer that is lost leaves the edge where it is seen and closes nothing', () => {
  render(<Shell />)
  drag(1040, 1600)
  fireEvent.keyDown(document.body, { key: 'Escape' })
  expect([splitX(), state(), edge().getAttribute('aria-valuenow')]).toEqual(['1040px', 'atemschutz 1040 page', '1040'])
  drop()
  drag(1040, 1600, 600)
  fireEvent.blur(window)
  expect(state()).toBe('atemschutz 1040 page')
  drag(1040, 1600)
  fireEvent.lostPointerCapture(edge(), { pointerId: 1 })
  expect(state()).toBe('atemschutz 1600 page')
})

test('another page that opens during a drag ends it', () => {
  render(<Shell />)
  drag(1040, 1600)
  fireEvent.click(screen.getByText('Modul 1'))
  expect([state(), splitX(), document.documentElement.dataset.splitLive]).toEqual(['plans 1720 page', '1720px', undefined])
})

test('a window that changes during a drag ends it where the edge is seen', async () => {
  render(<Shell />)
  drag(1040, 2800); drop()
  drag(2800, 1500)
  await act(async () => resize(2560))
  expect([state(), splitX(), document.documentElement.dataset.splitLive]).toEqual(['atemschutz 1500 page', '1500px', undefined])
  fireEvent.pointerMove(edge(), { clientX: 1200, pointerId: 1 }) // the old hand moves nothing any more
  expect(splitX()).toBe('1500px')
})

test('…and says the width it rests at, when the window has no room for the one it was left at', async () => {
  resize(2560)
  render(<Shell />)
  drag(1040, 1560); drop()
  drag(1560, 1800)
  await act(async () => resize(2200))
  expect([state(), edge().getAttribute('aria-valuenow'), edge().getAttribute('aria-valuetext')]).toEqual(['atemschutz 1560 page', '1560', 'Seite 71 % breit'])
})

test('on the way to the page alone the messages already stand as there, on a free way over the Karte', () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
  motion = true
  const lane = () => 'splitLane' in document.documentElement.dataset
  render(<Shell />)
  drag(1040, 3300)
  expect(lane()).toBe(true)
  drop()
  expect([lane(), state()]).toEqual([false, 'atemschutz 1040 page']) // gliding
  act(() => { vi.advanceTimersByTime(400) })
  expect(state()).toBe('atemschutz full page')
  fireEvent.click(screen.getByLabelText('Karte daneben zeigen'))
  expect([lane(), state()]).toEqual([false, 'atemschutz 1040 page'])
  act(() => { vi.advanceTimersByTime(400) })
  expect(lane()).toBe(true)
})

test('a second finger that comes and goes leaves the drag to the first', () => {
  render(<Shell />)
  drag(1040, 1500)
  fireEvent.pointerDown(edge(), { clientX: 1500, pointerId: 2, button: 0 })
  fireEvent.lostPointerCapture(edge(), { pointerId: 2 })
  fireEvent.pointerCancel(edge(), { pointerId: 2 })
  fireEvent.pointerMove(edge(), { clientX: 1800, pointerId: 1 })
  expect([splitX(), state()]).toEqual(['1800px', 'atemschutz 1040 page'])
})

test('number and words of the separator follow a held key together, and go back together', () => {
  render(<Shell />)
  const said = () => [edge().getAttribute('aria-valuenow'), edge().getAttribute('aria-valuetext')]
  for (let k = 0; k < 17; k++) fireEvent.keyDown(edge(), { key: 'ArrowRight' })
  expect(said()).toEqual(['1720', 'Seite 50 % breit'])
  fireEvent.keyDown(edge(), { key: 'Escape' })
  expect(said()).toEqual(['1040', 'Seite 30 % breit'])
})

test('the keys: arrows by 40, Home and End to its ends, Enter to half', () => {
  render(<Shell />)
  press('ArrowRight', 'ArrowRight')
  expect(state()).toBe('atemschutz 1120 page')
  expect(edge().getAttribute('aria-valuenow')).toBe('1120')
  press('ArrowLeft')
  expect(state()).toBe('atemschutz 1080 page')
  press('End')
  expect(state()).toBe('atemschutz 2800 page')
  press('Home')
  expect(state()).toBe('atemschutz 1040 page')
  press('Enter')
  expect(state()).toBe('atemschutz 1720 page')
  expect(loadPrefs().splitWidth).toBe('half')
})

test('a plan opens at half and its edge is not the pages’', () => {
  render(<Shell />)
  fireEvent.click(screen.getByText('Modul 1'))
  expect(state()).toBe('plans 1720 page')
  press('ArrowRight')
  expect(state()).toBe('plans 1760 page')
  expect(loadPrefs().splitWidth).toBeUndefined()
})

test('a window that gets too small turns the page into the full page of a smaller screen, with what was typed', () => {
  render(<Shell />)
  const field = screen.getByLabelText<HTMLInputElement>('Notiz')
  field.value = 'Keller'; field.focus()
  expect(screen.getByText('eng')).toBeTruthy()
  resize(2100)
  expect(state()).toBe('atemschutz null page')
  expect(screen.getByText('weit')).toBeTruthy() // the screen counts again
  resize(2560)
  expect(state()).toBe('atemschutz 1040 page')
  expect(screen.getByLabelText('Notiz')).toBe(field)
  expect([field.value, document.activeElement]).toEqual(['Keller', field])
})

test('the keys go to the side pressed last', () => {
  render(<Shell />)
  fireEvent.pointerDown(screen.getByText('Linie'))
  expect(state()).toBe('atemschutz 1040 map')
  fireEvent.pointerDown(edge()) // the edge is neither side
  expect(state()).toBe('atemschutz 1040 map')
  fireEvent.pointerDown(screen.getByLabelText('Notiz'))
  expect(state()).toBe('atemschutz 1040 page')
})

test('a jump to the Karte only hands over the keys while it is in sight', () => {
  render(<Shell />)
  let there = false
  act(() => { there = moveToSide('map') })
  expect([there, state()]).toEqual([true, 'atemschutz 1040 map'])
  drag(1040, 3400); drop()
  expect(moveToSide('map')).toBe(false) // the full page covers it: the caller has to go there
})
