import { useCallback, useState } from 'react'
import type { BoardTool } from '../types'
import { usePlacement } from '../lib/useTacticalSelection'

/** What the Plan has in hand (Whiteboard): the armed tool with what it places next – the Karte's own
 *  placement state – and what a tool can have open: the palette, and the tapped point that waits for
 *  «Welcher Trupp?». */
export function usePlanTool() {
  const placement = usePlacement<BoardTool>('pan')
  const { setTool } = placement
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [truppPick, setTruppPick] = useState<{ x: number; y: number; floor: number } | null>(null)
  /** Arm a tool, or put the armed one down (`'pan'`): what was ready goes with the old tool, and so
   *  do the palette and «Welcher Trupp?», which belong to the tool that opened them. Every way out of
   *  a tool takes this one – each used to clear its own part of the list. */
  const armTool = useCallback((next: BoardTool) => {
    setTool(next); setPaletteOpen(next === 'symbol'); setTruppPick(null)
  }, [setTool])
  return { ...placement, paletteOpen, setPaletteOpen, truppPick, setTruppPick, armTool }
}
