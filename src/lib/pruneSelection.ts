// The selection rules the Lage and the Plan share (UX sweep 29.11.2026), each surface owning its
// selection state itself:
//
// · `usePruneSelection` – after a ↶, a ↷ or a merge from another device the selection stays while
//   its object exists, and the ids whose object went drop out. Until then the Plan dropped ANY
//   selection on ↶ / ↷ and the Lage kept a gone one – a stale id that ate one Escape and let
//   Delete «remove» a thing that was no longer there. Called by useMapActions (once for the
//   entities, once for the drawings) and by the Whiteboard.
// · `useEndSelectionOnArm` – arming any tool but the rest tool (Auswahl) ends the selection. The
//   Whiteboard's rule; the Lage does the same in its tool pick (useMapActions · pick → clearMapUi).

import { useEffect, useEffectEvent, type Dispatch, type SetStateAction } from 'react'

/** One selection of a surface: a single id and a group, each with its setter. */
export interface SelectionSlot {
  one: string | null
  setOne: (id: null) => void
  many: string[]
  setMany: Dispatch<SetStateAction<string[]>>
}

/** The ids of the document's objects, for `keptId` / `keptIds`. */
export const idsOf = (objects: readonly { id: string }[]): ReadonlySet<string> => new Set(objects.map((o) => o.id))

/** A single selection: `id` while its object exists in `ids`, else null. */
export const keptId = (id: string | null, ids: ReadonlySet<string>): string | null => (id != null && !ids.has(id) ? null : id)

/** A group selection without the ids whose object went – the SAME array when none did. */
export function keptIds(sel: string[], ids: ReadonlySet<string>): string[] {
  return sel.every((id) => ids.has(id)) ? sel : sel.filter((id) => ids.has(id))
}

/**
 * Drop what went from `sel` whenever `objects` (the document's list) changes.
 * ⚠️ Keyed on the document alone, never on the selection: a marker selected as it is placed may
 * stand in the selection a render before its commit lands (IncidentWorkspace · focusMapEntity)
 * and must not drop then. A setter runs only when an id went – each call renders the surface.
 */
export function usePruneSelection(objects: readonly { id: string }[], sel: SelectionSlot) {
  const prune = useEffectEvent((ids: ReadonlySet<string>) => {
    if (keptId(sel.one, ids) !== sel.one) sel.setOne(null)
    if (keptIds(sel.many, ids) !== sel.many) sel.setMany((m) => keptIds(m, ids))
  })
  useEffect(() => { prune(idsOf(objects)) }, [objects])
}

/** End `sel` whenever a tool other than `rest` is armed. */
export function useEndSelectionOnArm<T extends string>(tool: T, rest: T, sel: SelectionSlot) {
  const end = useEffectEvent(() => {
    if (sel.one) sel.setOne(null)
    if (sel.many.length) sel.setMany([])
  })
  useEffect(() => { if (tool !== rest) end() }, [tool, rest])
}
