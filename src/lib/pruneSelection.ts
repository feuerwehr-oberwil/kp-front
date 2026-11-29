// The selection rules the Lage and the Plan share (UX sweep 29.11.2026), each surface owning its
// selection state itself:
//
// · `usePruneSelection` – after a ↶, a ↷ or a merge from another device the selection stays while
//   its object exists, and the ids whose object went drop out. Until then the Plan dropped ANY
//   selection on ↶ / ↷ and the Lage kept a gone one – a stale id that ate one Escape and let
//   Delete «remove» a thing that was no longer there. A group left with ONE member becomes that
//   member's single selection, as a marquee that catches one does. Called by useMapActions (its
//   entities and its drawings, one group across both) and by the Whiteboard.
// · `useEndSelectionOnArm` – arming any tool but the rest tool (Auswahl) ends the selection. The
//   Whiteboard's rule; the Lage does the same in its tool pick (useMapActions · pick → clearMapUi).

import { useEffect, useEffectEvent, type Dispatch, type SetStateAction } from 'react'

/** One kind of selectable object on a surface: the document's list of it, the single selection
 *  and the group's members of that kind, each with its setter. */
export interface SelectionPool {
  objects: readonly { id: string }[]
  one: string | null
  setOne: (id: string | null) => void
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
 * Drop what went from the selection whenever a pool's `objects` change; `b` is the second kind of
 * a surface whose group spans two lists (the Lage: entities and drawings).
 * ⚠️ Keyed on the documents alone, never on the selection: a marker selected as it is placed may
 * stand in the selection a render before its commit lands (IncidentWorkspace · focusMapEntity)
 * and must not drop then. A setter runs only when an id went – each call renders the surface.
 */
export function usePruneSelection(a: SelectionPool, b?: SelectionPool) {
  const prune = useEffectEvent(() => {
    const pools = b ? [a, b] : [a]
    if (pools.every((p) => p.one == null && !p.many.length)) return // nothing selected: nothing to read
    const kept = pools.map((p) => { const ids = idsOf(p.objects); return { one: keptId(p.one, ids), many: keptIds(p.many, ids) } })
    // a group of one is no group: its member becomes the single selection – also when another
    // cleanup cut the group down in the same merge, before this saw it (useWorkspaceBlob)
    const count = kept.reduce((n, k) => n + k.many.length, 0)
    const lone = count === 1 && kept.every((k) => k.one == null) ? kept.findIndex((k) => k.many.length === 1) : -1
    pools.forEach((p, i) => {
      if (i === lone) { p.setMany([]); p.setOne(kept[i].many[0]); return }
      if (kept[i].one !== p.one) p.setOne(null)
      if (kept[i].many !== p.many) p.setMany(kept[i].many)
    })
  })
  const bObjects = b?.objects
  useEffect(() => { prune() }, [a.objects, bObjects])
}

/** Run `end` (the surface's «nothing selected») whenever a tool other than `rest` is armed. */
export function useEndSelectionOnArm<T extends string>(tool: T, rest: T, end: () => void) {
  const onArm = useEffectEvent(end)
  useEffect(() => { if (tool !== rest) onArm() }, [tool, rest])
}
