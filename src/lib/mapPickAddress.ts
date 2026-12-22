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
import { ringContains, ringEdgeDistance } from './footprintPick'
import { fmtWGS } from './geo'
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

/** A registered address point sits in its building, now and then on its wall: of 43 points in
 *  Basel 39 lay inside an outline and the other four within 0.2 m of one (22.12.2026). */
const ON_WALL_M = 0.5

/** The address OF `building` (its outline): the nearest registered one whose own point lies in it,
 *  else on its wall. Null when it has none – an annex, or the outline of another survey. */
export function addressOn(building: readonly LngLat[], hit: ReverseHit | null): string | null {
  const near = hit?.nearby ?? []
  const wallM = ({ lng, lat }: { lng: number; lat: number }) => {
    const kx = 111_320 * Math.cos((lat * Math.PI) / 180), ky = 110_540
    return ringEdgeDistance(building.map(([x, y]) => [(x - lng) * kx, (y - lat) * ky]), [0, 0])
  }
  return (near.find((h) => ringContains([...building], [h.lng, h.lat])) ?? near.find((h) => wallM(h) <= ON_WALL_M))?.label ?? null
}

type Lookup = (lat: number, lng: number) => Promise<ReverseHit | null>

/** The line for the resting centre `at` (null while the map moves) on `building` (null: it stands
 *  on none); `lookup` is a test seam. */
export function usePickAddress(
  at: LngLat | null, building: readonly LngLat[] | null, online: boolean, lookup: Lookup = geocodeReverse, delay = PICK_LOOKUP_MS,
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
  return pickLine(at, answer && { key: answer.key, label: building && addressOn(building, answer.hit) }, canLookup)
}
