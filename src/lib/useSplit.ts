import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { VERY_WIDE_QUERY } from './breakpoints'
import { loadPrefs, savePrefs } from './prefs'
import { isSplitWidth, setKeySide, setSideMover, sideOf, splitLayout, splitPx, type SplitSide, type SplitWidth } from './splitView'
import type { WorkspaceMode } from '../workspace/types'

/** a page's layout asks its pane's width (container queries): without them there is no split */
const canSplit = typeof CSS === 'undefined' || CSS.supports('container-type', 'inline-size')
/** the screen's width from VERY_WIDE_QUERY up, else 0 – so a narrower window renders nothing for it */
const screenWidth = () => (canSplit && window.matchMedia?.(VERY_WIDE_QUERY).matches ? window.innerWidth : 0)
const onResize = (changed: () => void) => {
  window.addEventListener('resize', changed)
  return () => window.removeEventListener('resize', changed)
}

/**
 * The split view's state (rules: lib/splitView). `alone` = the open page takes the whole screen, as
 * on a smaller one: the Wiedergabe, a Präsentation, «Karte verknüpfen», the Ziel being picked, the
 * Zeitplan. For the stylesheet it writes `data-split` = the layout on <html>, and `data-split-map` while
 * the Karte is seen beside the page and `data-split-side` = the side the keys act on.
 */
export function useSplit(mode: WorkspaceMode, alone: boolean, closePage: () => void) {
  const screen = useSyncExternalStore(onResize, screenWidth, () => 0)
  const [width, setWidth] = useState<SplitWidth>(() => {
    const kept = loadPrefs().splitWidth
    return isSplitWidth(kept) ? kept : 'narrow'
  })
  const [planWidth, setPlanWidth] = useState<SplitWidth>('half')
  const [side, setSide] = useState<SplitSide>('page')
  // opening a page hands it the keyboard, and a plan opens at half
  const [was, setWas] = useState(mode)
  if (was !== mode) {
    setWas(mode)
    setSide('page')
    if (mode === 'plans') setPlanWidth('half')
  }
  const layout = splitLayout({ wide: screen > 0, mode, alone, width, planWidth })
  const beside = layout === 'narrow' || layout === 'half'

  const go = useCallback((to: SplitWidth | 'closed') => {
    if (to === 'closed') { closePage(); return }
    if (mode === 'plans') { setPlanWidth(to); return }
    setWidth(to)
    savePrefs({ ...loadPrefs(), splitWidth: to })
  }, [mode, closePage])

  useLayoutEffect(() => {
    const { dataset } = document.documentElement
    if (!layout) return
    dataset.split = layout
    if (beside) dataset.splitMap = ''
    return () => { delete dataset.split; delete dataset.splitMap }
  }, [layout, beside])
  useLayoutEffect(() => {
    if (!beside) return
    const { dataset } = document.documentElement
    setKeySide(side)
    dataset.splitSide = side
    return () => { setKeySide(null); delete dataset.splitSide }
  }, [beside, side])

  useLayoutEffect(() => {
    if (!beside) return
    setSideMover(setSide)
    return () => setSideMover(null)
  }, [beside])

  // the side tapped last, or reached with Tab
  useEffect(() => {
    if (!beside) return
    const take = (el: Element | null) => {
      const to = el?.closest('.navrail') ? 'page' : sideOf(el)
      if (to) setSide(to)
    }
    const press = (e: Event) => take(e.target instanceof Element ? e.target : null)
    const tab = (e: KeyboardEvent) => { if (e.key === 'Tab') take(document.activeElement) }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('keyup', tab, true)
    return () => { window.removeEventListener('pointerdown', press, true); window.removeEventListener('keyup', tab, true) }
  }, [beside])

  return {
    layout, beside, side, setSide, go,
    /** the screen is wide enough for a split at all */
    wide: screen > 0,
    /** does the Karte stay in sight when `next` opens? */
    keepsMap: (next: WorkspaceMode) => next === 'map'
      || ['narrow', 'half'].includes(splitLayout({ wide: screen > 0, mode: next, alone, width, planWidth: next === mode ? planWidth : 'half' }) ?? ''),
    /** the page's width for its own layout (lib/pageWidth), null without a split */
    px: layout ? splitPx(layout, screen) : null,
  }
}
