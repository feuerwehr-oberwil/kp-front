import type { BuildingDoc } from '../types'
import { floorsOf, type IncidentPlanBinding } from './incidentPlanBindings'

const WHOLE = [0, 0, 1, 1]

/** What a stack's drawings stand on: its floor pack, or the footprint picked by hand and where it is
 *  on the ground – two houses of a row have the same outline. Another value = the coordinates of a
 *  drawing begun before mean another place (Whiteboard · activeSheet, lib/useShownStack · stackOpen). */
export const stackSheet = (building: BuildingDoc): string =>
  building.pack?.bindingId ?? JSON.stringify([building.geo, building.src])

/** Resolve a stack's frozen source without consulting the currently selected object. Older
 *  stacks can recover an unambiguous source; ambiguous stacks require an explicit choice. */
export function buildingPackBinding(
  building: BuildingDoc | null | undefined,
  bindings: IncidentPlanBinding[],
): IncidentPlanBinding | null {
  const pack = building?.pack
  if (!pack) return null
  const candidates = bindings.filter(binding => binding.floors?.length)
  if (pack.bindingId) return candidates.find(binding => binding.id === pack.bindingId) ?? null
  if (candidates.length === 1) return candidates[0]
  const compatible = candidates.filter(binding => {
    if (binding.aspect !== pack.aspect || !binding.floors) return false
    const onFitPage = binding.floors.filter(floor => floor.page === binding.page)
    const ref = onFitPage.find(floor => floor.index === 0) ?? onFitPage[0] ?? binding.floors[0]
    const frame = ref.clip ?? WHOLE
    if (!(pack.frame ?? WHOLE).every((value, i) => value === frame[i])) return false
    const indices = new Set(binding.floors.map(floor => floor.index))
    return indices.size === building.floors.length && building.floors.every(index => indices.has(index))
  })
  return compatible.length === 1 ? compatible[0] : null
}

/** The binding whose pages the Gebäude stack shows: the stack's own frozen pack once it has one
 *  (`buildingPackBinding`, which survives an object switch), else the selected object's floor
 *  pack, from which the stack comes up. Read by the stack's fit (lib/useGeorefFits) and by the
 *  offline download (workspace/useOfflinePrefetch), so both mean the same PDF. */
export function stackPackBinding(
  building: BuildingDoc | null | undefined,
  bindings: IncidentPlanBinding[],
  activeObjectId: string | null | undefined,
): IncidentPlanBinding | null {
  return building?.pack
    ? buildingPackBinding(building, bindings)
    : bindings.find((binding) => binding.objectId === activeObjectId && floorsOf(binding.planId, binding)) ?? null
}
