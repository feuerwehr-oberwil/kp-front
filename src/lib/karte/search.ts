// «Karte & Objekte» search, the station half (docs/karte-objekte.md · Search).
//
// The catalogue is ONE payload on the device (lib/api/stationReference), so objects are found
// client-side — offline too — by name, address and alias, the way the PlanPicker filters its list.
// Addresses come second, from the existing geocoder (`/api/geocode/search`), or the device register offline.
//
// Ranking, best first (3am: the thing they typed the NAME of is the thing they mean):
//   1. the name starts with the query      «Schloss» → Schloss Musterdorf
//   2. a word of the name starts with it   «Musterdorf» → Schloss Musterdorf
//   3. an alias or the address starts with it, or one of their words does
//   4. it is somewhere in the name
//   5. it is somewhere in an alias or the address
// A query that matches none of these within one typo (lib/search: «Schlussel» → Schlüssel,
// «Schlosss» → Schloss) still finds the object, at rank 4 (name) or 5 (alias / address).
// Every word of a multi-word query has to match somewhere («schloss 9»). Within a rank an object
// with plans comes before a plan-less one (objects first – «sie haben Pläne»),
// then the nearer one (when the map centre is known), then the name.
// Objects WITHOUT coordinates are found like every other one and flagged `approx` — their place
// on the map comes from the address and is only roughly right.
//
// With NOTHING typed the search lists the objects nearest the map centre (`nearestObjects`, owner,
// review round 11: «have more items to scroll through») — the same rows as a hit, with the distance.

import type { LngLat } from '../../types'
import { haversineM } from '../geo'
import type { StationObject } from '../api/stationReference'
import { fold, matchesQuery, searchQuery } from '../search'

/** the one search fold (lib/search: «Mueller» ↔ Müller), spaces collapsed */
export function normText(s: string | null | undefined): string {
  return fold((s ?? '').normalize('NFC')).replace(/\s+/g, ' ').trim()
}

const words = (s: string): string[] => s.split(/[\s,./()-]+/).filter(Boolean)

export interface ObjectHit {
  obj: StationObject
  /** 1 (best) … 5, see the header; 0 in the nearest list (nothing typed) */
  rank: number
  /** metres from the map centre, when both are known */
  distanceM: number | null
  /** the catalogue has no coordinates for it — a place from the address is only approximate */
  approx: boolean
}

const KIND_ORDER: Record<StationObject['kind'], number> = { einsatzobjekt: 0, objekt: 1 }

function rankToken(tok: string, names: string[], others: string[]): number | null {
  if (/^\d+$/.test(tok)) {
    const number = new RegExp(`(?:^|[^0-9])${tok}(?![0-9])`)
    if (names.some(n => number.test(n))) return 2
    if (others.some(o => number.test(o))) return 3
    // a number still being typed: «Schlossgasse 9» lists number 90 too, after number 9
    return [...names, ...others].some(n => n.includes(tok)) ? 5 : null
  }
  if (names.some(n => n.startsWith(tok))) return 1
  if (names.some(n => words(n).some(w => w.startsWith(tok)))) return 2
  if (others.some((o) => o.startsWith(tok) || words(o).some((w) => w.startsWith(tok)))) return 3
  if (names.some(n => n.includes(tok))) return 4
  if (others.some((o) => o.includes(tok))) return 5
  // one typo, or ü typed as u (lib/search) – the same forgiveness as every other list search
  const typo = searchQuery(tok)
  if (typo?.fuzzy && names.some(n => matchesQuery(typo, n))) return 4
  if (typo?.fuzzy && others.some((o) => matchesQuery(typo, o))) return 5
  return null
}

/** Keep the established German transliteration and also accept a plain keyboard spelling
 *  («muh» for «Mühle»), even for prefixes too short for typo tolerance. */
function spellings(text: string): string[] {
  const canonical = normText(text)
  const plain = normText(text.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
  return plain === canonical ? [canonical] : [canonical, plain]
}

/** The objects that match `query`, ranked (see the header). Empty for an empty query. */
export function searchObjects(objects: readonly StationObject[], query: string, center?: LngLat | null, limit = 8): ObjectHit[] {
  const phrases = spellings(query)
  if (!phrases[0]) return []
  const tokens = words(query).map(spellings)
  const hasNumber = tokens.some(([word]) => /^\d+$/.test(word))
  const hits: ObjectHit[] = []
  for (const obj of objects) {
    const names = spellings(obj.name)
    const others = [obj.address ?? '', ...(obj.aliases ?? [])].filter(Boolean).flatMap(spellings)
    const rankWord = (variants: string[]) => {
      for (const word of variants) {
        const rank = rankToken(word, names, others)
        if (rank != null) return rank
      }
      return null
    }
    // the whole query as one phrase first («schloss mu»), then token by token
    let rank = tokens.length > 1 && hasNumber ? null : rankWord(phrases)
    if (rank == null && tokens.length > 1) {
      const ranks = tokens.map(rankWord)
      if (ranks.every((r) => r != null)) rank = Math.max(...(ranks as number[]))
    }
    if (rank == null) continue
    const at = coordOf(obj)
    hits.push({ obj, rank, approx: !at, distanceM: center && at ? haversineM(center, at) : null })
  }
  hits.sort((a, b) =>
    a.rank - b.rank
    || Number(b.obj.plans.length > 0) - Number(a.obj.plans.length > 0)
    || KIND_ORDER[a.obj.kind] - KIND_ORDER[b.obj.kind]
    || (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity)
    || a.obj.name.localeCompare(b.obj.name, 'de'))
  return hits.slice(0, limit)
}

/** How many objects the search lists while nothing is typed. */
export const NEAREST_LIMIT = 30

/** The `limit` objects nearest `center`, nearest first (a tie by name) — what the search lists
 *  while nothing is typed. Objects without coordinates have no distance and are left out: typing
 *  their name finds them. */
export function nearestObjects(objects: readonly StationObject[], center: LngLat, limit = NEAREST_LIMIT): ObjectHit[] {
  const near = objects.flatMap((obj) => {
    const at = coordOf(obj)
    return at ? [{ obj, d: haversineM(center, at) }] : []
  })
  near.sort((a, b) => a.d - b.d || a.obj.name.localeCompare(b.obj.name, 'de'))
  return near.slice(0, limit).map(({ obj, d }) => ({ obj, rank: 0, approx: false, distanceM: d }))
}

/** The object's own coordinate, or null when the catalogue has none. */
export function coordOf(obj: Pick<StationObject, 'lat' | 'lng'>): LngLat | null {
  return obj.lat != null && obj.lng != null ? [obj.lng, obj.lat] : null
}

/** How many things the object has to open: its plans plus the Gebäude stack when it has floors —
 *  the number on its name tag and in the search result. */
export function openableCount(obj: Pick<StationObject, 'plans' | 'floors'>): number {
  return obj.plans.length + (obj.floors.length ? 1 : 0)
}
