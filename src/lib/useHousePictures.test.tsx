// @vitest-environment jsdom
// The pictures of the house: whose they are, and what stands in for a tile this device does not have
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { House } from './house'
import { useHousePictures } from './useHousePictures'

const composeTiles = vi.hoisted(() => vi.fn<(url: string, clip: unknown, side: number) => Promise<HTMLCanvasElement | null>>())
const planRegionUrl = vi.hoisted(() => vi.fn(() => Promise.reject(new Error('offline'))))
vi.mock('./planTileRaster', () => ({ composeTiles }))
vi.mock('./pdfRaster', async (real) => ({ ...(await real<typeof import('./pdfRaster')>()), planRegionUrl }))

beforeEach(() => { composeTiles.mockReset(); planRegionUrl.mockClear() })
const house = (url: string): House => ({
  storeys: [{ floor: 0, section: [], drawings: [{ key: '0', url, clip: [0, 0, 1, 1], shape: 1, corners: [[0, 0], [1, 0], [0, 1]] }] }],
} as unknown as House)

it('another building does not show the plans of the one before, even when its own are not here', async () => {
  composeTiles.mockImplementation((url) => (url.includes('/a') ? Promise.resolve(document.createElement('canvas')) : Promise.reject(new Error('offline'))))
  const { result, rerender } = renderHook(({ h }) => useHousePictures(h, 0), { initialProps: { h: house('/a') } })
  await waitFor(() => expect(result.current.pictures.size).toBe(1))
  rerender({ h: house('/b') })
  expect(result.current.pictures.size).toBe(0)
  await waitFor(() => expect(result.current.missing).toEqual([0]))
  expect(result.current.pictures.size).toBe(0)
})

it('takes softer tiles before it asks for the PDF', async () => {
  const sides: number[] = []
  composeTiles.mockImplementation((_url, _clip, side) => { sides.push(side); return sides.length > 3 ? Promise.resolve(document.createElement('canvas')) : Promise.reject(new Error('tile 504')) })
  const { result } = renderHook(() => useHousePictures(house('/a'), 0))
  await waitFor(() => expect(result.current.pictures.size).toBe(1))
  expect(sides[3]).toBe(sides[0] / 8)
  expect(planRegionUrl).not.toHaveBeenCalled()
})
