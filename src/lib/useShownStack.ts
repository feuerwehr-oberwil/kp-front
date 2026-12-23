import { useState } from 'react'
import { buildingPackBinding } from './buildingPackBinding'
import { floorsOf, type IncidentPlanBinding } from './incidentPlanBindings'
import type { ShownBuilding } from './sheetHome'
import type { TacticalObject } from './tacticalObjects'
import { GEBAEUDE_PLAN_ID } from './whiteboard'
import type { BuildingDoc } from '../types'

/**
 * The Gebäude this device shows. A stack that came up by itself from a floor pack and carries no
 * mark is nobody's choice, so it follows the building at the address – COMPUTED here, on every
 * device, and not saved: a saved swap met the first mark or the open line of another device, and
 * the drawing ended in the wrong house (23.12.2026). One with a mark on it, or picked by hand, is
 * shown as it is saved. Called by IncidentWorkspace, which saves `stored` and shows `building`.
 */
export function useShownStack(
  stored: BuildingDoc | null,
  setStored: (next: BuildingDoc | null) => void,
  { objects, planBindings, shownBuilding }: { objects: readonly TacticalObject[]; planBindings: IncidentPlanBinding[]; shownBuilding: ShownBuilding },
) {
  /** the stack of the building at the address, as lib/useGeorefFits built it from its plans */
  const [own, setOwn] = useState<{ of: string; stack: BuildingDoc } | null>(null)
  const from = shownBuilding === undefined ? null : buildingPackBinding(stored, planBindings)
  // …and one from a Modul 1 (an older Einsatz has it saved) is no Gebäude at all (`floorsOf`)
  const follows = !!from && (from.objectId !== shownBuilding || !floorsOf(from.planId, from))
    && !objects.some((o) => o.sheet?.planId === GEBAEUDE_PLAN_ID)
  const building = !follows ? stored : own && own.of === shownBuilding ? own.stack : null
  return {
    building,
    follows,
    /** the writer of the stack that comes up by itself: saved only where the Einsatz has none */
    seedStack: (next: BuildingDoc) => {
      if (!follows) setStored(next)
      else if (shownBuilding) setOwn({ of: shownBuilding, stack: next })
    },
    /** before a mark goes on the Gebäude: the stack it is drawn on is the Einsatz's from now on */
    keepStack: () => { if (follows && building) setStored(building) },
  }
}
