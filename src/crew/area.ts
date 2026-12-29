// The member's area as the editor holds it: places, each a ring of points without the closing one.
// The station's boundary has hundreds of points; a finger can move some dozens.
import type { MultiPolygon, Polygon } from 'geojson'
import type { LngLat } from '../types'

export type Ring = LngLat[]
export type Area = Ring[]

const MAX_POINTS = 24
const M_PER_DEG = 111_320

/** Metres around `origin`: near enough at the size of a municipality. */
const metres = (p: LngLat, origin: LngLat): [number, number] =>
  [(p[0] - origin[0]) * M_PER_DEG * Math.cos((origin[1] * Math.PI) / 180), (p[1] - origin[1]) * M_PER_DEG]

function distanceToEdge([x, y]: readonly [number, number], [ax, ay]: readonly [number, number], [bx, by]: readonly [number, number]): number {
  const dx = bx - ax, dy = by - ay
  const len = dx * dx + dy * dy
  const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0
  return Math.hypot(x - ax - t * dx, y - ay - t * dy)
}

/** Drops, again and again, the point whose loss changes the shape least (Visvalingam). */
export function simplify(ring: Ring, max = MAX_POINTS): Ring {
  const left = ring.map((p) => ({ p, m: metres(p, ring[0]) }))
  while (left.length > max) {
    let least = 0, area = Infinity
    for (let i = 0; i < left.length; i++) {
      const [a, b, c] = [left[(i + left.length - 1) % left.length].m, left[i].m, left[(i + 1) % left.length].m]
      const lost = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]))
      if (lost < area) { area = lost; least = i }
    }
    left.splice(least, 1)
  }
  return left.map(({ p }) => p)
}

/** Holes are left out: who stands in one is still in the village. */
export function fromGeo(geo: Polygon | MultiPolygon): Area {
  const outer = geo.type === 'Polygon' ? [geo.coordinates[0]] : geo.coordinates.map((p) => p[0])
  return outer.map((ring) => simplify(ring.slice(0, -1).map(([lng, lat]) => [lng, lat])))
}

export const toGeo = (area: Area): MultiPolygon => ({ type: 'MultiPolygon', coordinates: area.map((ring) => [[...ring, ring[0]]]) })

const withRing = (area: Area, r: number, ring: Ring): Area => area.map((old, i) => (i === r ? ring : old))

export const movePoint = (area: Area, r: number, i: number, to: LngLat): Area => withRing(area, r, area[r].map((p, k) => (k === i ? to : p)))

/** One more point on the edge that starts at `i`. */
export const insertPoint = (area: Area, r: number, i: number, at: LngLat): Area => withRing(area, r, [...area[r].slice(0, i + 1), at, ...area[r].slice(i + 1)])

/** Three points are the least an area has. */
export const removePoint = (area: Area, r: number, i: number): Area => (area[r].length > 3 ? withRing(area, r, area[r].filter((_, k) => k !== i)) : area)

export const removePlace = (area: Area, r: number): Area => area.filter((_, i) => i !== r)

/** A new place around `center`, near enough to a circle, to be moved and drawn from there. */
export function addPlace(area: Area, center: LngLat, radiusM: number): Area {
  const lat = radiusM / M_PER_DEG, lng = lat / Math.cos((center[1] * Math.PI) / 180)
  const ring = Array.from({ length: 8 }, (_, i): LngLat => [center[0] + lng * Math.cos((i * Math.PI) / 4), center[1] + lat * Math.sin((i * Math.PI) / 4)])
  return [...area, ring]
}

export const movePlace = (area: Area, r: number, by: LngLat): Area => withRing(area, r, area[r].map(([lng, lat]) => [lng + by[0], lat + by[1]]))

export const middle = (ring: Ring): LngLat => {
  const lng = ring.map((p) => p[0]), lat = ring.map((p) => p[1])
  return [(Math.min(...lng) + Math.max(...lng)) / 2, (Math.min(...lat) + Math.max(...lat)) / 2]
}

/** The edge a finger means: the nearest one within `reach`, all in the pixels of the screen. */
export function edgeAt(rings: [number, number][][], at: [number, number], reach: number): { ring: number; edge: number } | null {
  let best: { ring: number; edge: number } | null = null, least = reach
  rings.forEach((ring, r) => ring.forEach((a, i) => {
    const d = distanceToEdge(at, a, ring[(i + 1) % ring.length])
    if (d <= least) { least = d; best = { ring: r, edge: i } }
  }))
  return best
}

/** The box around all places, for the map's frame. */
export function bounds(area: Area): [LngLat, LngLat] | null {
  const all = area.flat()
  if (!all.length) return null
  const lng = all.map((p) => p[0]), lat = all.map((p) => p[1])
  return [[Math.min(...lng), Math.min(...lat)], [Math.max(...lng), Math.max(...lat)]]
}
