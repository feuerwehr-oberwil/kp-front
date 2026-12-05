// Compact rows from the official building address register, stored once per station origin.
import { ApiError, apiGet, isUnverifiable } from '../api'
import { idbGet, readThrough } from '../idb'
import { fold } from '../search'
import type { GeoHit } from '../incidents'

type Address = [street: string, number: string, postal: string, place: string, lat: number, lng: number]
type Register = { generatedAt: string; rows: Address[] }
const cacheKey = 'kp-front-station-addresses'

function valid(value: unknown): value is Register {
  return !!value && typeof value === 'object' && 'generatedAt' in value && typeof value.generatedAt === 'string'
    && 'rows' in value && Array.isArray(value.rows) && value.rows.every(row => Array.isArray(row) && row.length === 6
      && row.slice(0, 4).every(x => typeof x === 'string') && row.slice(4).every(Number.isFinite))
}

export async function storedAddresses() {
  const held = await idbGet<unknown>(cacheKey)
  return valid(held) ? held : null
}

export async function loadAddresses() {
  return (await readThrough(cacheKey, () => apiGet<Register>('/api/reference/addresses', { revalidate: true }), {
    validate: valid,
    shouldFallback: e => isUnverifiable(e) || (e instanceof ApiError && e.status >= 500),
  })).value
}

const words = (s: string) => fold(s.normalize('NFC')).replace(/([aou])e/g, '$1').replace(/strasse\b/g, 'str').split(/[\s,.-]+/).filter(Boolean)

/** Match word prefixes and complete numeric parts (12 includes 12a, never 120). */
export function matchAddresses(rows: Address[], query: string, limit = 6): GeoHit[] {
  const tokens = words(query)
  const hits: GeoHit[] = []
  if (!tokens.length) return hits
  for (const [street, nr, postal, place, lat, lng] of rows) {
    const fields = words(`${street} ${nr} ${postal} ${place}`)
    if (tokens.every(t => fields.some(w => w.startsWith(t) && (!/^\d+$/.test(t) || !/\d/.test(w[t.length] ?? ''))))) {
      hits.push({ label: `${street} ${nr}, ${postal} ${place}`, lat, lng })
      if (hits.length === limit) break
    }
  }
  return hits
}
