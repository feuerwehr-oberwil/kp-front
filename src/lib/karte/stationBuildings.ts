// The station's GWR and BFE slice for offline building cards. Coordinates are entrance points.
import { apiGet, ApiError, isUnverifiable } from '../api'
import type { BuildingGwr, BuildingInfo } from '../api/building'
import { COMPACT_FORM, plainReference } from '../compactReference'
import { getDeploymentConfig } from '../deploymentConfig'
import { haversineM } from '../geo'
import { idbGet, readThrough } from '../idb'
import { onLinkPage } from '../linkMode'
import { hasCachedUser } from '../userCache'

type Entrance = [lat: number, lng: number, street: string, locality: string]
type Plant = BuildingInfo['plants'][number] & { labels: Record<string, string> }
interface Entry { gwr: BuildingGwr; entrances: Entrance[]; plants: Plant[] }
interface Register { generatedAt: string; plantsAt: string | null; maxDistance: number; rows: Record<string, Entry> }

export const BUILDINGS_CACHE = 'kp-front-station-gwr'

function valid(value: unknown): value is Register {
  return !!value && typeof value === 'object' && 'generatedAt' in value && typeof value.generatedAt === 'string'
    && 'plantsAt' in value && (value.plantsAt === null || typeof value.plantsAt === 'string')
    && 'maxDistance' in value && typeof value.maxDistance === 'number' && value.maxDistance > 0
    && 'rows' in value && !!value.rows && typeof value.rows === 'object' && !Array.isArray(value.rows)
}

export async function storedBuildings() {
  if (getDeploymentConfig().map?.buildingRegister === false) return null
  const held = await idbGet<unknown>(BUILDINGS_CACHE)
  return valid(held) ? held : null
}

let pending: ReturnType<typeof readThrough<Register>> | undefined

export async function loadBuildings() {
  if (getDeploymentConfig().map?.buildingRegister === false || onLinkPage()) return
  pending ??= readThrough(BUILDINGS_CACHE, async () => plainReference(await apiGet<unknown>(`/api/reference/gwr?form=${COMPACT_FORM}`, { cache: 'no-cache' })) as Register, { validate: valid }).finally(() => { pending = undefined })
  return pending
}

/** One bad entry on the device (a broken write, an older format) is passed over, not drawn. */
const usable = (e: Partial<Entry> | null | undefined): e is Entry =>
  [e?.entrances, e?.plants, e?.gwr?.heating, e?.gwr?.hot_water].every(Array.isArray)

const streetKey = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '')

/** Same pick as the server: an address part matching an entrance within 60 m wins, else nearest. */
export function pickBuilding(register: Register, lat: number, lng: number, address: string | null | undefined, lang: string): BuildingInfo | null {
  const parts = new Set((address ?? '').split(',').map(streetKey).filter(Boolean))
  let best: { egid: string; entry: Entry; label: string; distance: number } | undefined
  search: for (const [egid, entry] of Object.entries(register.rows)) {
    if (!usable(entry)) continue
    // Older device registers also contain records omitted by the current public layer.
    if (entry.gwr.status && !['planned', 'approved', 'under_construction'].includes(entry.gwr.status)) continue
    for (const [y, x, street, locality] of entry.entrances) {
      const distance = haversineM([lng, lat], [x, y])
      if (distance > register.maxDistance) continue
      const exact = parts.has(streetKey(street))
      if (exact || !best || distance < best.distance) best = { egid, entry, label: [street, locality].filter(Boolean).join(', '), distance }
      if (exact) break search
    }
  }
  if (!best) return null
  return {
    registers: 'on', gwr_status: 'ok', egid: best.egid, gwr: best.entry.gwr, address: best.label,
    pv_status: register.plantsAt ? 'ok' : 'error', plants: best.entry.plants.map(({ labels, ...p }) => ({ ...p, label: labels[lang] ?? p.label })),
    registers_fetched_at: register.generatedAt, pv_kept_from: register.plantsAt, object: null, visit: null,
    areaRegister: true,
  }
}

export function registerUnavailable(error: unknown) {
  return isUnverifiable(error) || (error instanceof ApiError && error.status >= 500)
}

export async function offlineBuilding(lat: number, lng: number, address: string | null | undefined, lang: string) {
  if (onLinkPage() || !await hasCachedUser()) return null
  const register = await storedBuildings()
  return register && pickBuilding(register, lat, lng, address, lang)
}
