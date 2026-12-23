// Whose sheet a mark stands on. «Modul 1» is a SLOT every building fills with its own plan, so the
// slot alone does not say where a mark is: it names the building too (TacticalObject · sheet.objectId).
// Rules that span modules: docs/plans-and-buildings.md · «Marks stay on their building's sheet».

import type { BoardDoc } from '../types'
import type { IncidentPlanBinding } from './incidentPlanBindings'
import type { TacticalObject } from './tacticalObjects'

/** The building whose plans fill the module slots now (its Einsatzobjekt id). `null` = there is
 *  none at this Einsatzort, `undefined` = not known yet – then nothing is told apart. */
export type ShownBuilding = string | null | undefined

/** One concrete building's module sheet. Module ids are catalogue slots reused by every building,
 *  so `modul2` alone is never a georeference key – nor the id of another building's sheet. */
export const objectPlanGeorefKey = (objectId: string, planId: string) => `object:${objectId}:plan:${planId}`

const BUILDING_SHEET = /^object:(.+):plan:(.+)$/
/** Is this the sheet of a building that is NOT shown now? Those have their full key as plan id. */
export const isOtherBuildingSheet = (planId: string) => BUILDING_SHEET.test(planId)
/** The module slot of a plan id – what every record that outlives the shown building names
 *  (the audit stream, the Verlauf, `Trupp.planId`). */
export const sheetSlot = (planId: string) => BUILDING_SHEET.exec(planId)?.[2] ?? planId
/** A building's sheet? The Tafel, its photo pages and the Gebäude stack are the Einsatz's own. */
export const isModuleSheet = (planId: string) => sheetSlot(planId).startsWith('modul')

/** A building's module sheet, by the id it has while `shown` is the building shown. */
const sheetIdOf = (objectId: string, slot: string, shown: ShownBuilding) =>
  shown === undefined || objectId === shown ? slot : objectPlanGeorefKey(objectId, slot)

const seated = new WeakMap<TacticalObject, TacticalObject>()
const storedOf = new WeakMap<TacticalObject, TacticalObject>()

/**
 * The store as every surface reads it: an object on another building's sheet carries that sheet's
 * full key as its plan id, so no reader takes it for a mark on the shown building's Modul 1, and no
 * bake moves it through that sheet's fit. What is SAVED never changes with the shown building
 * (`storeObjects` is the way back), so two devices that show different buildings do not rewrite
 * each other. One seated object per stored one, and the same array when there is nothing to seat.
 */
export function seatObjects(objects: TacticalObject[], shown: ShownBuilding): TacticalObject[] {
  const away = (o: TacticalObject) => !!o.sheet?.objectId && shown !== undefined && o.sheet.objectId !== shown
  if (!objects.some(away)) return objects
  return objects.map((o) => {
    if (!o.sheet?.objectId || !away(o)) return o
    const known = seated.get(o)
    if (known) return known
    const seat: TacticalObject = { ...o, sheet: { ...o.sheet, planId: objectPlanGeorefKey(o.sheet.objectId, o.sheet.planId) } }
    seated.set(o, seat)
    storedOf.set(seat, o)
    return seat
  })
}

/** …and back: the seated list a write produced, as it is stored. What the write put on a module
 *  sheet is the shown building's; an old mark that names none stays as it is until it is edited. */
export function storeObjects(next: TacticalObject[], before: TacticalObject[], shown: ShownBuilding): TacticalObject[] {
  const held = new Set(before)
  return next.map((o) => {
    const stored = storedOf.get(o)
    if (stored) return stored
    if (!o.sheet || held.has(o)) return o
    const key = BUILDING_SHEET.exec(o.sheet.planId)
    if (key) return { ...o, sheet: { ...o.sheet, planId: key[2], objectId: key[1] } }
    return shown && !o.sheet.objectId && isModuleSheet(o.sheet.planId) ? { ...o, sheet: { ...o.sheet, objectId: shown } } : o
  })
}

/** A recorded board (a Wiedergabe's, keyed by slot) with every anno on its own building's sheet –
 *  `objects` are the records that still say which. */
export function seatBoard(board: BoardDoc, objects: readonly TacticalObject[], shown: ShownBuilding): BoardDoc {
  const homes = new Map(objects.flatMap((o) => (o.sheet?.objectId ? [[o.id, o.sheet.objectId] as const] : [])))
  if (!homes.size) return board
  const out: BoardDoc = {}
  for (const [planId, annos] of Object.entries(board)) {
    for (const a of annos) {
      const home = homes.get(a.id)
      ;(out[home && isModuleSheet(planId) ? sheetIdOf(home, planId, shown) : planId] ??= []).push(a)
    }
  }
  return out
}

/** Marks saved before they named their building: the one building whose sheet this Einsatz opened
 *  in that slot. With two there is no telling, and the mark goes on following the shown one. */
export function nameBuildings(objects: TacticalObject[], bindings: readonly IncidentPlanBinding[] | undefined): TacticalObject[] {
  const owner = new Map<string, string | null>()
  for (const b of bindings ?? []) owner.set(b.planId, owner.has(b.planId) && owner.get(b.planId) !== b.objectId ? null : b.objectId)
  return objects.map((o) => {
    const objectId = o.sheet && !o.sheet.objectId && isModuleSheet(o.sheet.planId) ? owner.get(o.sheet.planId) : null
    return o.sheet && objectId ? { ...o, sheet: { ...o.sheet, objectId } } : o
  })
}

/** The sides of a merge, each told what another one knows: a side saved by a build without
 *  `sheet.objectId` lost it, and a mark that merely names its building is not an edited mark. */
export function shareBuildings(sides: TacticalObject[][]): TacticalObject[][] {
  const known = new Map(sides.flat().flatMap((o) => (o.sheet?.objectId ? [[o.id, o.sheet] as const] : [])))
  if (!known.size) return sides
  return sides.map((objects) => objects.map((o) => {
    const from = o.sheet && !o.sheet.objectId ? known.get(o.id) : undefined
    return o.sheet && from?.planId === o.sheet.planId ? { ...o, sheet: { ...o.sheet, objectId: from.objectId } } : o
  }))
}
