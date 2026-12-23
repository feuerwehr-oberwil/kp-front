import { useState } from 'react'
import { buildingPackBinding } from './buildingPackBinding'
import { floorsOf, type IncidentPlanBinding } from './incidentPlanBindings'
import { jsonEqual } from './jsonEqual'
import type { ShownBuilding } from './sheetHome'
import type { TacticalObject } from './tacticalObjects'
import type { TruppTrail } from './truppTrails'
import { useLatest } from './useLatest'
import { GEBAEUDE_PLAN_ID } from './whiteboard'
import type { BuildingDoc } from '../types'

/** Somebody picked this stack or drew on it: it stays, whatever the address says later. */
const isChosen = (stack: BuildingDoc) => !stack.pack || !!stack.objectId

/** Both are drawn on the same sheets: the same floor pack, or the same footprint picked by hand. */
const sameSheets = (a: BuildingDoc, b: BuildingDoc | null) =>
  a.pack || b?.pack ? a.pack?.bindingId === b?.pack?.bindingId : jsonEqual(a.src, b?.src)

/**
 * The Gebäude this device shows. A stack that only came up by itself from a floor pack is nobody's
 * choice, so it follows the building at the address – COMPUTED here, on every device, and not
 * saved: a saved swap met the first mark or the open line of another device, and the drawing ended
 * in the wrong house (23.12.2026). One picked by hand, or drawn on, is shown as it is saved – also
 * after its last mark is gone, because a ↶ and a Trupp's Spur still belong to it. Called by
 * IncidentWorkspace, which saves `stored` and shows `building`.
 */
export function useShownStack(
  stored: BuildingDoc | null,
  setStored: (next: BuildingDoc | null) => void,
  { objects, trails, planBindings, shownBuilding }: { objects: readonly TacticalObject[]; trails: readonly TruppTrail[]; planBindings: IncidentPlanBinding[]; shownBuilding: ShownBuilding },
) {
  const storedNow = useLatest(stored)
  /** the stack of the building at the address, as lib/useGeorefFits built it from its plans */
  const [own, setOwn] = useState<{ of: string; stack: BuildingDoc } | null>(null)
  const from = buildingPackBinding(stored, planBindings)
  const follows = !!stored && !isChosen(stored) && !!from && shownBuilding !== undefined
    // …and one from a Modul 1 (an older Einsatz has it saved) is no Gebäude at all (`floorsOf`)
    && (from.objectId !== shownBuilding || !floorsOf(from.planId, from))
    // …but a build from before `objectId` drew on it, or walked a Trupp through it, without saying so
    && !objects.some((o) => o.sheet?.planId === GEBAEUDE_PLAN_ID) && !trails.some((t) => t.planId === GEBAEUDE_PLAN_ID)
  const building = !follows ? stored : own && own.of === shownBuilding ? own.stack : null
  /** may a drawing begun on this render's Gebäude still go there? Not when somebody chose another
   *  one since: an Einsatz has ONE Gebäude, and the drawing would stand in the wrong house */
  const stackOpen = () => {
    const now = storedNow.current
    return !now || !isChosen(now) || sameSheets(now, building)
  }
  return {
    building,
    follows,
    stackOpen,
    /** the writer of the stack that comes up by itself: saved only where the Einsatz has none */
    seedStack: (next: BuildingDoc) => {
      if (!follows) setStored(next)
      else if (shownBuilding) setOwn({ of: shownBuilding, stack: next })
    },
    /** before a mark goes on the Gebäude: the stack it is drawn on is the Einsatz's from now on */
    keepStack: () => {
      const objectId = follows ? own?.of : from?.objectId
      if (building && !isChosen(building) && objectId && stackOpen()) setStored({ ...building, objectId })
    },
  }
}
