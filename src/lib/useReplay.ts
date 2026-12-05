import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { appConfig } from '../config/appConfig'
import { vehicleSymbolSvg, autoRotation } from './useVehiclePositions'
import { normalizeBoard, type Saved } from './workspace'
import type { VehicleAt } from './replay'
import type { BoardDoc, BuildingDoc, Entity } from '../types'

// Time-travel replay (read-only past view), extracted from App's god component. Owns the
// reconstructed-state slices; `active` is what App folds into readOnly/tacticalLocked to
// lock editing. The editor-UI reset on enter stays in App (it owns that state); here we
// just expose setActive + a clean exit.

export interface Replay {
  active: boolean
  setActive: Dispatch<SetStateAction<boolean>>
  ws: Saved | null
  /** the instant `ws` was folded for (epoch ms) — set with it, so the two never disagree;
   *  absent until the first fold and outside a replay */
  at: number | undefined
  vehicles: VehicleAt[]
  onState: (ws: Saved | null, at: number) => void
  onVehicles: (v: VehicleAt[]) => void
  /** leave replay and clear the reconstructed view */
  exit: () => void
  /** reconstructed map entities at the scrubbed instant (past blob + interpolated vehicles) */
  entities: Entity[]
  /** reconstructed Plan board at the scrubbed instant (null when not replaying) */
  board: BoardDoc | null
  /** reconstructed building/floor-stack at the scrubbed instant */
  building: BuildingDoc | null
}

export function useReplay(): Replay {
  const [active, setActive] = useState(false)
  const [ws, setWs] = useState<Saved | null>(null)
  const [at, setAt] = useState<number>()
  const [vehicles, setVehicles] = useState<VehicleAt[]>([])

  const onState = useCallback((next: Saved | null, t: number) => { setWs(next); setAt(t) }, [])
  const onVehicles = useCallback((v: VehicleAt[]) => setVehicles(v), [])
  const exit = useCallback(() => { setActive(false); setWs(null); setAt(undefined); setVehicles([]) }, [])

  // reconstructed entities/drawings during replay: the past blob's tactical layer plus
  // interpolated vehicle glyphs, named like the live map named them (VehicleAt · name).
  // Live GPS is hidden.
  const entities = useMemo<Entity[]>(() => {
    if (!active) return []
    const base = ws?.entities ?? []
    const veh: Entity[] = vehicles.map((v) => ({
      id: `replay-veh-${v.deviceId}`, kind: 'symbol', layer: appConfig.defaults.operationalLayerId,
      coord: v.coord, symbolSvg: vehicleSymbolSvg(v.name, autoRotation(v.course), v.course != null),
      label: v.name, live: true,
    }))
    return [...base, ...veh]
  }, [active, ws, vehicles])

  // Plan reconstruction: the Whiteboard reads the past board/building from the same blob
  // that drives the map, so switching to Plan shows the plan as it stood at the instant.
  const board = useMemo(() => (active ? normalizeBoard(ws?.board) : null), [active, ws])
  const building = active ? (ws?.building ?? null) : null

  // ⚠️ `at` only while replaying: a fold that lands after `exit` (its answer was already on the
  // way) sets it again, and the live board would then stand at that instant
  return { active, setActive, ws, at: active ? at : undefined, vehicles, onState, onVehicles, exit, entities, board, building }
}
