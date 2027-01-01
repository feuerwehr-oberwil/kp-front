import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { surfaceSettled } from './besideObject'
import { THIRD_COLUMN_QUERY, VERY_WIDE_QUERY } from './breakpoints'
import { setMovingWidth } from './pageWidth'
import { loadPrefs, savePrefs } from './prefs'
import { FULL_GAP, readSplit, setKeySide, setSideMover, sideOf, splitLayout, splitMax, splitPx, type SplitSide, type SplitWidth } from './splitView'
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
 * The page's own layout while the edge moves. It follows each step where a frame can afford it. Where
 * its layout is heavy (sixty people, the Trupps cards) it takes at most a quarter of the time: the edge
 * and the map go on at every step and the page catches up a few times a second, and when the hand rests.
 */
const CHEAP_MS = 8
const pageLayout = {
  next: 0,
  timer: 0,
  follow(x: number) {
    clearTimeout(this.timer)
    const now = performance.now()
    if (now < this.next) { this.timer = window.setTimeout(() => this.follow(x), this.next - now); return }
    document.documentElement.style.setProperty('--page-w', `${x}px`)
    setMovingWidth(x)
    requestAnimationFrame(() => {
      // a task queued here runs after this frame's style, layout and paint
      const from = performance.now()
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = () => {
        port1.close()
        const cost = performance.now() - from
        this.next = cost > CHEAP_MS ? performance.now() + 3 * cost : 0
      }
      port2.postMessage(0)
    })
  },
  rest() {
    clearTimeout(this.timer)
    this.next = 0
    document.documentElement.style.removeProperty('--page-w')
    setMovingWidth(null)
  },
}

/** Every place the edge can be sent to: a width, `beside` = the last one, `full` and `closed`. */
export type SplitGoal = SplitWidth | 'beside' | 'full' | 'closed'

/**
 * The split view's state (rules: lib/splitView). `alone` = the open page takes the whole screen, as
 * on a smaller one: the Wiedergabe, a Präsentation, «Karte verknüpfen», the Ziel being picked, the
 * Zeitplan. `verlauf` = the Verlauf is open and wants room on the Karte's side.
 *
 * For the stylesheet it writes on <html>: `--split-x` = the page's right edge, `data-split` while a page
 * has an edge, `data-split-map` while the Karte is seen beside it, `data-split-lane` while the
 * messages stand over it there, `data-split-side` = the side the
 * keys act on. While the edge moves (`move`) it writes `--split-x`, and `--page-w` for the page's layout; `data-split-live` with
 * `--map-from` hold the map at one size (21-split.css): a canvas resized every frame stutters.
 */
export function useSplit(mode: WorkspaceMode, alone: boolean, verlauf: boolean, closePage: () => void) {
  const screen = useSyncExternalStore(onResize, screenWidth, () => 0)
  const [{ width, full }, setKept] = useState(() => readSplit(loadPrefs()))
  const [plan, setPlan] = useState<{ width: SplitWidth; full: boolean }>({ width: 'half', full: false })
  const [side, setSide] = useState<SplitSide>('page')
  // opening a page hands it the keyboard, and a plan opens at half
  const [was, setWas] = useState(mode)
  if (was !== mode) {
    setWas(mode)
    setSide('page')
    if (mode === 'plans') setPlan({ width: 'half', full: false })
  }
  const layout = splitLayout({ wide: screen > 0, mode, alone, full, planFull: plan.full })
  const beside = layout === 'beside'
  const third = screen > 0 && window.matchMedia(THIRD_COLUMN_QUERY).matches
  const max = splitMax(screen, verlauf, third)
  const place = splitPx(mode === 'plans' ? plan.width : width, screen, max)
  const px = layout === 'full' ? screen - FULL_GAP : layout ? place : null

  const rest = useRef(px)
  /** The edge on its way to `x`, or null: it rests where the state says. `from` = the furthest left it
   *  goes on this way – the map is held at the size it has there. `alone`: this way begins or ends with
   *  one side alone, and the messages stand on it as they do there. */
  const move = useCallback((x: number | null, from = 0, alone = false) => {
    const { dataset, style } = document.documentElement
    if (x === null) {
      delete dataset.splitLive
      if ('splitMap' in dataset) dataset.splitLane = ''
      style.removeProperty('--map-from')
      if (rest.current !== null) style.setProperty('--split-x', `${rest.current}px`)
      pageLayout.rest()
      surfaceSettled(true)
    } else {
      if (!('splitLive' in dataset)) dataset.splitLive = ''
      if (alone) delete dataset.splitLane
      style.setProperty('--map-from', `${from}px`)
      style.setProperty('--split-x', `${x}px`)
      pageLayout.follow(x)
    }
  }, [])

  /** Send the edge there and let it rest; returns where that is. The panes take their new size in the
   *  same frame. */
  const go = useCallback((to: SplitGoal) => {
    const next = (was: { width: SplitWidth; full: boolean }) =>
      ({ width: typeof to === 'number' || to === 'half' ? to : was.width, full: to === 'full' })
    flushSync(() => {
      if (to === 'closed') closePage()
      else if (mode === 'plans') setPlan(next)
      else {
        const kept = next({ width, full })
        setKept(kept)
        savePrefs({ ...loadPrefs(), splitWidth: kept.width, splitFull: kept.full })
      }
    })
    move(null)
    return rest.current
  }, [mode, width, full, closePage, move])

  useLayoutEffect(() => {
    rest.current = px
    const { dataset, style } = document.documentElement
    if (px === null) return
    dataset.split = ''
    style.setProperty('--split-x', `${px}px`)
    return () => { delete dataset.split; style.removeProperty('--split-x') }
  }, [px])
  useLayoutEffect(() => {
    if (!beside) return
    const { dataset } = document.documentElement
    dataset.splitMap = ''
    dataset.splitLane = ''
    return () => { delete dataset.splitMap; delete dataset.splitLane }
  }, [beside])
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
    layout, beside, side, setSide, go, move, max, screen,
    /** where the page ends beside the Karte, now or when it comes back from full */
    place,
    /** the Verlauf lies on the Karte beside the page, down to its lowest line of chips */
    verlaufOnMap: beside && verlauf && !third,
    /** the screen is wide enough for a split at all */
    wide: screen > 0,
    /** does the Karte stay in sight when `next` opens? */
    keepsMap: (next: WorkspaceMode) => next === 'map'
      || splitLayout({ wide: screen > 0, mode: next, alone, full, planFull: next === mode && plan.full }) === 'beside',
    /** the page's width for its own layout (lib/pageWidth), null without a split */
    px,
  }
}
