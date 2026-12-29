import { describe, expect, it } from 'vitest'
import type { LngLat } from '../types'
import { addPlace, bounds, edgeAt, fromGeo, insertPoint, middle, movePlace, removePoint, simplify, toGeo, type Ring } from './area'

const square: Ring = [[8, 47], [8.02, 47], [8.02, 47.02], [8, 47.02]]

describe('the area in the editor', () => {
  it('brings a boundary down to points a finger can move, and keeps its corners', () => {
    const dense = square.flatMap(([x, y], i): Ring => {
      const [nx, ny] = square[(i + 1) % 4]
      return Array.from({ length: 50 }, (_, k): LngLat => [x + ((nx - x) * k) / 50, y + ((ny - y) * k) / 50])
    })
    const few = simplify(dense, 12)
    expect(few).toHaveLength(12)
    for (const corner of square) expect(few).toContainEqual(corner)
  })

  it('goes to GeoJSON closed and comes back the same', () => {
    const geo = toGeo([square])
    expect(geo.coordinates[0][0]).toHaveLength(5)
    expect(fromGeo(geo)).toEqual([square])
  })

  it('leaves three points at least', () => {
    const three = removePoint([square], 0, 1)
    expect(three[0]).toHaveLength(3)
    expect(removePoint(three, 0, 0)).toBe(three)
  })

  it('puts a point between the two ends of its edge, also on the closing one', () => {
    expect(insertPoint([square], 0, 1, [8.02, 47.01])[0][2]).toEqual([8.02, 47.01])
    expect(insertPoint([square], 0, 3, [8, 47.01])[0].slice(-1)[0]).toEqual([8, 47.01])
  })

  it('adds a place of its own and moves it as a whole', () => {
    const [, place] = addPlace([square], [8.1, 47.1], 400)
    expect(middle(place)).toEqual([expect.closeTo(8.1), expect.closeTo(47.1)])
    expect(middle(movePlace([square], 0, [0.01, 0])[0])).toEqual([expect.closeTo(8.02), expect.closeTo(47.01)])
    expect(bounds([square, place])?.[0]).toEqual([8, 47])
  })

  it('finds the edge under a finger, and none beside it', () => {
    const px: [number, number][][] = [[[0, 0], [100, 0], [100, 100], [0, 100]]]
    expect(edgeAt(px, [50, 10], 22)).toEqual({ ring: 0, edge: 0 })
    expect(edgeAt(px, [5, 50], 22)).toEqual({ ring: 0, edge: 3 })
    expect(edgeAt(px, [50, 50], 22)).toBeNull()
  })
})
