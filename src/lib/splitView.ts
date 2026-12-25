// The split view of a very wide screen (breakpoints · VERY_WIDE_QUERY): a page LEFT, the Karte right,
// one edge between them. This module is its rules, pure: which layout a page gets, the steps of the
// edge, and which side the keyboard belongs to. lib/useSplit holds the state, IncidentWorkspace
// draws the two panes, styles/21-split.css lays them out.
//
// Which page is open stays the workspace's `mode` (`map` = the Karte alone). The width is the
// device's (lib/prefs · splitWidth): no workspace write, no Verlauf row. A plan opens at half each
// time, whatever the pages were last; how it is stepped then is not remembered.

import type { WorkspaceMode } from '../workspace/types'

/** narrow = as wide as the top bar, half = half of the screen, full = the page with only the edge
 *  beside it: the Karte is covered */
export type SplitWidth = 'narrow' | 'half' | 'full'
export type SplitSide = 'page' | 'map'

const STEPS: readonly SplitWidth[] = ['narrow', 'half', 'full']
/** px of the narrow page: the top bar and 16px on each side of it (21-split.css has the same number) */
const NARROW_PX = 1040
/** px a full page leaves for the edge */
const FULL_GAP = 28

export const isSplitWidth = (v: unknown): v is SplitWidth => STEPS.includes(v as SplitWidth)

/** The layout of the page on screen, or null for the full screen without an edge – as on every
 *  smaller screen. `alone`: something needs the whole screen (useSplit names what). */
export function splitLayout({ wide, mode, alone, width, planWidth }: {
  wide: boolean; mode: WorkspaceMode; alone: boolean; width: SplitWidth; planWidth: SplitWidth
}): SplitWidth | null {
  if (!wide || alone || mode === 'map') return null
  return mode === 'plans' ? planWidth : width
}

/** One step of the edge: −1 to the left (a narrower page, then none), 1 to the right. */
export function stepSplit(from: SplitWidth, dir: -1 | 1): SplitWidth | 'closed' {
  const at = STEPS.indexOf(from) + dir
  return at < 0 ? 'closed' : STEPS[Math.min(at, STEPS.length - 1)]
}

/** The page's right edge in px – the width of a screen its layout may count on. */
export function splitPx(width: SplitWidth, screen: number): number {
  return width === 'narrow' ? NARROW_PX : width === 'half' ? Math.round(screen / 2) : screen - FULL_GAP
}

/** shorter than this a drag is a slip and the edge goes back */
const DRAG_MIN = 40
/** Where a drag of the edge ends: at the next step in its direction, never further. */
export function dragSplit(from: SplitWidth, dx: number): SplitWidth | 'closed' {
  return Math.abs(dx) < DRAG_MIN ? from : stepSplit(from, dx < 0 ? -1 : 1)
}

/** The surface the keys act on: the side tapped last. */
export const keyMode = (mode: WorkspaceMode, layout: SplitWidth | null, side: SplitSide): WorkspaceMode =>
  layout && layout !== 'full' && side === 'map' ? 'map' : mode

/** The side of a split view an element belongs to; null for the edge, the bars and the messages. */
export const sideOf = (el: Element | null | undefined): SplitSide | null =>
  el?.closest('.page-pane') ? 'page' : el?.closest('.map-pane, .app > .maplibregl-map') ? 'map' : null

// ── which side has the keyboard, for the listeners each surface keeps on the window ──
let active: SplitSide | null = null
/** useSplit says it: null while the two do not stand side by side */
export const setKeySide = (side: SplitSide | null) => { active = side }
/** Does a page stand beside the Karte now? */
export const besideKarte = () => active !== null
/** May this side's own window listener act (Escape, Delete, Page keys)? Always, without a split. */
export const keysFor = (side: SplitSide): boolean => active === null || active === side

let mover: ((side: SplitSide) => void) | null = null
/** useSplit says how the keyboard changes sides, null while the two do not stand side by side */
export const setSideMover = (move: typeof mover) => { mover = move }
/** Hand the keyboard to a side. False when there are no two sides: then the caller goes there. */
export function moveToSide(side: SplitSide): boolean {
  mover?.(side)
  return mover !== null
}
