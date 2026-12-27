import { useMemo } from 'react'
import { gebaeudeDoc } from '../data/demoIncident'
import type { IncidentPlanBinding } from '../lib/incidentPlanBindings'
import { namedSurface } from '../lib/navRail'
import { isOtherBuildingSheet } from '../lib/sheetHome'
import { TAFEL_ID } from '../lib/tafelPages'
import { isPhotoSheet } from '../lib/tafelPhoto'
import { BUILDING_PICK_ID, otherBuildingDoc, railPlanTiles } from '../lib/useObjectPlans'
import type { PlanDocument } from '../types'

/**
 * Which plans this Einsatz can address, and which one is open – as the Plan shows it, as the rail
 * lights it and as it is saved. One place, because the three differ:
 *
 * «Gebäude» without storeys (the address was corrected and the new building has none, or its plans
 * are still coming) is SHOWN as its other face, the Umrisse, which take no ink: the Plan would show
 * the first module there, and file what is drawn on it under «Gebäude». It stays the plan that was
 * ASKED for (`activePlanId`), so its storeys show the moment they are there.
 */
export function useOpenPlan({ activePlanId, setActivePlanId, onPlans, objectDocs, photoDocs, marked, bindings, incidentId, storeys, storedStoreys, buildingKnown }: {
  activePlanId: string
  setActivePlanId: (id: string) => void
  /** the Plan surface is open */
  onPlans: boolean
  /** the building's own plan list (useObjectPlans · resolvedPlanDocs) */
  objectDocs: PlanDocument[]
  /** the Tafel's photo pages, one sheet each */
  photoDocs: PlanDocument[]
  /** the ids of every sheet that carries marks, of any building (lib/sheetHome) */
  marked: readonly string[]
  bindings: readonly IncidentPlanBinding[]
  incidentId: string
  /** the Gebäude has storeys – in a replay, the replayed one */
  storeys: boolean
  /** …and as it is stored */
  storedStoreys: boolean
  /** the lookup settled on a building: a module it does not have will not come any more */
  buildingKnown: boolean
}) {
  // by id, so an edit is no new list
  const otherIds = [...new Set(marked.filter(isOtherBuildingSheet))].sort().join('|')
  /** The plan CATALOG: every document this incident can address by id. Everything that looks a plan
   *  up reads this one, so `osm` keeps resolving even once a Gebäude exists. The Gebäude sits right
   *  after the Umrisse its building is picked from. */
  const planDocs = useMemo(() => {
    const others = otherIds ? otherIds.split('|').map((id) => otherBuildingDoc(id, bindings, incidentId)) : []
    if (!storeys) return photoDocs.length || others.length ? [...objectDocs, ...photoDocs, ...others] : objectDocs
    const out = [...objectDocs]
    const pick = out.findIndex((p) => p.id === BUILDING_PICK_ID)
    out.splice(pick >= 0 ? pick + 1 : out.length, 0, namedSurface(gebaeudeDoc))
    return [...out, ...photoDocs, ...others]
  }, [storeys, objectDocs, photoDocs, otherIds, bindings, incidentId])

  /** the sheet that stands on screen for a plan id */
  const sheetOf = (id: string) => (id === gebaeudeDoc.id && !storeys ? BUILDING_PICK_ID : id)
  const openPlanId = sheetOf(activePlanId)

  // If the open plan vanished, fall back to the first available one: the Plan surface shows that
  // one, and what is drawn on it must be filed under it. BUT a module only goes once its building is
  // known: until then a restored 'modul6' may still come, and the Umrisse shown meanwhile take no
  // ink. A Tafel photo page that went (removed, ↶ of its add, another device) lands on the Tafel.
  // Set while rendering, not in an effect: no commit ever shows a sheet under another one's id.
  if (onPlans && planDocs.length && activePlanId !== gebaeudeDoc.id && !planDocs.some((p) => p.id === activePlanId)
    && (isPhotoSheet(activePlanId) || buildingKnown)) {
    setActivePlanId(isPhotoSheet(activePlanId) ? TAFEL_ID : planDocs[0].id)
  }

  return {
    planDocs,
    sheetOf,
    openPlanId,
    /** …as it is saved, on this device and with the Einsatz: an older build shows the first module
     *  under «Gebäude» without storeys and files what is drawn on it there. Read back as the
     *  Gebäude (useWorkspaceDoc). */
    keptPlanId: activePlanId === gebaeudeDoc.id && !storedStoreys ? BUILDING_PICK_ID : activePlanId,
    /** the Leiste's list, where «Umrisse» and «Gebäude» are one tile (useObjectPlans · railPlanTiles) */
    railPlanDocs: useMemo(() => railPlanTiles(planDocs, openPlanId), [planDocs, openPlanId]),
    /** a Tafel photo page's sheet is the Tafel's in the rail: its tile is lit, its stop is the Tafel's */
    railPlanId: isPhotoSheet(openPlanId) ? TAFEL_ID : openPlanId,
    /** A tile of the rail opens its plan. Without storeys «Gebäude» wears the Umrisse's id, but it is
     *  opened as the Gebäude. The Umrisse themselves are the step back from storeys (PlansSurface ·
     *  onBuildingFace). */
    openRailPlan: (id: string) => setActivePlanId(id === BUILDING_PICK_ID && !storeys ? gebaeudeDoc.id : id),
  }
}
