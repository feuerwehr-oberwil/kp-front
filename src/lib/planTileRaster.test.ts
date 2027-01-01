// @vitest-environment jsdom
// The pictures composed from tiles: who waits how long, what a cancelled one leaves, which level stands in
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { House } from './house'
import { composeTiles } from './planTileRaster'
import { dropTileManifest, tileSource } from './planTiles'
import { useHousePictures } from './useHousePictures'

const planRegionUrl = vi.hoisted(() => vi.fn(() => Promise.reject(new Error('offline'))))
vi.mock('./pdfRaster', async (real) => ({ ...(await real<typeof import('./pdfRaster')>()), planRegionUrl }))

const URL = '/api/reference/plans/x/file?v=3'
const level = (z: number) => ({ z, width: 250 * 2 ** z, height: 250 * 2 ** z, cols: Math.ceil((250 * 2 ** z) / 512), rows: Math.ceil((250 * 2 ** z) / 512) })
const manifest = { tileSize: 512, complete: true, pages: [{ page: 0, widthPt: 800, heightPt: 800, levels: [0, 1, 2, 3].map(level) }] }
/** what a tile request answers; the manifest is always here */
let tile: (url: string, init?: RequestInit) => Promise<Response>
const asked: { url: string; signal?: AbortSignal | null }[] = []
/** every canvas made, and how many of them still hold pixels */
const made: HTMLCanvasElement[] = []
const live = () => made.filter((c) => c.width * c.height > 0).length
const ok = () => Promise.resolve({ ok: true, blob: () => Promise.resolve(new Blob([])) } as Response)
/** a link that stalls, and lets go when it is told to */
const stalled = (_url: string, init?: RequestInit) => new Promise<Response>((_ok, no) => init?.signal?.addEventListener('abort', () => no(new Error('aborted'))))

beforeEach(() => {
  asked.length = made.length = 0
  planRegionUrl.mockClear()
  const source = tileSource(URL)
  if (source) dropTileManifest(source)
  vi.stubGlobal('createImageBitmap', () => Promise.resolve({ close() {} }))
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (!url.includes('/tiles/3/')) return Promise.resolve(Response.json(manifest))
    asked.push({ url, signal: init?.signal })
    return tile(url, init)
  })
  const create = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((name: string) => {
    const el = create(name)
    if (el instanceof HTMLCanvasElement) made.push(el)
    return el
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillRect() {}, drawImage() {}, getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  } as unknown as null)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const house = (storeys: number, clip: [number, number, number, number]): House => ({
  storeys: Array.from({ length: storeys }, (_, floor) => ({ floor, section: [], drawings: [{ key: `${floor}`, url: URL, clip, shape: 1, corners: [[0, 0], [1, 0], [0, 1]] }] })),
  w: 1, h: 1, pivot: [0.5, 0.5], tileAR: 1,
})

it('the Karte waits for a slow tile as long as it takes', async () => {
  tile = ok
  await composeTiles(URL)
  expect(asked.length).toBeGreaterThan(0)
  expect(asked.every((a) => !a.signal)).toBe(true)
})

it('ten quick switches leave no picture behind, and ask the PDF for nothing', async () => {
  tile = stalled
  for (let i = 0; i < 10; i++) {
    const { unmount } = renderHook(() => useHousePictures(house(1, [0, 0, 1, 1]), 0))
    await waitFor(() => expect(asked.length).toBe(i + 1))
    unmount()
  }
  await waitFor(() => expect(live()).toBe(0))
  expect(asked.length).toBe(10)
  expect(planRegionUrl).not.toHaveBeenCalled()
})

it('without the sharp tiles it takes the next level that is here, down to the coarsest that shows walls', async () => {
  // half of the page: 1000, 500, 250 and 125 px of it in the levels – only the last is here
  tile = (url) => (/\/0\/\d+\/\d+$/.test(url) ? ok() : Promise.reject(new Error('offline')))
  const { result } = renderHook(() => useHousePictures(house(10, [0, 0, 0.5, 0.5]), 0))
  await waitFor(() => expect(result.current.pictures.size).toBe(10))
  expect(result.current.pictures.get('0')?.canvas.width).toBe(125)
  expect(planRegionUrl).not.toHaveBeenCalled()
})
