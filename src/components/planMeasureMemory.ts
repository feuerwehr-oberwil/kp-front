// Messen's memory per drawing, kept apart from the hook that measures (usePlanMeasure): the
// workspace holds the memory (usePlanStacks · planMeasures) and loads with the App chunk, the hook
// only with the lazy Whiteboard. Imported from the hook's module, it pulled the whole hook into App.

type Pt = [number, number]

/** One drawing's measurement: its Strecke, its Fläche, and the mode it was last measured in. */
export interface SheetMeasure { mode: 'line' | 'area'; line: Pt[]; area: Pt[] }
/** Messen per drawing, each in that drawing's own space, keyed by the slot AND what the slot shows
 *  (`activeId` + `sheet`): another Einsatzobjekt's Modul 1, or a Gebäude with a storey added,
 *  folded or turned, is another drawing with a measurement of its own. A measurement stays until
 *  «Leeren» (UX sweep 29.11.2026 #10, owner pick B): ✕, Esc, another tool, another sheet or a trip
 *  to the Karte keep it, and arming Messen on that drawing again shows it. The workspace holds it
 *  (usePlanStacks · planMeasures) because the board unmounts off the Plan; nothing here is synced
 *  or saved. */
export type PlanMeasures = Readonly<Record<string, SheetMeasure>>

/** Where the measurements outlive the board: one per Einsatz, made by `planMeasureMemory` and
 *  held by the workspace (usePlanStacks · planMeasures). Read once when a board mounts, written on
 *  every Messen change. */
export interface PlanMeasureMemory { read: () => PlanMeasures; write: (m: PlanMeasures) => void }
export function planMeasureMemory(): PlanMeasureMemory {
  let kept: PlanMeasures = {}
  return { read: () => kept, write: (m) => { kept = m } }
}
