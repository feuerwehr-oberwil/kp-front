import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from 'react'
import { useMediaQuery } from './useIsPhone'

/** The width a page stands in while the split view gives it a pane (lib/splitView), else null: then
 *  it is the screen's. Its CSS twin is the `page` container (styles/21-split.css). */
export const PageWidth = createContext<number | null>(null)

/** …and the width while the edge moves: the panes follow it by CSS and no component renders per
 *  frame, so only a page's own breakpoint that is crossed renders that page. null = the edge rests. */
let moving: number | null = null
const listeners = new Set<() => void>()
export function setMovingWidth(px: number | null): void {
  moving = px
  listeners.forEach((tell) => tell())
}
const onMoving = (tell: () => void) => { listeners.add(tell); return () => { listeners.delete(tell) } }

/** Inside a page that stands beside the Karte. Both have a tool rail and a view bar then, and those
 *  publish their widths under names of their own (21-split.css maps them back inside the pane). */
export const BesideMap = createContext(false)
export const useBesideMap = () => useContext(BesideMap)

const minWidth = (query: string) => Number(/^\(min-width: (\d+)px\)$/.exec(query)?.[1] ?? NaN)

/** Is a page of `width` as wide as the plain `(min-width: …)` query asks? */
export const pageMatches = (width: number, query: string) => width >= minWidth(query)

/** `useMediaQuery` for a page's own layout: asks the page's width, not the screen's. */
export function usePageQuery(query: string): boolean {
  const screen = useMediaQuery(query)
  const width = useContext(PageWidth)
  const at = () => (width == null ? screen : pageMatches(moving ?? width, query))
  return useSyncExternalStore(onMoving, at, at)
}

/** A page whose view needs the whole screen says so while it is on it (lib/useSplit · `alone`). */
export function useWholeWidth(on: boolean, tell?: (on: boolean) => void): void {
  useLayoutEffect(() => {
    if (!on) return
    tell?.(true)
    return () => tell?.(false)
  }, [on, tell])
}
