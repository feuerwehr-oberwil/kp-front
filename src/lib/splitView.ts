// The split view of a very wide screen (breakpoints · VERY_WIDE_QUERY): a page LEFT, the Karte right,
// one edge between them. This module is its rules, pure: which layout a page gets, how far the edge
// goes and where a drag of it ends, and which side the keyboard belongs to. lib/useSplit holds the
// state, IncidentWorkspace draws the two panes, styles/21-split.css lays them out.
//
// Which page is open stays the workspace's `mode` (`map` = the Karte alone). The width is the
// device's (lib/prefs · splitWidth): no workspace write, no Verlauf row. A plan opens at half each
// time, whatever the pages were last; how its edge is moved then is not remembered.

import type { WorkspaceMode } from '../workspace/types'

/** Where the edge stands: px from the left, or half of whatever screen it is */
export type SplitWidth = number | 'half'
/** beside = page and Karte, full = the page covers the Karte, with a tab at its right to bring it back */
export type SplitLayout = 'beside' | 'full'
export type SplitSide = 'page' | 'map'

/** px of the narrowest page: the top bar and 16px on each side of it */
export const PAGE_MIN = 1040
/** px the Karte keeps: its chips and its view bar stand side by side at its foot */
const MAP_MIN = 640
/** …and beside the open Verlauf: its column with the channels (21-split.css · --split-r), or, where it
 *  lies on the Karte, the drawer with the tool rail beside it */
const VERLAUF_COLUMN = 644
const VERLAUF_ON_MAP = 760
/** px a full page leaves for the tab */
export const FULL_GAP = 36
/** px around half where the edge holds */
const SNAP = 26
/** px a drag has to go past the narrowest page to close it, and how near the screen's right it opens the page fully */
const CLOSE_PAST = 280
const FULL_WITHIN = 420

/** What the device kept (lib/prefs), its older words «narrow», «half» and «full» included. */
export function readSplit({ splitWidth, splitFull }: { splitWidth?: unknown; splitFull?: unknown }): { width: SplitWidth; full: boolean } {
  return {
    width: splitWidth === 'half' ? 'half' : typeof splitWidth === 'number' && Number.isFinite(splitWidth) ? splitWidth : PAGE_MIN,
    full: splitFull === true || splitWidth === 'full',
  }
}

/** The layout of the page on screen, or null for the full screen without an edge – as on every
 *  smaller screen. `alone`: something needs the whole screen (useSplit names what). */
export function splitLayout({ wide, mode, alone, full, planFull }: {
  wide: boolean; mode: WorkspaceMode; alone: boolean; full: boolean; planFull: boolean
}): SplitLayout | null {
  if (!wide || alone || mode === 'map') return null
  return (mode === 'plans' ? planFull : full) ? 'full' : 'beside'
}

/** The widest page beside the Karte. `third`: the screen has room for the Verlauf as a column. */
export function splitMax(screen: number, verlauf: boolean, third: boolean): number {
  return screen - (verlauf ? (third ? VERLAUF_COLUMN + MAP_MIN : VERLAUF_ON_MAP) : MAP_MIN)
}

/** The page's right edge in px – the width of a screen its layout may count on. */
export const splitPx = (width: SplitWidth, screen: number, max: number): number =>
  Math.round(Math.max(PAGE_MIN, Math.min(width === 'half' ? screen / 2 : width, max)))

/** Where the edge stands while it is dragged to `x`, and what letting go there does. */
export function dragSplit(x: number, screen: number, max: number): { px: number; to: SplitWidth | 'closed' | 'full' } {
  const px = splitPx(x, screen, max)
  if (x < PAGE_MIN - CLOSE_PAST) return { px, to: 'closed' }
  if (x > screen - FULL_WITHIN) return { px, to: 'full' }
  const half = splitPx('half', screen, max)
  return half === Math.round(screen / 2) && Math.abs(x - half) < SNAP ? { px: half, to: 'half' } : { px, to: px }
}

/** The surface the keys act on: the side tapped last. */
export const keyMode = (mode: WorkspaceMode, layout: SplitLayout | null, side: SplitSide): WorkspaceMode =>
  layout === 'beside' && side === 'map' ? 'map' : mode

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
