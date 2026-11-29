import { useSyncExternalStore } from 'react'

/** The symbol captions the Karte's label pass hid (entity ids – components/useLabelPass), for the
 *  plan twins, which hide the same ones so a hidden «Feuer» does not reappear only because it is
 *  projected onto a Modul.
 *
 *  ⚠️ A module store and not workspace state on purpose: it has ONE reader (workspace/PlansSurface
 *  → Whiteboard), and as IncidentWorkspace state every zoom that hid or showed a caption rendered
 *  the whole workspace a second time after the settle (KP phone, 29.11.2026). A subscriber here
 *  re-renders only itself, and the latest set waits for a plan that mounts later.
 *
 *  Written by workspace/MapStage (MapView · onCaptionSuppressionChange); a new Einsatz's map
 *  writes its own first pass on mount, so no set outlives its Karte. */
const NONE: ReadonlySet<string> = new Set()
let hidden: ReadonlySet<string> = NONE
const listeners = new Set<() => void>()

/** the label pass's latest set – an equal one changes nothing and wakes nobody */
export function setMapSuppressedCaptions(next: ReadonlySet<string>): void {
  if (next.size === hidden.size && [...next].every((id) => hidden.has(id))) return
  hidden = next
  listeners.forEach((l) => l())
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

const read = () => hidden

/** The captions the Karte hides right now. */
export function useMapSuppressedCaptions(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, read, read)
}
