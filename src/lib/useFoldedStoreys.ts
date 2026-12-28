import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { foldedStoreyTeams, loadHiddenFloors, saveHiddenFloors, shownFloors, storeysToReveal, type StoreyTeam } from './floorPrefs'
import { truppMarkerTone } from './truppLines'
import { truppOut } from './truppPhase'
import { useHeldWhilePressed } from './useHeldWhilePressed'
import type { BoardAnno, BuildingDoc, Trupp } from '../types'

/** `floors` when there is no stack – one identity, so nothing downstream recomputes */
const NO_FLOORS: number[] = []

/**
 * Which storeys of the Gebäude stack the Whiteboard draws, and what it folds away. The fold is this
 * DEVICE's (lib/floorPrefs): it never reaches the synced workspace, so the Karte, the other tablets
 * and the Rapport keep the whole building. Everything that changes it goes through here: the eye,
 * a jump to a folded storey (`reveal`), and a Trupp set onto one or in alarm there.
 */
export function useFoldedStoreys({ building, incidentId, annos, trupps, severities, sheet, replay, hold }: {
  /** the stacked building; null on every other sheet */
  building: BuildingDoc | null
  incidentId?: string
  annos: readonly BoardAnno[]
  trupps: readonly Trupp[]
  severities?: Readonly<Record<string, 1 | 2>>
  /** the sheet on screen – the first look after a switch only seeds */
  sheet: string
  replay: boolean
  /** the storeys may stand side by side: a gesture keeps the ones it started among */
  hold: boolean
}) {
  /** every storey the building HAS, top-to-bottom, whatever this device has folded away */
  const all = useMemo(() => (building ? [...building.floors].sort((a, b) => b - a) : NO_FLOORS), [building])
  const [hidden, setHidden] = useState<number[]>(() => (incidentId ? loadHiddenFloors(incidentId) : []))
  const [hiddenOf, setHiddenOf] = useState(incidentId)
  // adjusted while rendering: no commit shows one Einsatz the fold of another
  if (hiddenOf !== incidentId) {
    setHiddenOf(incidentId)
    setHidden(incidentId ? loadHiddenFloors(incidentId) : [])
  }
  const shown = useHeldWhilePressed(useMemo(() => shownFloors(all, hidden), [all, hidden]), () => hold)
  const put = useCallback((next: number[]) => {
    setHidden(next)
    if (incidentId) saveHiddenFloors(incidentId, next)
  }, [incidentId])

  /** Fold a storey away, or bring it back. ⚠️ The LAST visible one cannot be folded: a stack with
   *  no tile has nothing left to tap, and the way back would be gone with it. */
  const toggle = (f: number) => {
    if (hidden.includes(f)) { put(hidden.filter((x) => x !== f)); return }
    if (shown.length <= 1) return
    put([...hidden, f])
  }
  /** Bring a storey back because something is SENDING us there – a stair mark tapped on the tile
   *  below, a Leitung climbing into it. Being sent to a storey that is not on the board would
   *  otherwise pan the view into empty space (or, for the climb, do nothing at all). */
  const reveal = (f: number) => { if (hidden.includes(f)) put(hidden.filter((x) => x !== f)) }

  /** Every Trupp chip on the stack that is still IN (an out one no longer stands anywhere), with
   *  its alarm tier – what the folded strip names and what unfolds a storey. */
  const teams = useMemo<StoreyTeam[]>(() => (building ? annos.flatMap((a) => {
    if (a.kind !== 'resource' || (a.truppId && trupps.some((t) => t.id === a.truppId && truppOut(t)))) return []
    const tone = truppMarkerTone(a.truppId, trupps, severities)
    return [{ id: a.id, floor: a.floor ?? 0, name: a.text ?? '', color: a.color, tone: tone === 'warn' || tone === 'crit' ? tone : null }]
  }) : []), [building, annos, trupps, severities])
  /** the Trupps on each folded storey, the one in most trouble first */
  const foldedTeams = useMemo(() => foldedStoreyTeams(teams, hidden), [teams, hidden])
  // A Trupp SET onto a folded storey – here or on another device – or one there whose alarm goes
  // critical brings the storey back; a fold over a Trupp that was already standing there stays. The
  // last look is per incident and sheet, and the first look after a mount, a sheet switch or the
  // Wiedergabe only seeds.
  const lastTeams = useRef<{ key: string; teams: Map<string, Pick<StoreyTeam, 'floor' | 'tone'>> } | null>(null)
  useEffect(() => {
    const key = `${incidentId ?? ''}|${sheet}|${replay}`
    const before = lastTeams.current?.key === key && !replay ? lastTeams.current.teams : null
    const back = storeysToReveal(before, teams, hidden)
    if (back.length) put(hidden.filter((f) => !back.includes(f)))
    lastTeams.current = { key, teams: new Map(teams.map((t) => [t.id, { floor: t.floor, tone: t.tone }])) }
  }, [teams, hidden, incidentId, sheet, replay, put])

  /** The folded-away storeys as strips: where each one belongs between the drawn tiles (`seam` =
   *  how many drawn tiles are above it) and how many folded storeys share that seam. */
  const folded = useMemo(() => {
    const rows = all.filter((f) => !shown.includes(f)).map((floor) => ({ floor, seam: shown.filter((f) => f > floor).length }))
    return rows.map((r) => {
      // the group ABOVE the top tile grows upwards, so it needs to know its own size to keep the
      // storeys in order (the highest one furthest from the board)
      const group = rows.filter((x) => x.seam === r.seam)
      return { ...r, order: group.indexOf(r), count: group.length }
    })
  }, [all, shown])

  return { all, shown, hidden, folded, foldedTeams, toggle, reveal }
}
