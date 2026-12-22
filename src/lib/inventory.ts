import { useEffect, useSyncExternalStore } from 'react'
import { apiGet } from './api'
import { listReference, referenceUrl } from './api/reference'
import { idbGet, readThrough } from './idb'
import { fold, matchesQuery, searchQuery } from './search'
import { warmImages } from './warmImages'

/**
 * «Geräte» — where a tool lies on which vehicle, answered with a photo (owner picks 22.12.2026):
 * the whole vehicle side with the compartment framed, below it the same photo enlarged with an
 * arrow at the tool. Found from the search on Material and from «Geräte» in the menu.
 *
 * One document per vehicle, distributed like the checklists: the reference dataset
 * `inventory:<vehicle>`, its photos as `inventory:<vehicle>:<side>`; read through IndexedDB, the
 * photos kept by the service worker. The list comes from the station's Excel, the frames and
 * spots from /admin › Fahrzeugfotos (admin/VehiclePhotosView; the contract:
 * backend/app/services/vehicle_inventory.py).
 */

/** x, y – as a share (0…1) of the photo's width and height */
export type Spot = [number, number]
/** x, y, width, height – as shares of the photo */
export type Frame = [number, number, number, number]

export interface InventoryItem { label: string; qty?: string; at?: Spot | null }
export interface InventoryPlace { label: string; side?: string | null; frame?: Frame | null; items: InventoryItem[] }
export interface InventorySide { id: string; label: string; w: number; h: number }
export interface VehicleInventory {
  schema: 'vehicle-inventory/1'
  id: string
  label: string
  sides: InventorySide[]
  places: InventoryPlace[]
}
/** …as the field app holds it: each photo with its address, which carries the version */
export interface LoadedInventory extends Omit<VehicleInventory, 'sides'> { sides: (InventorySide & { url: string })[] }

const PREFIX = 'inventory:'
const CACHE_KEY = 'kp-front-inventory'

/** `inventory:pio` is a list, `inventory:pio:links` one of its photos. */
export const isInventoryList = (id: string): boolean => id.startsWith(PREFIX) && !id.slice(PREFIX.length).includes(':')

export const isInventory = (v: unknown): v is VehicleInventory => {
  const d = v as VehicleInventory | null
  return !!d && typeof d === 'object' && d.schema === 'vehicle-inventory/1' && Array.isArray(d.sides) && Array.isArray(d.places)
}
const isLoaded = (v: unknown): v is LoadedInventory[] => Array.isArray(v) && v.every(isInventory)

/** Every vehicle's list. NEVER throws: offline the last set answers, on a station without lists
 *  nothing does – and then nothing of «Geräte» shows. */
export async function loadInventory(): Promise<LoadedInventory[]> {
  const { value } = await readThrough<LoadedInventory[]>(
    CACHE_KEY,
    async () => {
      const list = await listReference()
      const version = new Map(list.map((d) => [d.id, d.current_version]))
      // all or nothing, like the board templates: a list that did not arrive must not be cached
      // as «this vehicle has none»
      return Promise.all([...version.keys()].filter(isInventoryList).sort().map(async (id) => {
        const doc = await apiGet<unknown>(referenceUrl(id, version.get(id)))
        if (!isInventory(doc)) throw new Error(`${id} is not readable`)
        return {
          ...doc,
          sides: doc.sides.filter((s) => version.has(`${id}:${s.id}`))
            .map((s) => ({ ...s, url: referenceUrl(`${id}:${s.id}`, version.get(`${id}:${s.id}`)) })),
        }
      }))
    },
    { validate: isLoaded, fallback: () => [], shouldFallback: () => true },
  )
  return value
}

/** how long a loaded set is handed out before the registry is asked again (as the checklists') */
const FRESH_MS = 5 * 60_000
let warm: { at: number; list: Promise<LoadedInventory[]> } | null = null
let landed: LoadedInventory[] = []
const readers = new Set<() => void>()
const publish = (list: LoadedInventory[]) => { landed = list; for (const tell of readers) tell() }

/** Load the lists, and their photos behind them. The device's own copy answers at once: on a bad
 *  connection the search must not wait for the registry to time out. */
export function warmInventory(now = Date.now()): Promise<LoadedInventory[]> {
  if (!warm || now - warm.at > FRESH_MS) {
    if (!landed.length) void idbGet<unknown>(CACHE_KEY).then((own) => { if (!landed.length && isLoaded(own) && own.length) publish(own) })
    const list = loadInventory()
    warm = { at: now, list }
    void list.then((l) => { publish(l); void warmImages(l.flatMap((v) => v.sides.map((s) => s.url))) })
  }
  return warm.list
}
/** test seam */
export function resetInventory() { warm = null; landed = [] }

/** The lists for a surface: what this device has, then the current ones when they arrive. */
export function useInventory(): LoadedInventory[] {
  useEffect(() => { void warmInventory() }, [])
  return useSyncExternalStore((tell) => { readers.add(tell); return () => { readers.delete(tell) } }, () => landed)
}

/** The photo a compartment is framed on – null while it has none. */
export function placePhoto(vehicle: LoadedInventory, place: InventoryPlace): { side: LoadedInventory['sides'][number]; frame: Frame } | null {
  const side = place.frame && vehicle.sides.find((s) => s.id === place.side)
  return side && place.frame ? { side, frame: place.frame } : null
}

// ── finding a tool ───────────────────────────────────────────────────────────────

export interface ToolHit {
  vehicle: LoadedInventory
  place: InventoryPlace
  item: InventoryItem
  /** what the search found: the tool itself, also when the list only names the box it lies in */
  name: string
  /** the box, when it lies in one */
  box?: string
}

const wordStart = (text: string, term: string) => ` ${fold(text).replace(/[^a-z0-9]+/g, ' ')}`.includes(` ${term}`)

/** «Rako-Behälter mit: Ziehfix / Türkeile» is one line of the list, but nobody looks for the box:
 *  a hit inside is named by itself («Ziehfix»), the box second. */
function named(label: string, term: string): Pick<ToolHit, 'name' | 'box'> {
  const box = /^(.*?)\s*\b(?:mit|avec|con|with)\b[^:]*:\s*(.+)$/i.exec(label)
  if (!box || wordStart(box[1], term)) return { name: label }
  const parts = box[2].split(/\s*[/,]\s*/).filter(Boolean)
  const name = parts.find((p) => wordStart(p, term)) ?? parts.find((p) => fold(p).includes(term))
  return name ? { name, box: box[1] } : { name: label }
}

/** Every tool the query finds, the best first: a word that BEGINS with it before one that only
 *  contains it («zieh» → Ziehfix, then Schraubenzieher), one with a photo before one without. */
export function findTools(list: readonly LoadedInventory[], raw: string): ToolHit[] {
  const q = searchQuery(raw)
  if (!q || q.term.length < 2) return []
  const hits: (ToolHit & { rank: number })[] = []
  for (const vehicle of list) {
    for (const place of vehicle.places) {
      const photo = placePhoto(vehicle, place) ? 0 : 1
      for (const item of place.items) {
        if (!matchesQuery(q, item.label)) continue
        const hit = named(item.label, q.term)
        hits.push({ vehicle, place, item, ...hit, rank: (wordStart(hit.name, q.term) ? 0 : 2) + photo })
      }
    }
  }
  return hits.sort((a, b) => a.rank - b.rank)
}

// ── the enlarged photo ───────────────────────────────────────────────────────────

/** The part of the photo the enlarged picture shows, in shares of the photo, for a picture of the
 *  given shape (width ÷ height). Without a spot the whole compartment; with one the surroundings of
 *  the tool, about half the compartment – large enough to recognise it, wide enough to find it.
 *  Never past the photo's edge. */
export function closeUp(side: Pick<InventorySide, 'w' | 'h'>, frame: Frame, at: Spot | null | undefined, shape: number): Frame {
  const fw = frame[2] * side.w
  const fh = frame[3] * side.h
  let h = at
    ? Math.max(0.55 * Math.max(fh, fw / shape), 0.22 * side.h)
    : Math.max(fh, fw / shape) * 1.1
  h = Math.min(h, side.h, side.w / shape)
  const w = h * shape
  const [cx, cy] = at ? [at[0] * side.w, at[1] * side.h] : [(frame[0] + frame[2] / 2) * side.w, (frame[1] + frame[3] / 2) * side.h]
  const x = Math.min(Math.max(cx - w / 2, 0), side.w - w)
  const y = Math.min(Math.max(cy - h / 2, 0), side.h - h)
  return [x / side.w, y / side.h, w / side.w, h / side.h]
}

/** Is an enlarged picture worth its space? A tool's spot always; a compartment only when it is
 *  open to look into – a closed roof box is a thin strip, larger it shows no more. */
export const worthCloseUp = (frame: Frame, at?: Spot | null): boolean => !!at || frame[3] > 0.14
