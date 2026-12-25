import { useLayoutEffect } from 'react'

/** Where «eingepasst» stands NOW: the fitted board, or while a message strip lies on the plan a
 *  little smaller and lower (lib/whiteboard · restView). `top` is the lane's start it was made for,
 *  `cols` the columns the Gebäude's storeys stand in (lib/floorArrangement), `shiftX` how far right of
 *  the canvas centre that grid sits (px) – a zoom keeps the spot under the cursor by it. */
export interface BoardRest { scale: number; x: number; y: number; top: number; cols?: number; shiftX?: number }

/** Hands the plan's view where «eingepasst» stands now (useBoardView · takeRest, which does nothing
 *  while it has not moved). A hook of its own because the fit it is made from is computed further down
 *  than the view (Whiteboard). A LAYOUT effect: the board must not paint one frame at the old place. */
export function useBoardRest(takeRest: (rest: BoardRest, hold: boolean) => void, rest: BoardRest, hold: boolean) {
  useLayoutEffect(() => { takeRest(rest, hold) })
}
