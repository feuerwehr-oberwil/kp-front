import { useEffect, useSyncExternalStore } from 'react'
import { apiGet } from './api'
import { listReference, referenceUrl } from './api/reference'
import { idbGet, readThrough } from './idb'
import { whenIdle } from './idle'
import { onLinkPage } from './linkMode'
import { fold, matchesQuery, searchQuery, type SearchQuery } from './search'
import { warmImages } from './warmImages'

/**
 * «Geräte» — where a tool lies on which vehicle, answered with a photo (owner picks 22.12.2026):
 * the whole vehicle side with the compartment framed, below it the same photo enlarged with an
 * arrow at the tool. Found from the search on Material and from «Geräte» in the menu.
 *
 * One document per vehicle, distributed like the checklists: the reference dataset
 * `inventory:<vehicle>`, its photos as `inventory:<vehicle>:<photo>`; read through IndexedDB, the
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
/** one photo of the vehicle; `id` is the photo's own – a new picture of the side gets a new one */
export interface InventorySide { id: string; label: string; w: number; h: number }
export interface VehicleInventory {
  schema: 'vehicle-inventory/1'
  id: string
  label: string
  sides: InventorySide[]
  places: InventoryPlace[]
}

const PREFIX = 'inventory:'
const CACHE_KEY = 'kp-front-inventory'

/** `inventory:pio` is a list, `inventory:pio:<photo>` one of its photos. */
const isInventoryList = (id: string): boolean => id.startsWith(PREFIX) && !id.slice(PREFIX.length).includes(':')

const isInventory = (v: unknown): v is VehicleInventory => {
  const d = v as VehicleInventory | null
  return !!d && typeof d === 'object' && d.schema === 'vehicle-inventory/1' && Array.isArray(d.sides) && Array.isArray(d.places)
}
const areLists = (v: unknown): v is VehicleInventory[] => Array.isArray(v) && v.every(isInventory)

/** The address of one photo. It is stored once and never written over, so an answer is kept for good. */
export const photoUrl = (vehicle: string, photo: string): string => referenceUrl(`${PREFIX}${vehicle}:${photo}`, 1)

/** Every stored list. Throws when one did not arrive: it must not pass for «this vehicle has none». */
export async function fetchInventory(): Promise<VehicleInventory[]> {
  const lists = (await listReference()).filter((d) => isInventoryList(d.id))
  return Promise.all(lists.map(async (d) => {
    // the time beside the version: a vehicle that was deleted and read in anew counts from 1 again,
    // and the browser keeps an answer under its address for a year
    const doc = await apiGet<unknown>(`${referenceUrl(d.id, d.current_version)}&at=${Date.parse(d.updated_at)}`)
    if (!isInventory(doc)) throw new Error(`${d.id} is not readable`)
    return doc
  }))
}

/** …for the field app. NEVER throws: offline the last set answers, on a station without lists
 *  nothing does – and then nothing of «Geräte» shows. */
export async function loadInventory(): Promise<VehicleInventory[]> {
  const { value } = await readThrough<VehicleInventory[]>(CACHE_KEY, fetchInventory, { validate: areLists, fallback: () => [], shouldFallback: () => true })
  return value
}

/** how long a loaded set is handed out before the registry is asked again (as the checklists') */
const FRESH_MS = 5 * 60_000
let warm: { at: number; list: Promise<VehicleInventory[]> } | null = null
let landed: VehicleInventory[] = []
const readers = new Set<() => void>()
const publish = (list: VehicleInventory[]) => { landed = list; for (const tell of readers) tell() }

/** Load the lists, and their photos behind them. The device's own copy answers at once: on a bad
 *  connection the search must not wait for the registry to time out. An Einsatz-Link may not read
 *  them (backend auth/incident_link · _LINK_FURNITURE_KINDS), so its page does not ask. */
export function warmInventory(now = Date.now()): Promise<VehicleInventory[]> {
  if (onLinkPage()) return Promise.resolve([])
  if (!warm || now - warm.at > FRESH_MS) {
    if (!landed.length) void idbGet<unknown>(CACHE_KEY).then((own) => { if (!landed.length && areLists(own) && own.length) publish(own) })
    const list = loadInventory()
    warm = { at: now, list }
    void list.then((l) => { publish(l); void warmImages(l.flatMap((v) => v.sides.map((side) => photoUrl(v.id, side.id)))) })
  }
  return warm.list
}
/** test seam */
export function resetInventory() { warm = null; landed = [] }

/** The lists for a surface: what this device has, then the current ones when they arrive. */
export function useInventory(): VehicleInventory[] {
  useEffect(() => { void warmInventory() }, [])
  return useSyncExternalStore((tell) => { readers.add(tell); return () => { readers.delete(tell) } }, () => landed)
}

/** Lists and photos on the device before the first search, once the surface is at rest. */
export function useInventoryWarmUp(signedIn: boolean) {
  useEffect(() => (signedIn ? whenIdle(() => { void warmInventory() }) : undefined), [signedIn])
}

/** a compartment's picture: the photo it is framed on, and the frame */
export interface PlacePhoto { url: string; side: InventorySide; frame: Frame }
/** …null while it has none. */
export function placePhoto(vehicle: VehicleInventory, place: InventoryPlace): PlacePhoto | null {
  const side = place.frame && vehicle.sides.find((s) => s.id === place.side)
  return side && place.frame ? { url: photoUrl(vehicle.id, side.id), side, frame: place.frame } : null
}

// ── finding a tool ───────────────────────────────────────────────────────────────

export interface ToolHit {
  vehicle: VehicleInventory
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
function named(label: string, q: SearchQuery): Pick<ToolHit, 'name' | 'box'> {
  const box = /^(.*?)\s*\b(?:mit|avec|con|with)\b[^:]*:\s*(.+)$/i.exec(label)
  if (!box || wordStart(box[1], q.term)) return { name: label }
  const parts = box[2].split(/\s*[/,]\s*/).filter(Boolean)
  const name = parts.find((p) => wordStart(p, q.term)) ?? parts.find((p) => matchesQuery(q, p))
  return name ? { name, box: box[1] } : { name: label }
}

/** Every tool the query finds, the best first: a word that BEGINS with it before one that only
 *  contains it («zieh» → Ziehfix, then Schraubenzieher), one with a photo before one without. */
export function findTools(list: readonly VehicleInventory[], raw: string): ToolHit[] {
  const q = searchQuery(raw)
  if (!q || q.term.length < 2) return []
  const hits: (ToolHit & { rank: number })[] = []
  for (const vehicle of list) {
    for (const place of vehicle.places) {
      const photo = placePhoto(vehicle, place) ? 0 : 1
      for (const item of place.items) {
        if (!matchesQuery(q, item.label)) continue
        const hit = named(item.label, q)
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
 *  Never past the photo's edge: where the photo ends first, the part is longer or taller than the
 *  shape asked for, and a compartment is never cut off. */
export function closeUp(side: Pick<InventorySide, 'w' | 'h'>, frame: Frame, at: Spot | null | undefined, shape: number): Frame {
  const fw = frame[2] * side.w
  const fh = frame[3] * side.h
  const high = at
    ? Math.max(0.55 * Math.max(fh, fw / shape), 0.22 * side.h)
    : Math.max(fh, fw / shape) * 1.1
  const [w, h] = [Math.min(high * shape, side.w), Math.min(high, side.h)]
  const [cx, cy] = at ? [at[0] * side.w, at[1] * side.h] : [(frame[0] + frame[2] / 2) * side.w, (frame[1] + frame[3] / 2) * side.h]
  const x = Math.min(Math.max(cx - w / 2, 0), side.w - w)
  const y = Math.min(Math.max(cy - h / 2, 0), side.h - h)
  return [x / side.w, y / side.h, w / side.w, h / side.h]
}
