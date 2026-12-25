import { useCallback, useLayoutEffect, useRef } from 'react'

// Two measured values the message lane is laid out by, written on the elements that READ them –
// never on <html>.
//
//  · `--ml-h`: the Meldeleiste's height (components/Meldeleiste). The pages stand below the strip
//    (`--ml-push`, Surface.module.css), the toasts, the Plan's «in der Nähe» banner, the Gebäude
//    card, Messen's panel and the row under the top bar start under it (`--under-alert`,
//    15-mobile), the Atemschutz-Link's shell pads for it.
//  · `--dock-w`: the width of an armed tool's column on a tablet (components/ToolDock ·
//    useRailLevel). The strip, the toasts and the «in der Nähe» banner end left of it (08-toasts ·
//    «an armed tool's column»).
//
// ⚠️ Why not <html>: an inherited custom property changed on the root restyles every element of
// the page. On the KP phone (29.11.2026, CPU ÷4) a Meldung arriving restyled 419–437 elements for
// `--ml-h` (~30 ms); on a tablet arming a tool restyled 556 for `--dock-w` (~46 ms) and putting it
// away 523. The same lesson as lib/floatRow · `data-msg-lane`.
// ⚠️ …and the properties are registered `inherits: false` (08-toasts · @property): a reader can be
// the page itself (the shell of the Trupps, the Rapport …), and an inherited value written on it
// would restyle its whole subtree again. Each reader declares and reads them on ITSELF.
//
// A reader wears the value's `reader` as its callback ref (React 19: the returned cleanup runs when
// it goes). A reader that mounts while a value stands gets it at once; one that has both wears
// `readsStripAndDock`. A new rule that reads one of these on an element names it here, and that
// element wears the ref – or it reads the fallback (0px).

/** A value one writer publishes onto every mounted reader. Writes only what changed: an unchanged
 *  value written again still restyles a reader on some engines (lib/floatRow). */
function publishedVar(name: `--${string}`, mark?: `data-${string}`) {
  let value: string | null = null
  const readers = new Set<HTMLElement>()
  const put = (el: HTMLElement) => {
    const now = el.style.getPropertyValue(name)
    if (value === null) { if (now) el.style.removeProperty(name) }
    else if (now !== value) el.style.setProperty(name, value)
  }
  return {
    /** the writer: a value in px, or null while there is none (the strip or the column is gone) */
    set(next: string | null) {
      if (next === value) return
      value = next
      readers.forEach(put)
    },
    /** a reader's callback ref – stable, so React attaches it once per element */
    reader(el: HTMLElement | null): (() => void) | undefined {
      if (!el) return undefined
      readers.add(el)
      if (mark) el.setAttribute(mark, '')
      put(el)
      return () => {
        readers.delete(el)
        if (mark) el.removeAttribute(mark)
        el.style.removeProperty(name)
      }
    },
  }
}

/** the Meldeleiste's height. Its readers are marked `data-ml-reader`, where the stylesheets
 *  derive `--ml-push` and `--under-alert` from it (08-toasts, 15-mobile). */
export const stripHeight = publishedVar('--ml-h', 'data-ml-reader')
/** The strip's bottom edge in px from the top of the window, null while none stands – for the one
 *  reader that lays itself out in JS: a plan's fit (lib/whiteboard · restView). */
let foot: number | null = null
const footReaders = new Set<() => void>()
export const stripFoot = {
  get: () => foot,
  set(next: number | null) {
    if (next === foot) return
    foot = next
    footReaders.forEach((fn) => fn())
  },
  subscribe(fn: () => void) {
    footReaders.add(fn)
    return () => { footReaders.delete(fn) }
  },
}
/** an armed tool's column width beside the tablet's rail */
export const dockWidth = publishedVar('--dock-w')

type CallbackRef = (el: HTMLElement | null) => (() => void) | undefined

/** Callback refs as one, for an element several of them need. Build it ONCE (module scope or
 *  useCallback): a ref of a new identity is detached and attached again on every render. */
export function joinRefs(...refs: CallbackRef[]): CallbackRef {
  return (el) => {
    if (!el) return undefined
    const offs = refs.map((r) => r(el))
    return () => offs.forEach((off) => off?.())
  }
}

/** the ref of a reader of the strip's height */
export const readsStrip: CallbackRef = stripHeight.reader
/** the ref of a reader of the column's width (the strip itself) */
export const readsDock: CallbackRef = dockWidth.reader
/** the ref of a reader of both (the toasts, the «in der Nähe» banner) */
export const readsStripAndDock = joinRefs(stripHeight.reader, dockWidth.reader)

/** An object ref that is also a reader, for an element whose component needs its own ref too:
 *  `const [ref, attach] = useReaderRef<HTMLDivElement>(readsStrip)`, then `ref={attach}`. */
export function useReaderRef<T extends HTMLElement>(reader: CallbackRef) {
  const ref = useRef<T | null>(null)
  const attach = useCallback((el: T | null) => {
    ref.current = el
    const off = reader(el)
    return () => { ref.current = null; off?.() }
  }, [reader])
  return [ref, attach] as const
}

/** …and an element held in state, where the component's ref does not run a cleanup (Overlay). */
export function useReader(el: HTMLElement | null, reader: CallbackRef): void {
  useLayoutEffect(() => (el ? reader(el) : undefined), [el, reader])
}
