import { expect, it } from 'vitest'
import { inkOutline } from './inkOutline'

/** white paper with black rectangles [x0, y0, x1, y1] on it, edges included */
const sheet = (w: number, h: number, ...boxes: [number, number, number, number][]) => {
  const data = new Uint8ClampedArray(w * h * 4).fill(255)
  for (const [x0, y0, x1, y1] of boxes) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) data.set([0, 0, 0], (y * w + x) * 4)
  return { data, width: w, height: h }
}

it('follows the building and leaves the label beside it out', () => {
  const xs = (inkOutline(sheet(100, 100, [20, 20, 79, 59], [2, 90, 6, 92])) ?? []).flat()
  expect([Math.min(...xs), Math.max(...xs)]).toEqual([0.2, 0.8])
})
it('two wings are one building', () => {
  const out = inkOutline(sheet(100, 100, [10, 10, 30, 89], [60, 10, 89, 89])) ?? []
  expect([Math.min(...out.map((p) => p[0])), Math.max(...out.map((p) => p[0]))]).toEqual([0.1, 0.9])
})
it('an empty sheet has none', () => { expect(inkOutline(sheet(20, 20))).toBeNull() })
