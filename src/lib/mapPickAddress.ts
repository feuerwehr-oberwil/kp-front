// The resting intake flag shows its building's address from the wizard's reverse geocoder.
// Without a building or network, it shows the point that «Standort übernehmen» will take.
//
//   · asked only once the map has come to rest, and only after PICK_LOOKUP_MS of rest: a pan is
//     dozens of centres, the backend gets the one the operator stopped on;
//   · an answer for an older centre is never shown – the line says «suche» until THIS centre is
//     answered;
//   · the address is the highlighted building's OWN one (`addressOn`): in a row of houses the
//     nearest address can be the neighbour's, and it said so under the right outline;
//   · no building, offline, no address on it, or the lookup failed → the centre's coordinates (fmtWGS): the
//     pick is the point, never nothing.
import { useEffect, useState } from 'react'
import { geocodeReverse, type ReverseHit } from './api/geo'
import { ringEdgeDistance } from './footprintPick'
import { fmtWGS } from './geo'
import { buildingAt, cellOf, cellsFor, housesOnce, loadCell, ringsAround, type Outlines } from './karte/outlines'
import { M_PER_DEG_LAT, mPerDegLng } from './metresPerDegree'
import type { LngLat } from '../types'

export const PICK_LOOKUP_MS = 400

export type PickLine = { kind: 'looking' } | { kind: 'address' | 'coords'; text: string }

/** a centre's identity – the precision the lookup is asked at (~0.1 m) */
export const pickKey = ([lng, lat]: LngLat) => `${lng.toFixed(6)},${lat.toFixed(6)}`

/** What the line says for the centre `at` (null: the map is still moving), given the last answer. */
export function pickLine(at: LngLat | null, answer: { key: string; label: string | null } | null, canLookup: boolean): PickLine {
  if (!at) return { kind: 'looking' }
  const coords = { kind: 'coords' as const, text: fmtWGS(at[0], at[1]) }
  if (!canLookup) return coords
  if (!answer || answer.key !== pickKey(at)) return { kind: 'looking' }
  return answer.label ? { kind: 'address', text: answer.label } : coords
}

/** A registered address point sits in its building, now and then just outside its wall: of 43 points
 *  in Basel 39 lay inside an outline and the other four within 0.2 m of one (22.12.2026). */
const ON_WALL_M = 0.5

/** The house a registered address point belongs to: the one it lies in (the pin's own rule), else
 *  the only one it stands against. Between two houses it belongs to neither. */
function houseOf(outlines: Outlines, p: LngLat): LngLat[] | null {
  const inside = buildingAt(outlines, p)
  if (inside) return inside
  const kx = mPerDegLng(p[1])
  const wallM = (ring: readonly LngLat[]) => ringEdgeDistance(ring.map(([x, y]) => [(x - p[0]) * kx, (y - p[1]) * M_PER_DEG_LAT]), [0, 0])
  // the survey's houses of every cell the tolerance reaches into, each once: a wall may run along a cell's edge
  const dx = ON_WALL_M / kx, dy = ON_WALL_M / M_PER_DEG_LAT
  const near = cellsFor(p[0] - dx, p[1] - dy, p[0] + dx, p[1] + dy).flatMap((c) => outlines.houses?.get(c) ?? [])
  const against = [...new Set([...near, ...ringsAround(outlines.houses, outlines.osm, p)])].filter((ring) => wallM(ring) <= ON_WALL_M)
  return against.length === 1 ? against[0] : null
}

/** The address OF `building` (`buildingAt` in the same `outlines`): the nearest registered one whose
 *  point belongs to it. Null when it has none – an annex, a house whose address stands elsewhere. */
export function addressOn(building: LngLat[], outlines: Outlines, hit: ReverseHit | null): string | null {
  return hit?.nearby?.find((h) => houseOf(outlines, [h.lng, h.lat]) === building)?.label ?? null
}

/** The address a confirmed pick fills into the Einsatz form: the one of the building it stands on, or
 *  the nearest registered one where it stands on none. It asks for the outlines itself, so a pick
 *  confirmed before the line under the pin was there follows the same rule. OpenStreetMap (slow at
 *  times) is waited for only where the survey has no house. */
export async function pickedAddress(at: LngLat, lookup: Lookup = geocodeReverse): Promise<string | null> {
  const osm = loadCell(cellOf(at)).catch(() => undefined)
  const [hit, houses] = await Promise.all([lookup(at[1], at[0]), housesOnce().catch(() => null)])
  const outlines: Outlines = buildingAt({ houses }, at) ? { houses } : { houses, osm: await osm }
  const building = buildingAt(outlines, at)
  return building ? addressOn(building, outlines, hit) : hit?.label ?? null
}

type Lookup = (lat: number, lng: number) => Promise<ReverseHit | null>

/** The line for the resting centre `at` (null while the map moves) on its building, as
 *  `usePickedBuilding` found it (null: it stands on none); `lookup` is a test seam. */
export function usePickAddress(
  at: LngLat | null, { building, outlines }: { building: LngLat[] | null; outlines: Outlines }, online: boolean, lookup: Lookup = geocodeReverse, delay = PICK_LOOKUP_MS,
): PickLine {
  const [answer, setAnswer] = useState<{ key: string; hit: ReverseHit | null } | null>(null)
  const canLookup = online && building !== null
  const lng = at?.[0]
  const lat = at?.[1]
  useEffect(() => {
    if (lng === undefined || lat === undefined || !canLookup) return
    const key = pickKey([lng, lat])
    let alive = true
    const t = setTimeout(() => {
      lookup(lat, lng)
        .then((hit) => { if (alive) setAnswer({ key, hit }) })
        .catch(() => { if (alive) setAnswer({ key, hit: null }) })
    }, delay)
    return () => { alive = false; clearTimeout(t) }
  }, [lng, lat, canLookup, lookup, delay])
  return pickLine(at, answer && { key: answer.key, label: building && addressOn(building, outlines, answer.hit) }, canLookup)
}
