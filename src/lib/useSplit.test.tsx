// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SplitEdge } from '../components/SplitEdge'
import { usePageQuery, PageWidth } from './pageWidth'
import { loadPrefs, savePrefs } from './prefs'
import { moveToSide } from './splitView'
import { useSplit } from './useSplit'
import type { WorkspaceMode } from '../workspace/types'

let width = 3440
const resize = (to: number) => act(() => { width = to; vi.stubGlobal('innerWidth', to); window.dispatchEvent(new Event('resize')) })
beforeEach(() => {
  width = 3440
  vi.stubGlobal('innerWidth', width)
  vi.stubGlobal('matchMedia', (q: string) => ({
    get matches() { return width >= Number(/min-width: (\d+)px/.exec(q)?.[1] ?? Infinity) }, addEventListener: () => {}, removeEventListener: () => {},
  }))
  savePrefs({ ...loadPrefs(), splitWidth: undefined })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function Page() {
  const wide = usePageQuery('(min-width: 1920px)')
  return <><input aria-label="Notiz" /><p>{wide ? 'weit' : 'eng'}</p></>
}
function Shell({ mode: first = 'atemschutz', alone = false }: { mode?: WorkspaceMode; alone?: boolean }) {
  const [mode, setMode] = useState<WorkspaceMode>(first)
  const split = useSplit(mode, alone, () => setMode('map'))
  return (
    <div className="app">
      <PageWidth.Provider value={split.px}><div className="page-pane">{mode !== 'map' && <Page />}</div></PageWidth.Provider>
      {split.layout && <SplitEdge at={split.layout} go={split.go} />}
      <div className="map-pane"><button>Linie</button></div>
      <output>{`${mode} ${split.layout} ${split.side}`}</output>
      <button onClick={() => setMode('plans')}>Modul 1</button>
    </div>
  )
}
const state = () => screen.getByRole('status').textContent
const edge = () => screen.getByRole('separator')

test('the arrows step the edge, the device keeps the step, and one step past narrow closes the page', () => {
  render(<Shell />)
  expect(state()).toBe('atemschutz narrow page')
  fireEvent.keyDown(edge(), { key: 'ArrowRight' })
  expect(state()).toBe('atemschutz half page')
  expect(edge().getAttribute('aria-valuenow')).toBe('50')
  expect(loadPrefs().splitWidth).toBe('half')
  fireEvent.click(screen.getByLabelText('Seite schmaler'))
  fireEvent.click(screen.getByLabelText('Nur Karte'))
  expect(state()).toBe('map null page')
  expect(document.documentElement.dataset.split).toBeUndefined()
})

test('a plan opens at half and its step is not the pages’', () => {
  render(<Shell />)
  fireEvent.click(screen.getByText('Modul 1'))
  expect(state()).toBe('plans half page')
  fireEvent.keyDown(edge(), { key: 'ArrowRight' })
  expect(state()).toBe('plans full page')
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
  expect(state()).toBe('atemschutz narrow page')
  expect(screen.getByLabelText('Notiz')).toBe(field)
  expect([field.value, document.activeElement]).toEqual(['Keller', field])
})

test('the keys go to the side pressed last', () => {
  render(<Shell />)
  fireEvent.pointerDown(screen.getByText('Linie'))
  expect(state()).toBe('atemschutz narrow map')
  fireEvent.pointerDown(edge()) // the edge is neither side
  expect(state()).toBe('atemschutz narrow map')
  fireEvent.pointerDown(screen.getByLabelText('Notiz'))
  expect(state()).toBe('atemschutz narrow page')
})

test('a drag moves only the edge until it is let go, and never clicks the arrow it began on', () => {
  Element.prototype.setPointerCapture = () => {}
  render(<Shell />)
  const seam = edge().parentElement!.parentElement!
  fireEvent.pointerDown(screen.getByLabelText('Seite breiter'), { clientX: 1040, pointerId: 1, button: 0 })
  fireEvent.pointerMove(seam, { clientX: 3000, pointerId: 1 })
  expect(seam.style.translate).toBe('680px 0') // no further than the next step
  expect(state()).toBe('atemschutz narrow page')
  fireEvent.pointerUp(seam, { clientX: 3000, pointerId: 1 })
  expect(state()).toBe('atemschutz half page')
  expect(seam.style.translate).toBe('')
})

test('a jump to the Karte only hands over the keys while it is in sight', () => {
  render(<Shell />)
  let there = false
  act(() => { there = moveToSide('map') })
  expect([there, state()]).toEqual([true, 'atemschutz narrow map'])
  fireEvent.keyDown(edge(), { key: 'ArrowRight' }); fireEvent.keyDown(edge(), { key: 'ArrowRight' })
  expect(moveToSide('map')).toBe(false) // the full page covers it: the caller has to go there
})
