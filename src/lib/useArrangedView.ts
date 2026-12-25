import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { BoardGeometry } from './floorArrangement'

interface View { scaleRef: RefObject<number>; posRef: RefObject<{ x: number; y: number }>; restRef: RefObject<{ scale: number }>; rested: RefObject<boolean>
  applyView: (scale: number, pos: { x: number; y: number }) => void; fitView: () => void; clamp: (scale: number) => number }

/**
 * The storeys stand in other places now (window, split step, Verlauf, a storey folded or added): a board
 * somebody has moved keeps the spot in its middle and the size it is drawn at. One at rest is fitted anew
 * (useBoardRest), and the plain stack holds its scale as every sheet does. A LAYOUT effect: the board
 * must not paint one frame at the old place.
 */
export function useArrangedView({ view, planId, geo, floorsTTB, fit, savedCols, colsNow }: {
  view: View
  planId: string
  geo: BoardGeometry
  floorsTTB: number[]
  /** one storey's width and the height of all of them at «eingepasst» (px); 0 = not measured yet */
  fit: { w: number; h: number }
  /** the columns the remembered view was made in; undefined = nothing remembered */
  savedCols: number | undefined
  /** kept at the columns of now, for the view memory (useBoardView) */
  colsNow: RefObject<number>
}) {
  const stood = useRef<{ planId: string; key: string; apart: boolean; floor: number; x: number; y: number; w: number } | null>(null)
  useLayoutEffect(() => {
    if (!fit.w) return
    const was = stood.current, key = `${geo.cols}|${floorsTTB.join()}|${fit.w}`
    colsNow.current = geo.cols
    // the first measured frame: only now is it known whether the remembered view was of this arrangement
    if (!was && savedCols != null && savedCols !== geo.cols) view.fitView()
    else if (was && was.planId === planId && was.key !== key && (was.apart || geo.apart) && !view.rested.current) {
      const s = view.clamp(was.w / fit.w)
      if (s <= view.restRef.current.scale || !floorsTTB.includes(was.floor)) view.fitView()
      else view.applyView(s, { x: (geo.spanX / 2 - geo.mapX(was.floor, was.x)) * fit.w * s, y: (geo.spanY / 2 - geo.mapY(was.floor, was.y)) * fit.h * s })
    }
    const w = fit.w * view.scaleRef.current, h = fit.h * view.scaleRef.current
    const mid = geo.toStack(geo.spanX / 2 - view.posRef.current.x / w, geo.spanY / 2 - view.posRef.current.y / h)
    const floor = geo.floorAt(mid[1]), [x, y] = geo.place(mid, floor)
    stood.current = { planId, key, apart: geo.apart, floor, x, y, w }
  })
}
