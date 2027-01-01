// @vitest-environment jsdom
// «Blätter | 3D»: when the Gebäude has a second face, and what brings the sheets back
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type { PlanDocument } from '../types'
import { packBuildingDoc, type FloorPackView } from '../lib/floorPackBinding'
import { loadHiddenFloors, saveHiddenFloors } from '../lib/floorPrefs'
import type { SymbolsApi } from '../lib/useSymbols'

vi.mock('../lib/housePicture', () => ({ housePicture: () => Promise.reject(new Error('offline')), freeCanvas: () => {} }))
vi.mock('./FloorPage', () => ({ FloorPage: () => null }))
import { Whiteboard } from './Whiteboard'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia = (media: string) => ({ matches: false, media, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })
})
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })

const gebaeude: PlanDocument = { id: 'gebaeude', code: 'Gebäude', title: 'Gebäude', subtitle: '', imageUrl: '', orientation: 'portrait', icon: 'floors', floorStack: true }
const pack = (joined: boolean): FloorPackView => ({
  floors: [0, 1].map((index) => ({ page: index, index, name: null })), aspect: 1.4, fit: null, frame: [0, 0, 1, 1], joined,
  tiles: Object.fromEntries([0, 1].map((f) => [f, [{ url: `/p${f}`, clip: [0, 0, 1, 1], shift: [0, 0], part: 0, name: null }]])),
})
const sym: SymbolsApi = { ready: true, error: false, reload: () => {}, order: [], symbols: [], byName: {} }
const no = () => {}
type BoardProps = ComponentProps<typeof Whiteboard>
const board = (props: Partial<BoardProps> = {}, joined = true) => (
  <Whiteboard plans={[gebaeude]} activeId="gebaeude" annos={[{ id: 't', kind: 'resource', text: 'Trupp 1', x: 0.5, y: 0.5, floor: 1 }]} onChange={no}
    building={packBuildingDoc(pack(true), [0, 0, 1, 1], 'b')} floorPack={pack(joined)} onSelectBuilding={no} onAddFloor={no} onRemoveFloor={no}
    sym={sym} onRecent={no} log={no} hist={{}} setHist={no} focus={null} incidentId="inc" {...props} />
)
const open3D = async () => { fireEvent.click(screen.getByRole('button', { name: '3D' })); return screen.findByTestId('house') }
const canvas = () => document.querySelector('.wb-canvas')

it('has no switch where a storey stands by guess', () => {
  render(board({}, false))
  expect(screen.queryByRole('button', { name: '3D' })).toBeNull()
  expect(canvas()).toBeTruthy()
})

it('opens on the storey with the Trupp, in the sheets’ place, and this device comes back to it', async () => {
  render(board())
  await open3D()
  expect(canvas()).toBeNull()
  expect(screen.getByRole('button', { name: /^1\. OG/ }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'EG' }))
  cleanup()
  render(board())
  await screen.findByTestId('house')
  expect(screen.getByRole('button', { name: 'EG' }).getAttribute('aria-pressed')).toBe('true')
})

it('«Blätter» unfolds the storey the house opened by itself', async () => {
  saveHiddenFloors('inc', [1])
  render(board())
  await open3D()
  expect(loadHiddenFloors('inc')).toEqual([1])
  fireEvent.click(screen.getByRole('button', { name: 'Blätter' }))
  expect(loadHiddenFloors('inc')).toEqual([])
})

it('a storey this building does not have: both views show the one that stands open instead', async () => {
  localStorage.setItem('kp.house.inc', '7')
  saveHiddenFloors('inc', [1])
  render(board())
  await screen.findByTestId('house')
  expect(screen.getByRole('button', { name: /^1\. OG/ }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Blätter' }))
  expect(loadHiddenFloors('inc')).toEqual([])
})

it('…and that one stays open while marks arrive on another', async () => {
  localStorage.setItem('kp.house.inc', '7')
  const { rerender } = render(board())
  await screen.findByTestId('house')
  rerender(board({ annos: [1, 2, 3].map((n) => ({ id: `t${n}`, kind: 'resource', text: `Trupp ${n}`, x: 0.5, y: 0.5, floor: 0 })) }))
  expect(screen.getByRole('button', { name: /^1\. OG/ }).getAttribute('aria-pressed')).toBe('true')
})

it('a tool brings the sheets back, and putting it down does not open the house again', async () => {
  render(board())
  await open3D()
  fireEvent.click(screen.getByRole('button', { name: 'Linie' }))
  expect(screen.queryByTestId('house')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Linie' }))
  expect(screen.queryByTestId('house')).toBeNull()
  expect(canvas()).toBeTruthy()
})

it('«Symbol» only visits the sheet: put down, the house is back on its storey', async () => {
  render(board())
  await open3D()
  fireEvent.click(screen.getByRole('button', { name: 'EG' }))
  fireEvent.click(screen.getByRole('button', { name: 'Symbol' }))
  expect(screen.queryByTestId('house')).toBeNull()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect((await screen.findByRole('button', { name: 'EG', hidden: true })).getAttribute('aria-pressed')).toBe('true')
})

it('«zeigen» leaves a house that this device came back to, one time', async () => {
  // the sheets go to the spot once they have a size
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700)
  const focus = { x: 0.5, y: 0.5, floor: 1, annoId: 't', nonce: 1 }
  render(board())
  await open3D()
  cleanup()
  render(board({ focus }))
  expect(canvas()).toBeTruthy()
  // another workspace counts from 1 again
  await open3D()
  cleanup()
  render(board({ focus: { ...focus } }))
  expect(canvas()).toBeTruthy()
})
