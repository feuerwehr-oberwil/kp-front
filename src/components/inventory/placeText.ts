import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import type { ToolHit } from '../../lib/inventory'

/** «RW · Rechts, Rolladen hinten, in: Behälter» */
export function whereText({ vehicle, place, box }: Pick<ToolHit, 'vehicle' | 'place' | 'box'>): string {
  const where = place.label ? `${vehicle.label} · ${place.label}` : vehicle.label
  return box ? `${where}, ${fillTemplate(appConfig.copy.inventory.inBox, { box })}` : where
}
