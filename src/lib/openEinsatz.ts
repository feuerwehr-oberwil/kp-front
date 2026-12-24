// The Einsatz this device has open, as ONE value. App used to carry it in eight states and refs (id,
// meta, workspace, read-only, remount, cover, the way back), set one by one at six places: the facts
// of one Einsatz could stand beside the id of another, and every way out cleared its own part of the
// list (state machines, 22.12.2026). The sync engine beside it is IncidentSelection's.
import { useCallback, useEffect, useRef, useState } from 'react'
import { withListedFacts } from './incidentAlerts'
import type { IncidentMeta, Workspace } from './incidents'

interface OpenEinsatz {
  /** its facts; `meta.id` is THE id of the open Einsatz */
  meta: IncidentMeta
  /** the workspace it was opened with; from there on the live one is the engine's */
  workspace: Workspace | null
  /** opened to be read only, out of «Alle Einsätze» or the «Frühere» rows */
  readOnly: boolean
  /** where «Zurück» from that view lands: the editable Einsatz that was open before; null = the list */
  returnTo: string | null
  /** the OPENING still stands behind the workspace's snail cover (lib/bootCover): a genuine open only,
   *  never a background remount, nor an open of the Einsatz already on screen */
  cover: boolean
  /** a new number mounts the workspace afresh: every open, and a server copy that replaces it */
  mount: number
}

/** `before` gives way to an Einsatz that has just loaded. */
const openedAfter = (
  before: OpenEinsatz | null, next: Pick<OpenEinsatz, 'meta' | 'workspace' | 'readOnly' | 'mount'>,
): OpenEinsatz => ({
  ...next,
  // one read-only view after another keeps the first one's way back
  returnTo: !next.readOnly ? null : before?.readOnly ? before.returnTo : before?.meta.id ?? null,
  cover: before?.meta.id !== next.meta.id,
})

/** The open Einsatz and the only ways to change it. All but `show` and `leave` name the Einsatz they
 *  are about and do nothing when another one is open by then: a save, a poll or a «Rückgängig» toast
 *  can answer after a switch. The functions keep their identity. `listed` is the list as last read:
 *  a correction another device made comes only with it (incidentAlerts · withListedFacts). */
export function useOpenEinsatz(listed: readonly IncidentMeta[] | null) {
  const [open, setOpen] = useState<OpenEinsatz | null>(null)
  /** `open` as last rendered, for what runs after an await */
  const openRef = useRef(open)
  useEffect(() => { openRef.current = open }, [open])
  const mounts = useRef(0)
  // The correction is KEPT, not read off the list at every render: a later list can lack the row (it
  // is bounded) or be the device's older copy. (React's «state from the previous render», as useKept)
  const row = open && listed?.find((i) => i.id === open.meta.id)
  const meta = open && row && withListedFacts(open.meta, row)
  if (open && meta && meta !== open.meta) setOpen({ ...open, meta })

  const change = useCallback((id: string, to: Partial<OpenEinsatz>) => {
    setOpen((o) => (o?.meta.id === id ? { ...o, ...to } : o))
  }, [])
  const show = useCallback((next: Pick<OpenEinsatz, 'meta' | 'workspace' | 'readOnly'>) => {
    const mount = ++mounts.current
    setOpen((before) => openedAfter(before, { ...next, mount }))
  }, [])
  /** the server's copy replaces the workspace on screen */
  const replaceWorkspace = useCallback((id: string, workspace: Workspace) => {
    change(id, { workspace, mount: ++mounts.current })
  }, [change])
  /** new facts, in place */
  const reflect = useCallback((meta: IncidentMeta) => change(meta.id, { meta }), [change])
  /** closed on another device: the same view, read-only by its facts; «Zurück» goes to the list */
  const closedElsewhere = useCallback((meta: IncidentMeta) => change(meta.id, { meta, returnTo: null }), [change])
  /** «Wieder öffnen», here or on another device: live again, in place */
  const reopened = useCallback((meta: IncidentMeta) => change(meta.id, { meta, readOnly: false, returnTo: null }), [change])
  const liftCover = useCallback(() => setOpen((o) => (o?.cover ? { ...o, cover: false } : o)), [])
  const leave = useCallback(() => setOpen(null), [])

  return { open, openRef, show, replaceWorkspace, reflect, closedElsewhere, reopened, liftCover, leave }
}

export type OpenEinsatzControl = ReturnType<typeof useOpenEinsatz>
