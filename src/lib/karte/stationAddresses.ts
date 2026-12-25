// Compact rows from the official building address register, stored once per station origin.
import { ApiError, apiGet, isUnverifiable } from '../api'
import { COMPACT_FORM, plainReference } from '../compactReference'
import { idbGet, readThrough } from '../idb'
import type { LngLat } from '../../types'
import { haversineM } from '../geo'
import { fold } from '../search'
import type { GeoHit } from '../incidents'

type Address = [street: string, number: string, postal: string, place: string, lat: number, lng: number]
type Register = { generatedAt: string; rows: Address[] }
export const ADDRESSES_CACHE = 'kp-front-station-addresses'

function valid(value: unknown): value is Register {
  return !!value && typeof value === 'object' && 'generatedAt' in value && typeof value.generatedAt === 'string'
    && 'rows' in value && Array.isArray(value.rows) && value.rows.every(row => Array.isArray(row) && row.length === 6
      && row.slice(0, 4).every(x => typeof x === 'string') && row.slice(4).every(Number.isFinite))
}

export async function storedAddresses() {
  const held = await idbGet<unknown>(ADDRESSES_CACHE)
  return valid(held) ? held : null
}

let pending: ReturnType<typeof readThrough<Register>> | undefined

export function loadAddressRegister() {
  pending ??= readThrough(ADDRESSES_CACHE, async () => plainReference(await apiGet<unknown>(`/api/reference/addresses?form=${COMPACT_FORM}`, { cache: 'no-cache' })) as Register, {
    validate: valid,
    shouldFallback: e => isUnverifiable(e) || (e instanceof ApiError && e.status >= 500),
  }).finally(() => { pending = undefined })
  return pending
}

export async function loadAddresses() {
  return (await loadAddressRegister()).value
}

const normalize = (s: string) => fold(s.normalize('NFC')).replace(/([aou])e/g, '$1').replace(/strasse\b/g, 'str')
const words = (s: string): string[] => normalize(s).match(/\d+(?:[./-]\d+)+[a-z]*|[^\s,./-]+/g) ?? []

/** Rank matching addresses before truncation: an exact house number first («10» before «10a»,
 *  which the query may omit), then distance to `center`. */
export function matchAddresses(rows: Address[], query: string, limit = 6, center: LngLat | null = null): GeoHit[] {
  const tokens = words(query)
  if (!tokens.length) return []
  const hits: { hit: GeoHit; distance: number; exact: boolean }[] = []
  for (const [street, nr, postal, place, lat, lng] of rows) {
    const fields = words(`${street} ${postal} ${place}`)
    const number = normalize(nr)
    if (tokens.every(t => number === t || (/^\d+$/.test(t) && number.replace(/[a-z]+$/, '') === t)
      || fields.some(w => /^\d/.test(t) ? w === t : w.startsWith(t)))) {
      hits.push({ hit: { label: `${street} ${nr}, ${postal} ${place}`, lat, lng }, distance: center ? haversineM(center, [lng, lat]) : 0, exact: tokens.includes(number) })
    }
  }
  return hits.sort((a, b) => Number(b.exact) - Number(a.exact) || a.distance - b.distance).slice(0, limit).map(result => result.hit)
}
