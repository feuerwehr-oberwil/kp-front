import { appConfig } from '../config/appConfig'
import { fillTemplate, formatTime } from './format'
import { serverNow } from './serverClock'
import { toast } from './ui'
import { pickTeamColor } from './teamColors'
import { newId } from './ids'
import { nextTeamName } from './placedTrupps'
import type { Doc } from './workspace'
import type { Entity, LngLat, TimelineEvent } from '../types'

interface TeamMarkerActionsDeps {
  entities: Entity[]
  /** the undoable document mutation funnel (useUndoableDoc). */
  commit: (updater: (d: Doc) => Doc) => void
  log: (icon: string, text: string, kind?: TimelineEvent['kind'], audioUrl?: string, entityId?: string) => void
  emit: (op_type: string, payload?: Record<string, unknown>) => void
  setSelectedId: (id: string | null) => void
  setSelectedDrawingId: (id: string | null) => void
  /** switch a layer this device has off back on – the marker lands on «Taktische Zeichen»
   *  (IncidentWorkspace · revealLayer) */
  revealLayer?: (id: string) => void
  /** Chip names standing on every PLAN, so a new generic team draws from the one counter of
   *  the Einsatz instead of duplicating a plan's «Trupp 1» (lib/placedTrupps · nextTruppNo). */
  placedTeamNames?: () => (string | undefined)[]
  /** the registered Trupps — their numbers count into the same counter */
  trupps?: () => { no?: number }[]
  /** Would renaming marker `id` to `label` say a «Trupp N» somebody holds (IncidentWorkspace ·
   *  teamNameTaken)? Then the rename is refused: a duplicate one device could see coming is never
   *  left for a merge to settle (docs/trupp-naming.md §7). */
  teamNameTaken?: (id: string, label: string) => boolean
}

/**
 * Lage-map team-marker (Trupp-auf-Karte) actions, lifted out of the IncidentWorkspace
 * god-component — the map-surface counterpart to the plan board's markPosition/clearTrail.
 * Marking is the ONLY way a position is recorded (moving a marker never breadcrumbs), so the
 * recorded dots ARE the Truppverfolgung; clearing them is confirm-gated.
 */
export function useTeamMarkerActions({ entities, commit, log, emit, setSelectedId, setSelectedDrawingId, placedTeamNames, trupps, teamNameTaken, revealLayer }: TeamMarkerActionsDeps) {
  const placeGenericTeam = (c: LngLat) => {
    const teams = entities.filter((e) => e.kind === 'team')
    const id = newId('trupp')
    // No claim to any particular slot, so: the first colour nobody on the Lage is wearing.
    // The old `colors[teams.length]` collided with an Atemschutz Trupp of the same index and
    // repeated itself after a deletion (see teamColors.ts).
    const color = pickTeamColor(undefined, teams.map((e) => e.color))
    const label = nextTeamName([...teams.map((e) => e.label), ...(placedTeamNames?.() ?? [])], trupps?.() ?? [])
    const marker: Entity = { id, kind: 'team', layer: appConfig.defaults.operationalLayerId, coord: c, label, t: formatTime(new Date(serverNow())), color, trail: [] }
    commit((d) => ({ ...d, entities: [...d.entities, marker] }))
    revealLayer?.(marker.layer)
    log('flag', fillTemplate(appConfig.copy.log.teamPlaced, { name: marker.label! }), 'team', undefined, id)
    emit('entity.add', { id, kind: 'team', entity: marker })
    setSelectedId(id); setSelectedDrawingId(null)
  }
  /** Rename an untracked team marker. «Team 1» is a placeholder, not a name — on the plan
   *  board a resource chip has carried a rename pen the whole time, and the map's identical
   *  pill did not, so a marker dropped via «Neues Team» was stuck with its counter forever.
   *  Quiet like the board's patchCommit: a label correction is not a Verlauf event. A marker
   *  bound to a Trupp takes its name from the Atemschutz board and is not renamed here. */
  const renameTeam = (id: string, name: string) => {
    const e = entities.find((x) => x.id === id)
    if (!e || e.kind !== 'team' || e.truppId) return
    const label = name.trim()
    if (!label || label === e.label) return
    if (teamNameTaken?.(id, label)) {
      // a toast, not an inline line: the pill's field commits on blur and is gone by then. Its
      // `kind` is the Plan chip's too (PlanAnno), so a retry replaces the pill instead of stacking.
      toast(fillTemplate(appConfig.copy.whiteboard.teamNameTaken, { name: label }), { icon: 'warn', tone: 'warn', kind: 'team-name-taken' })
      return
    }
    commit((d) => ({ ...d, entities: d.entities.map((x) => (x.id === id ? { ...x, label } : x)) }))
    emit('entity.edit', { id, patch: { label } })
  }
  // Team-marker trail ops on the Lage map — mirrors the plan board's markPosition/clearTrail.
  // Marking is the ONLY way a position is recorded (moving a marker never breadcrumbs), so the
  // rule stays unambiguous: a dot exists exactly where someone chose to log one.
  // `at`: where the marker is DRAWN, when that is not its own point – a docked Trupp stands beside
  // its host (lib/mapView · teamDockAnchor) while its coordinate is still the drop point, up to one
  // dock radius off (round 18.11.2026 evening: the time chip landed far from the Trupp).
  const markTeamPosition = (id: string, at?: LngLat) => {
    const e = entities.find((x) => x.id === id)
    if (!e || e.kind !== 'team') return
    const now = formatTime(new Date(serverNow()))
    commit((d) => ({ ...d, entities: d.entities.map((x) => (x.id === id ? { ...x, t: now, trail: [...(x.trail ?? []), { coord: at ?? x.coord, t: now, ...(x.floor == null ? null : { floor: x.floor }) }] } : x)) }))
    log('flag', fillTemplate(appConfig.copy.whiteboard.positionMarked, { name: e.label ?? '' }), 'team', undefined, id)
    // no toast (20.09.2026): the dot lands under the finger and the Verlauf has the row
    emit('entity.edit', { id, patch: { trail: 'mark' } })
  }
  // the recorded positions ARE the Truppverfolgung — one mis-tap must not silently wipe them
  // (field feedback: the ✕ read as "some centre icon that deletes all lines"). Not silently: the
  // Verlauf row says it and the ↶ takes it back (the delete rule, lib/removal) — one store step.
  const clearTeamTrail = (id: string) => {
    const e = entities.find((x) => x.id === id)
    if (!e || e.kind !== 'team' || !e.trail?.length) return
    const line = fillTemplate(appConfig.copy.whiteboard.trailCleared, { name: e.label ?? '' })
    commit((d) => ({ ...d, entities: d.entities.map((x) => (x.id === id ? { ...x, trail: [] } : x)) }))
    log('cross', line)
    emit('entity.edit', { id, patch: { trail: 'clear' } })
  }
  return { placeGenericTeam, renameTeam, markTeamPosition, clearTeamTrail }
}
