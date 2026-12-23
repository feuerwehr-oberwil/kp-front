// Whose sheet a mark stands on. «Modul 1» is a SLOT every building fills with its own plan, so the
// slot alone does not say where a mark is: it names the building too (TacticalObject · sheet.objectId).
// Rules that span modules: docs/plans-and-buildings.md · «Marks stay on their building's sheet».

import type { BoardAnno, BoardDoc } from '../types'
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
 *  sheet is the shown building's; an old mark that names none stays as it is until it is edited –
 *  a bake moves only its place on the Karte and hands its sheet back as it was. While the building
 *  is not known, a mark keeps the one it had – a fold writes the sheet anew. */
export function storeObjects(next: TacticalObject[], before: TacticalObject[], shown: ShownBuilding): TacticalObject[] {
  const held = new Set(before)
  const had = new Map(before.map((o) => [o.id, o.sheet]))
  return next.map((o) => {
    const stored = storedOf.get(o)
    if (stored) return stored
    if (!o.sheet || held.has(o)) return o
    const key = BUILDING_SHEET.exec(o.sheet.planId)
    if (key) return { ...o, sheet: { ...o.sheet, planId: key[2], objectId: key[1] } }
    const was = had.get(o.id)
    if (was === o.sheet) return o
    const home = shown === undefined ? was?.planId === o.sheet.planId && was.objectId : shown
    return home && !o.sheet.objectId && isModuleSheet(o.sheet.planId) ? { ...o, sheet: { ...o.sheet, objectId: home } } : o
  })
}

/** The sheet of this module that `annoId` stands on – the shown building's, or another one's. */
export const sheetWith = (board: BoardDoc, slot: string, annoId: string): string | undefined =>
  [slot, ...Object.keys(board).filter((id) => id !== slot && sheetSlot(id) === slot)].find((id) => board[id]?.some((a) => a.id === annoId))

/** A sheet as a surface has it open: whose it was, and what stood on it, in that render. */
export interface OpenSheet {
  planId: string
  shown: ShownBuilding
  annos: BoardAnno[]
  /** another sheet is open by now, or the Gebäude shows another stack: what this render knew of the
   *  sheet may be old, so only what it changed is written */
  replaced?: boolean
}

/** The building an open sheet belongs to: the one its id names, else the one shown then. */
const homeOf = ({ planId, shown }: OpenSheet): ShownBuilding => (isModuleSheet(planId) ? BUILDING_SHEET.exec(planId)?.[1] ?? shown : undefined)

/** What stands on that sheet NOW – also when another building came up in the meantime. */
export function annosOn(board: BoardDoc, sheet: OpenSheet, shown: ShownBuilding): BoardAnno[] {
  const home = homeOf(sheet)
  return board[home ? sheetIdOf(home, sheetSlot(sheet.planId), shown) : sheet.planId] ?? []
}

/**
 * A surface's write of its open sheet (`next` = the whole list). ⚠️ It can arrive after another
 * building came up: the Plan settles a half-drawn line on the sheet it was drawn on, one commit
 * after the switch, or after its question was answered. Then the slot is another drawing with its
 * own marks, so only what the write CHANGED is carried over, onto the sheet it was made for.
 */
export function writeOpenSheet(board: BoardDoc, sheet: OpenSheet, next: BoardAnno[], shown: ShownBuilding): BoardDoc {
  const { planId } = sheet, slot = sheetSlot(planId), home = homeOf(sheet)
  const key = !home ? planId : home === shown ? slot : objectPlanGeorefKey(home, slot)
  if (key === planId && !sheet.replaced && (!home || shown !== undefined)) return { ...board, [planId]: next }
  // …where nothing is told apart (the building is not known yet) its marks still read as the slot's
  const at = (id: string) => (home && shown === undefined && board[slot]?.some((a) => a.id === id) ? slot : key)
  const was = new Map(sheet.annos.map((a) => [a.id, a])), kept = new Set(next.map((a) => a.id))
  const changed = new Map(next.flatMap((a) => (was.get(a.id) === a ? [] : [[a.id, a] as const])))
  const out = { ...board }
  for (const on of new Set([key, ...[...was.keys(), ...changed.keys()].map(at)])) {
    const list = (out[on] ?? []).filter((a) => !was.has(a.id) || kept.has(a.id)).map((a) => changed.get(a.id) ?? a)
    const stands = new Set(list.map((a) => a.id))
    const added = [...changed.values()].filter((a) => at(a.id) === on && !stands.has(a.id))
    if (added.length || list.length !== (out[on] ?? []).length || list.some((a, n) => a !== out[on][n])) out[on] = [...list, ...added]
  }
  return out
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
