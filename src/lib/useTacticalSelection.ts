import { useCallback, useState, type SetStateAction } from 'react'
import type { LngLat, MapTool, ShapeKind } from '../types'

/** One value, so the parts cannot disagree: a ready symbol stands only under `symbol`, a ready Form
 *  only under `shape`. */
interface Placing<T extends string> {
  tool: T | 'symbol' | 'shape'
  symbol?: { name: string; label?: string }
  shape?: ShapeKind
  lock: boolean
}

/** The armed tool and what it will place next — the pending symbol / shape and the place-lock —
 *  identical on both surfaces: the Lage map (through useTacticalSelection below) and the Plan
 *  board (Whiteboard), which differ only in their tool vocabulary and their rest tool
 *  (`'select'` / `'pan'`). Session-only, never persisted or synced.
 *  Making a symbol or a Form ready arms its tool, and changing the tool puts down whatever was ready:
 *  a rectangle left ready under Linie took the next Esc, and came back with the Symbol key (22.12.2026).
 *  `pendingLabel` is the name the symbol is placed WITH – an own vehicle found by its Bezeichnung
 *  in the palette («TLF», lib/symbolSearch · vehicleHits) lands already named. Arming without
 *  one clears it, so no later Fahrzeug inherits it.
 *  «Mehrere platzieren» (`placeLock`) belongs to the pick it was switched on for: every new
 *  symbol or Form pick – and putting it down – starts one-shot again (UX sweep 29.11.2026 #15:
 *  Mehrere on for Feuer kept Rauch armed after its placement). A caller that wants a pick to
 *  start locked sets the lock after the pick (the Gebäude's Durchgang, Whiteboard · pickSymbol). */
export function usePlacement<T extends string>(rest: T) {
  const [placing, setPlacing] = useState<Placing<T>>({ tool: rest, lock: false })
  const { tool, symbol, shape, lock: placeLock } = placing
  const setTool = useCallback((next: Placing<T>['tool']) => {
    setPlacing((p) => (p.tool === next ? p : { tool: next, lock: false }))
  }, [])
  const setPending = useCallback((name: string | null, label?: string) => {
    setPlacing((p) => ({ tool: name ? 'symbol' : p.tool, symbol: name ? { name, label } : undefined, shape: name ? undefined : p.shape, lock: false }))
  }, [])
  const setPendingShape = useCallback((next: ShapeKind | null) => {
    setPlacing((p) => ({ tool: next ? 'shape' : p.tool, shape: next ?? undefined, symbol: next ? undefined : p.symbol, lock: false }))
  }, [])
  const setPlaceLock = useCallback((next: SetStateAction<boolean>) => {
    setPlacing((p) => ({ ...p, lock: typeof next === 'function' ? next(p.lock) : next }))
  }, [])
  return { tool, setTool, pending: symbol?.name ?? null, pendingLabel: symbol?.label, setPending, pendingShape: shape ?? null, setPendingShape, placeLock, setPlaceLock }
}

/** Session-only tactical editing state for the Lage map surface: the placement state above,
 *  the Team coord awaiting its Trupp, and what's selected (a single entity or drawing, or a
 *  lasso'd group spanning both). None of it is persisted or synced — it's cleared on replay
 *  entry (enterReplay) and threaded into useMapDrawing (which owns the draft + draw-style state),
 *  so the handlers behave identically to their former inline selves. The Plan keeps its own
 *  selection (one id across every kind), so it shares only `usePlacement`. */
export function useTacticalSelection() {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const placement = usePlacement<MapTool>('select')
  // map Team tool: the tapped coord awaiting the «Welcher Trupp?» choice (mirrors the plan)
  const [teamPick, setTeamPick] = useState<LngLat | null>(null)
  const [selectedDrawingId, setSelectedDrawing] = useState<string | null>(null)
  // the Leitung a tap lit (lib/followLine). Following is NOT a selection – no handles, no bar, no
  // Delete – and every write of the selection ends it, so «Bearbeiten», a tap on the empty map, Esc
  // and another object all go through the one setter they used already.
  const [followedLineId, setFollowedLineId] = useState<string | null>(null)
  const setSelectedDrawingId = useCallback((next: SetStateAction<string | null>) => { setFollowedLineId(null); setSelectedDrawing(next) }, [])
  // marquee group selection — mutually exclusive with single-edit selection. The lasso boxes
  // drawings AND placed entities (symbols/shapes/notes), so the group spans both sets.
  const [selectedDrawIds, setSelectedDrawIds] = useState<string[]>([])
  const [selectedEntityIds, setSelectedEntityIds] = useState<string[]>([])
  return {
    ...placement,
    selectedId, setSelectedId,
    teamPick, setTeamPick,
    selectedDrawingId, setSelectedDrawingId,
    followedLineId, setFollowedLineId,
    selectedDrawIds, setSelectedDrawIds,
    selectedEntityIds, setSelectedEntityIds,
  }
}
