import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import type { InventoryItem, InventoryPlace, LoadedInventory } from '../../lib/inventory'

/** What the photo sheet shows: a compartment, and the tool in it that was looked for. */
export interface PlaceTarget {
  vehicle: LoadedInventory
  place: InventoryPlace
  item?: InventoryItem
  /** the tool as the search named it (lib/inventory · ToolHit) */
  name?: string
  box?: string
}

/** «Pio · Rechts, Rolladen hinten, im Rako-Behälter» */
export function whereText({ vehicle, place, box }: Pick<PlaceTarget, 'vehicle' | 'place' | 'box'>): string {
  const where = place.label ? `${vehicle.label} · ${place.label}` : vehicle.label
  return box ? `${where}, ${fillTemplate(appConfig.copy.inventory.inBox, { box })}` : where
}
