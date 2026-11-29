// @vitest-environment jsdom
/**
 * The pinch-then-pan gesture on the georef capture layer (GeorefBoardLayer).
 *
 * ⚠️ Regression for the post-pinch jump (29.08.): `down()` snapshots the board's position once,
 * but a pinch keeps moving the board through `zoomTo`. When the second finger lifted, the
 * surviving finger's `move()` panned on from the STALE pre-pinch origin — the sheet, crosses and
 * all, snapped back on the very first sample. `up()` now re-baselines the gesture onto the
 * current view and the surviving pointer, which is exactly what these tests pin.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import { GeorefBoardLayer, GeorefPopoverCard, type PlanViewApi } from './GeorefMode'
import { appConfig } from '../config/appConfig'
import { confirmDialog } from '../lib/ui'
import type { GeorefPair } from '../lib/georef'
import { GEOREF_OFF, georefDispatch, georefSnapshot, resetGeorefMode, useGeorefEscape, type GeorefModeState } from '../lib/georefMode'
import pv from './PdfViewport.module.css'

vi.mock('../lib/ui', async (orig) => ({ ...(await orig<typeof import('../lib/ui')>()), confirmDialog: vi.fn() }))

beforeAll(() => {
  // jsdom has neither pointer capture nor a layout engine — the capture layer needs both stubs
  Element.prototype.setPointerCapture ??= () => {}
  Element.prototype.releasePointerCapture ??= () => {}
})
afterEach(() => { cleanup(); resetGeorefMode(); vi.restoreAllMocks(); vi.mocked(confirmDialog).mockReset() })

const ARMED: GeorefModeState = { ...GEOREF_OFF, planId: 'modul2', want: 'plan' }

/** A PlanViewApi whose zoomTo MOVES the board — the premise of the stale-origin bug. */
const makeView = () => {
  const scaleRef = { current: 1 }
  const posRef = { current: { x: 0, y: 0 } }
  const applyView = vi.fn((scale: number, pos: { x: number; y: number }) => {
    scaleRef.current = scale; posRef.current = pos
  })
  const zoomTo = vi.fn(() => { scaleRef.current = 2; posRef.current = { x: -50, y: -30 } })
  const view: PlanViewApi = {
    toNorm: () => null,
    applyView, zoomTo, scaleRef, posRef,
    canvasEl: document.createElement('div'),
    boardRef: { current: null },
  }
  return { view, applyView, zoomTo }
}

const renderCapture = (view: PlanViewApi) => {
  const { container } = render(
    <GeorefBoardLayer pairs={[]} mode={ARMED} armed sW={1000} sH={500} view={view} />,
  )
  // with no pairs, no queue and no aim, the capture overlay is the component's only element
  return container.querySelector('div')!
}

/**
 * ONE magnifier at a time (15.09.2026). The admin pairing stands the sheet and the map side by
 * side under a single pointer, and each half kept its own last aim — so both loupes were up at
 * once, one of them over a pane nobody was pointing at. The sheet's half of the rule: it is up
 * while the pointer is on the sheet and while the sheet has the turn, and down otherwise.
 */
it('takes the sheet’s magnifier down when the pointer leaves it or the map takes the turn', () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), clearRect: vi.fn() } as unknown as CanvasRenderingContext2D)
  const { view } = makeView()
  const board = document.createElement('div')
  vi.spyOn(board, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 500))
  view.boardRef.current = board
  view.toNorm = (x: number, y: number) => [x / 1000, y / 500]
  const loupe = () => document.body.querySelector('canvas')
  const { container, rerender } = render(<GeorefBoardLayer pairs={[]} mode={ARMED} armed sW={1000} sH={500} view={view} />)
  const capture = container.querySelector('div')!
  // hovering the sheet — the loupe is what says which pixel a tap would take
  fireEvent.pointerMove(capture, { pointerId: 1, pointerType: 'mouse', clientX: 400, clientY: 250 })
  expect(loupe()).toBeTruthy()
  // …and the pointer moves on to the map half: this one goes down before the other comes up
  // (⚠️ `pointerOut`, not `pointerLeave` — React synthesizes the leave from the out event)
  fireEvent.pointerOut(capture, { pointerId: 1, pointerType: 'mouse' })
  expect(loupe()).toBeFalsy()
  // back on the sheet, and it is the sheet's turn again
  fireEvent.pointerMove(capture, { pointerId: 1, pointerType: 'mouse', clientX: 300, clientY: 200 })
  expect(loupe()).toBeTruthy()
  // the map has the turn: no magnifier over a sheet nobody is aiming at
  rerender(<GeorefBoardLayer pairs={[]} mode={{ ...ARMED, want: 'map' }} armed sW={1000} sH={500} view={view} />)
  expect(loupe()).toBeFalsy()
})

/**
 * ONE magnifier, the same on both halves (15.09.2026). In the admin's full-screen editor the
 * sheet and the map stand side by side, so the sheet's loupe is an inset in its own PANE – the
 * map's is the same inset in its pane, and the shared rule lives in one CSS block. Portalling it
 * to the body instead would leave `position: absolute` measuring the document.
 */
it('puts the sheet’s magnifier into its own pane where both halves share one inset', () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), clearRect: vi.fn() } as unknown as CanvasRenderingContext2D)
  const { view } = makeView()
  const pane = document.body.appendChild(document.createElement('div'))
  pane.append(view.canvasEl!)
  const board = document.createElement('div')
  vi.spyOn(board, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 500))
  view.boardRef.current = board
  view.toNorm = (x: number, y: number) => [x / 1000, y / 500]
  const { container } = render(<GeorefBoardLayer pairs={[]} mode={{ ...ARMED, loupe: 'inset' }} armed sW={1000} sH={500} view={view} />)
  fireEvent.pointerMove(container.querySelector('div')!, { pointerId: 1, pointerType: 'mouse', clientX: 400, clientY: 250 })
  expect(pane.querySelector('canvas')).toBeTruthy()
  pane.remove()
})

it('repaints a stationary plan loupe when the cold PDF canvas arrives', async () => {
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, clearRect: vi.fn(), fillRect: vi.fn() } as unknown as CanvasRenderingContext2D)
  const { view } = makeView()
  const board = document.createElement('div')
  const base = document.createElement('canvas')
  base.className = pv['wb-pdf-base']
  base.width = 0; base.height = 0
  board.append(base)
  const bounds = new DOMRect(100, 200, 1000, 500)
  vi.spyOn(board, 'getBoundingClientRect').mockReturnValue(bounds)
  vi.spyOn(base, 'getBoundingClientRect').mockReturnValue(bounds)
  view.boardRef.current = board
  renderCapture(view)
  const loupe = document.body.querySelector('canvas')!
  Object.defineProperties(loupe, { clientWidth: { value: 124 }, clientHeight: { value: 124 } })
  expect(drawImage).not.toHaveBeenCalled()
  // PdfViewport fills these dimensions and paints asynchronously, without changing
  // the aim or any GeorefBoardLayer prop. The inset must wake up by itself.
  base.width = 2000; base.height = 1000
  await waitFor(() => expect(drawImage).toHaveBeenCalled())
  expect(drawImage.mock.calls[drawImage.mock.calls.length - 1]?.[0]).toBe(base)
})

/**
 * The loupe on a TILED plan (27.10.2026, owner's iPhone: «it doesn't actually show the zoom
 * inset»). PlanTileLayer draws the sheet as `<img>` tiles and the board holds no canvas at all —
 * the loupe looked for one, found none, and stayed an empty (on the night theme black) circle.
 */
it('magnifies a plan drawn from tiles', async () => {
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, clearRect: vi.fn(), fillRect: vi.fn() } as unknown as CanvasRenderingContext2D)
  const { view } = makeView()
  const board = document.createElement('div')
  const tile = document.createElement('img')
  tile.className = pv['wb-tile']
  Object.defineProperties(tile, { complete: { value: true }, naturalWidth: { value: 512 }, naturalHeight: { value: 512 } })
  board.append(tile)
  vi.spyOn(board, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 500))
  vi.spyOn(tile, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 500))
  view.boardRef.current = board
  renderCapture(view)
  const loupe = document.body.querySelector('canvas') as HTMLCanvasElement
  Object.defineProperties(loupe, { clientWidth: { value: 124 }, clientHeight: { value: 124 } })
  await waitFor(() => expect(drawImage).toHaveBeenCalled())
  expect(drawImage.mock.calls.some((c) => c[0] === tile)).toBe(true)
})

describe('the capture layer after a pinch ends', () => {
  it('pans on from the post-pinch board position, not the pre-pinch snapshot', () => {
    const { view, applyView, zoomTo } = makeView()
    const capture = renderCapture(view)
    // finger 1 down → the gesture snapshots the board at (0,0)
    fireEvent.pointerDown(capture, { pointerId: 1, clientX: 100, clientY: 100 })
    // finger 2 joins → pinch; the board zooms AND moves under both fingers
    fireEvent.pointerDown(capture, { pointerId: 2, clientX: 200, clientY: 100 })
    fireEvent.pointerMove(capture, { pointerId: 2, clientX: 300, clientY: 100 })
    expect(zoomTo).toHaveBeenCalled() // the board now stands at (-50,-30), scale 2
    // finger 2 lifts → the gesture must re-baseline onto the moved board
    fireEvent.pointerUp(capture, { pointerId: 2, clientX: 300, clientY: 100 })
    // finger 1 pans on, +30px past the slop: the pan continues from (-50,-30) —
    // the stale origin would have snapped the sheet to (30,0)
    fireEvent.pointerMove(capture, { pointerId: 1, clientX: 130, clientY: 100 })
    expect(applyView).toHaveBeenLastCalledWith(2, { x: -20, y: -30 })
  })

  it('never turns the surviving finger’s release into a placement', () => {
    // the REAL store this time, so a stray planTap would be visible in its slots
    georefDispatch({ type: 'start', planId: 'modul2', pairs: [], aspect: 2 })
    const { view } = makeView()
    view.toNorm = () => [0.5, 0.5] // every release is ON the sheet — only the multi flag protects
    const capture = renderCapture(view)
    fireEvent.pointerDown(capture, { pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerDown(capture, { pointerId: 2, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(capture, { pointerId: 2, clientX: 200, clientY: 100 })
    // a gesture that was ever a pinch is `multi` for good — lifting the first finger without
    // further travel must not read as a tap
    fireEvent.pointerUp(capture, { pointerId: 1, clientX: 100, clientY: 100 })
    expect(georefSnapshot().slots).toHaveLength(0)
    // …while a genuine fresh tap still places: the guard above is the pinch flag, not a dead layer
    fireEvent.pointerDown(capture, { pointerId: 3, clientX: 100, clientY: 100 })
    fireEvent.pointerUp(capture, { pointerId: 3, clientX: 100, clientY: 100 })
    expect(georefSnapshot().slots).toHaveLength(1)
  })
})

/**
 * «Punkt entfernen» on ONE cross (UX sweep 29.11.2026, add.35): a station sheet's points are shared
 * by every Einsatz and nothing takes them back, so removing a pair there asks first – as the bulk
 * reset does. An Einsatz's own binding stays immediate (↶), and so does a dangling half.
 */
describe('the cross popover’s «Punkt entfernen»', () => {
  const PAIRS: GeorefPair[] = [
    { plan: { x: 0.1, y: 0.1 }, lngLat: { lng: 7.55, lat: 47.51 } },
    { plan: { x: 0.9, y: 0.8 }, lngLat: { lng: 7.56, lat: 47.52 } },
  ]
  const start = (storageKey: string) => {
    georefDispatch({ type: 'start', planId: 'modul2', storageKey, pairs: PAIRS, aspect: 1 })
    georefDispatch({ type: 'select', idx: 0, side: 'plan' })
  }
  const removeFirst = () => {
    const { getByText, unmount } = render(<GeorefPopoverCard mode={georefSnapshot()} idx={0} side="plan" />)
    fireEvent.click(getByText(appConfig.copy.whiteboard.georef.removePoint))
    unmount()
  }

  it('asks first on a station sheet, and «Abbrechen» keeps the pair', async () => {
    vi.mocked(confirmDialog).mockResolvedValueOnce(false)
    start('modul2')
    removeFirst()
    await waitFor(() => expect(confirmDialog).toHaveBeenCalledOnce())
    expect(vi.mocked(confirmDialog).mock.calls[0][0]).toMatchObject({ danger: true, confirmLabel: appConfig.copy.whiteboard.georef.removePoint })
    await Promise.resolve()
    expect(georefSnapshot().pairs).toHaveLength(2)
  })

  it('removes the pair on a station sheet once the ask is answered', async () => {
    vi.mocked(confirmDialog).mockResolvedValueOnce(true)
    start('modul2')
    removeFirst()
    await waitFor(() => expect(georefSnapshot().pairs).toHaveLength(1))
  })

  it.each(['incident:b1', 'admin:review-1'])('removes at once on an Einsatz binding (↶) and in the admin draft (%s)', (key) => {
    start(key)
    removeFirst()
    expect(confirmDialog).not.toHaveBeenCalled()
    expect(georefSnapshot().slots).toHaveLength(1)
  })
})

// UX pattern sweep 29.11.2026 (modes.8): the Passung's Esc asks the one guard every surface key
// asks (lib/hotkeys · keyOwnedElsewhere) – a menu open over it keeps its Esc, the mode stays
describe('useGeorefEscape', () => {
  it('leaves a focused menu its Esc; with the focus on the board it ends the mode', () => {
    georefDispatch({ type: 'start', planId: 'modul2', pairs: [], aspect: 1.4 })
    renderHook(() => useGeorefEscape(true))
    const { getByRole } = render(<div role="menu"><button role="menuitem">Behalten</button></div>)
    fireEvent.keyDown(getByRole('menuitem'), { key: 'Escape' })
    expect(georefSnapshot().planId).toBe('modul2')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(georefSnapshot().planId).toBeNull()
  })
})
