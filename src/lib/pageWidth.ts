import { createContext, useContext, useLayoutEffect } from 'react'
import { useMediaQuery } from './useIsPhone'

/** The width a page stands in while the split view gives it a pane (lib/splitView), else null: then
 *  it is the screen's. Its CSS twin is the `page` container (styles/21-split.css). */
export const PageWidth = createContext<number | null>(null)
export const usePageWidth = () => useContext(PageWidth)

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
  const width = usePageWidth()
  return width == null ? screen : pageMatches(width, query)
}

/** A page whose view needs the whole screen says so while it is on it (lib/useSplit · `alone`). */
export function useWholeWidth(on: boolean, tell?: (on: boolean) => void): void {
  useLayoutEffect(() => {
    if (!on) return
    tell?.(true)
    return () => tell?.(false)
  }, [on, tell])
}
