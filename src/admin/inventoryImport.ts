import { fold } from '../lib/search'
import type { InventoryPlace, VehicleInventory } from '../lib/inventory'

// The station's inventory Excel → the stored tool lists («Fahrzeugfotos»). The Excel owns WHAT
// lies where; the frames and spots set on the photos are this app's and are carried over by name.
// The server only reads the file (POST /api/station-workbook/inventory) – what it would change is
// worked out here, so it can be shown before anything is saved.

export interface ParsedVehicle { title: string; places: InventoryPlace[] }

/** What an import does to one vehicle's list, by name. */
export interface ImportChange { added: string[]; removed: string[]; /** tools whose count is another one */ recounted: string[]; /** tools whose spot on the photo goes with them */ spotsLost: string[]; framesLost: string[] }

/** The third part of a dataset id: «Löschanhänger» → `loeschanhaenger`. */
export const inventorySlug = (name: string): string =>
  fold(name).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')

/** Which vehicle a sheet is about: one of the station's own when its name stands in the title
 *  («RW mit Modulen» → RW), else the title itself. */
export function vehicleOfSheet(title: string, fleet: readonly { id: string; label: string }[]): { id: string; label: string } {
  const words = ` ${fold(title).replace(/[^a-z0-9]+/g, ' ')} `
  const own = fleet.find((v) => words.includes(` ${fold(v.label).replace(/[^a-z0-9]+/g, ' ')} `))
  return own ? { id: inventorySlug(own.id), label: own.label } : { id: inventorySlug(title), label: title }
}

const byName = <T extends { label: string }>(list: readonly T[]) => {
  const left = new Map<string, T[]>()
  for (const x of list) left.set(fold(x.label), [...(left.get(fold(x.label)) ?? []), x])
  /** each stored one is handed out once: «2 Handschiebeleitern» are two rows with one name */
  return { take: (label: string) => left.get(fold(label))?.shift(), rest: () => [...left.values()].flat() }
}

export function mergeImport(stored: VehicleInventory | undefined, sheet: ParsedVehicle, vehicle: { id: string; label: string }): { doc: VehicleInventory; change: ImportChange } {
  const change: ImportChange = { added: [], removed: [], recounted: [], spotsLost: [], framesLost: [] }
  const places = byName(stored?.places ?? [])
  const next = sheet.places.map((p): InventoryPlace => {
    const old = places.take(p.label)
    const items = byName(old?.items ?? [])
    const merged = p.items.map((i) => {
      const was = items.take(i.label)
      if (!was) change.added.push(i.label)
      else if ((was.qty ?? '') !== (i.qty ?? '')) change.recounted.push(i.label)
      return was?.at ? { label: i.label, qty: i.qty, at: was.at } : { label: i.label, qty: i.qty }
    })
    for (const gone of items.rest()) { change.removed.push(gone.label); if (gone.at) change.spotsLost.push(gone.label) }
    return old?.frame ? { label: p.label, side: old.side, frame: old.frame, items: merged } : { label: p.label, items: merged }
  })
  for (const gone of places.rest()) {
    if (gone.frame) change.framesLost.push(gone.label)
    for (const i of gone.items) { change.removed.push(i.label); if (i.at) change.spotsLost.push(i.label) }
  }
  return { doc: { schema: 'vehicle-inventory/1', ...vehicle, sides: stored?.sides ?? [], places: next }, change }
}
