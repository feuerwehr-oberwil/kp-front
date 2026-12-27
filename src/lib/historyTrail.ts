// A surface's own LEVELS in the browser history – the Checkliste library's list → device → chapter
// (ChecklistLibrary on the Karte, ChecklistsView in the Einsatz; owner 20.10.2026: «swipe from the
// left to go back one section … if there's a native thing we can use»). Each level deeper is one
// counted app entry (objectVisits/route · pushAppEntry), so the native back steps up one level:
// iOS's edge swipe in the installed app (offered exactly when there is an entry to go back to),
// Android's back gesture, the browser's ‹. The surface's own back row walks the same history.
// Leaving the surface (unmount) walks back over its entries: nothing stays behind the operational
// screen it hands over to (route · the 05.10. rule).
//
//   const nav = useHistoryTrail<Sel | null>(restored, sameSel)
//   nav.at                          // the level shown
//   nav.go([null, device, chapter]) // stand on that path, top level first
//
// The entries carry no content: what each level shows lives here (`levels`), so a sibling
// (the next chapter) replaces its level in memory and never touches the history.
//
// A surface whose levels are its OWN state (the Karte: the object sheet, the plan over it) uses
// `useBackSteps` instead: it says what stands open, and hears what the user's back took away.

import { useEffect, useLayoutEffect, useState } from 'react'
import { appHistoryDepth, flatStep, isOvPath, isWalkPop, leaveAppEntries, pushAppEntry, walkBack, whenSettled } from '../objectVisits/route'
import { layerOpen, whenNoLayer } from './overlays/layer'
import { useLatest } from './useLatest'

/** How to get from level `at` of `trail` to `target` (both top level first, `target` not empty):
 *  walk back `back` entries, then push `push`. The level walked back to is replaced in memory. */
export function trailStep<T>(
  trail: readonly T[], at: number, target: readonly T[], same: (a: T, b: T) => boolean,
): { back: number; push: number } {
  let common = 0
  while (common <= at && common < target.length && same(trail[common], target[common])) common++
  const keep = Math.min(common, target.length - 1, at)
  return { back: at - keep, push: target.length - 1 - keep }
}

/** One surface's trail outside React (the hooks below hold one): `show` hears the level to show,
 *  `popped` the levels the user's back left, lowest first. */
function createTrail<T>(initial: T, show: (v: T) => void, popped: (gone: readonly T[]) => void = () => {}, flat: (v: T) => boolean = () => false) {
  const t = {
    /** what each level shows; [0] is the entry the surface opened on (not ours) */
    levels: [initial] as T[],
    /** the level the current entry is */
    at: 0,
    /** the app depth of level 0 – known from the first push on */
    base: null as number | null,
    /** the path asked for and not yet applied (go() never touches the history synchronously) */
    wanted: null as readonly T[] | null,
    mounted: false,
    same: (a: T, b: T) => a === b,
  }
  /** settled: bring the history to `wanted` */
  function apply(walked = false): void {
    const target = t.wanted
    if (!t.mounted || !target) return
    // the history moved under us (StrictMode's clean-up walked back): re-read where we stand
    if (t.base !== null) t.at = Math.max(0, Math.min(appHistoryDepth() - t.base, t.levels.length - 1))
    const { back, push } = trailStep(t.levels, t.at, target, t.same)
    if (back > 0) {
      // the rest after landing – from the newest path asked for by then
      walkBack(back, () => { t.at -= back; whenSettled(() => apply(true)) })
      return
    }
    t.wanted = null
    if (push > 0 && t.base === null) t.base = appHistoryDepth() - t.at
    for (let i = 0; i < push; i++) {
      // the first step leaves the page on the screen, or one walked back to; one that changes its
      // content on the way, and those above it, were never shown
      pushAppEntry(window.location.href, flat(target[target.length - push + i]) ? flatStep : undefined, i > 0 || !t.same(t.levels[t.at], target[target.length - push - 1]) ? 'never' : walked ? 'kept' : 'shown')
    }
    t.levels = [...target]
    t.at = target.length - 1
    show(target[t.at])
  }
  function go(target: readonly T[]): void {
    // shown at once; the history follows in a microtask (go() may be called while rendering)
    show(target[target.length - 1])
    const queued = t.wanted !== null
    t.wanted = target
    if (!queued) queueMicrotask(() => whenSettled(() => apply()))
  }
  function onPop(e: Event): void {
    // a walk is someone leaving (or our own go()); only the user's back moves a level here
    if (isWalkPop(e) || t.base === null) return
    const d = appHistoryDepth() - t.base
    if (d < 0) return // below our floor: not ours to show
    const was = t.at
    t.at = Math.min(d, t.levels.length - 1)
    show(t.levels[t.at])
    const gone = t.levels.slice(t.at + 1, was + 1)
    if (gone.length) popped(gone)
  }
  /** the surface is on screen; returns its leaving */
  function mount(): () => void {
    t.mounted = true
    // mounted again on the same state (StrictMode's dev remount): its clean-up walked our entries
    // back, so stand on the path again once that has landed
    if (!t.wanted && t.base !== null && t.at > 0) t.wanted = t.levels.slice(0, t.at + 1)
    if (t.wanted) whenSettled(() => apply())
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      t.mounted = false
      // leaving: walk back over our entries – unless something else already did (a walk to the
      // floor) or stands on top of them (a visit pushed from here walks them back itself)
      whenSettled(() => {
        if (t.mounted || t.base === null || t.at === 0) return
        if (appHistoryDepth() === t.base + t.at) walkBack(t.at)
      })
    }
  }
  return { go, mount, setSame: (same: (a: T, b: T) => boolean) => { t.same = same } }
}

/** The trail of one surface: `at` is the level shown, `go(path)` stands on `path` (top level
 *  first) – pushing, walking back or replacing in memory as `trailStep` says. Paths are compared
 *  level by level with `same`. */
export function useHistoryTrail<T>(initial: T, same: (a: T, b: T) => boolean): { at: T; go: (target: readonly T[]) => void } {
  const [shown, setShown] = useState<T>(initial)
  const [trail] = useState(() => createTrail(initial, setShown))
  useEffect(() => trail.setSame(same))
  useEffect(() => trail.mount(), [trail])
  return { at: shown, go: trail.go }
}

/** One history entry per step a surface has open (`steps`, their names, lowest first): the user's
 *  back takes the top one, and `popped` closes what it left – all of them, lowest first, after a
 *  fast double back. A step the surface closes itself takes its entry along. While a layer stands
 *  open (a sheet, a prompt) the back is the layer's, so a change waits until it is gone.
 *  `flat`: the steps that are a sheet over the same page, not a page (lib/native/swipeBack).
 *  ⚠️ LAYOUT effects: a step that gives way to a child with a trail of its own (the Karte's sheet to
 *  the Checkliste) must walk back before that child pushes. */
export function useBackSteps(steps: readonly string[], popped: (gone: readonly string[]) => void, flat: readonly string[] = []): void {
  const latest = useLatest(popped)
  const [trail] = useState(() => createTrail<string | null>(null, () => {}, (gone) => latest.current(gone.filter((g) => g !== null)), (step) => step !== null && flat.includes(step)))
  // Back on this surface by the native back out of one pushed from it (an Objektbesuch): the entries
  // it was left on still stand under us. Down to the floor first – any layer's entry stays.
  useLayoutEffect(() => whenSettled(() => {
    const { pathname, search } = window.location
    if (appHistoryDepth() > 0 && !layerOpen() && !isOvPath(pathname)) leaveAppEntries(`${pathname}${search}`)
  }), [])
  const path = steps.join('|')
  useLayoutEffect(() => {
    let current = true
    whenNoLayer(() => { if (current) trail.go([null, ...path.split('|').filter(Boolean)]) })
    return () => { current = false }
  }, [trail, path])
  useEffect(() => trail.mount(), [trail])
}
