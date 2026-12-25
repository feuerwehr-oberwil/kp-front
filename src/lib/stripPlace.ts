import { useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * WHERE the Meldeleiste stands on a wide screen: beside the top bar when it fits, else under it as on
 * every other width. The bar's width changes (recording, GPS, sharing), so it is measured, and the
 * place is written on the strip as `data-beside` (08-toasts · «beside the bar»):
 *
 * - `row`  – the whole strip is as high as the bar: nothing hangs, so nothing below has to move.
 * - `hang` – the first row stands beside the bar and the rest hangs under it. It then keeps clear of
 *   what stands at the right edge (a symbol's panel, the Verlauf, a tool's column).
 * - absent – under the bar.
 *
 * It fits when no title and no sub-line is cut that is whole under the bar: an alarm says as much here
 * as there. ⚠️ All tries run in one layout pass and nothing is painted in between, and the answer does
 * not depend on where the strip stands. After a «no» the room has to grow by `REGAIN` before the same
 * words are tried again, so a bar that changes by a few pixels moves nothing.
 */
export type StripPlace = 'row' | 'hang' | null

/** px between the bar and the strip */
const GAP = 12
/** narrower than this no row reads well: glyph, title, two buttons, arrow */
const MIN_WIDTH = 560
const REGAIN = 24
/** the strip's lowest foot beside the bar with nothing hanging: 8px over the rails and the pages */
const ROW_FOOT = 80

const cutTexts = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>('.ml-title, .ml-sub'))
  .filter((t) => t.scrollHeight > t.clientHeight + 1 || t.scrollWidth > t.clientWidth + 1).length

const setPlace = (el: HTMLElement, place: StripPlace) => {
  if (place) el.dataset.beside = place
  else delete el.dataset.beside
}

export function placeStrip(el: HTMLElement, bar: HTMLElement, refused: { room: number } | null): { place: StripPlace; room: number } {
  el.style.setProperty('--ml-x', `${Math.ceil(bar.getBoundingClientRect().right) + GAP}px`)
  setPlace(el, null)
  const cutBelow = cutTexts(el)
  let room = 0
  // over the Karte home's alarm card the strip stands under that card (08-toasts · --nudge-reserve)
  if (!document.querySelector('[data-alarm-nudge]')) {
    for (const place of ['row', 'hang'] as const) {
      setPlace(el, place)
      const width = el.offsetWidth
      room = Math.max(room, width)
      if (width < MIN_WIDTH || (refused && width < refused.room + REGAIN)) continue
      if (place === 'row' && el.offsetTop + el.offsetHeight > ROW_FOOT) continue
      if (cutTexts(el) <= cutBelow) return { place, room }
    }
  }
  setPlace(el, null)
  return { place: null, room }
}

/** Keeps the strip at its place while `on`. `words` = what the rows say: other words are tried anew.
 *  Call it before the effect that publishes the strip's height. */
export function useStripPlace(on: boolean, box: RefObject<HTMLElement | null>, host: HTMLElement | null, words: string): void {
  const refused = useRef<{ words: string; room: number } | null>(null)
  useLayoutEffect(() => {
    const el = box.current
    const bar = el?.parentElement?.querySelector<HTMLElement>('.topbar')
    if (!on || !el || !bar) return
    let size = ''
    const place = () => {
      const last = refused.current?.words === words ? refused.current : null
      const now = placeStrip(el, bar, last)
      refused.current = now.place ? null : { words, room: last ? Math.min(last.room, now.room) : now.room }
      size = `${el.offsetWidth}x${el.offsetHeight}`
    }
    place()
    if (typeof ResizeObserver === 'undefined') return () => setPlace(el, null)
    const ro = new ResizeObserver(() => place())
    ro.observe(bar)
    // the lane's free width: the window, the rails, a panel at the right edge (08-toasts · .ml-lane)
    const lane = el.querySelector('.ml-lane')
    if (lane) ro.observe(lane)
    // …and its own size, when something else changed it (the Tafel folds the rows into a count)
    const own = new ResizeObserver(() => { if (size !== `${el.offsetWidth}x${el.offsetHeight}`) place() })
    own.observe(el)
    return () => { ro.disconnect(); own.disconnect(); setPlace(el, null) }
  }, [on, box, host, words])
}
