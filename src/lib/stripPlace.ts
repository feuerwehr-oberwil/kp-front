import { useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import { getMeldeleisteHost, subscribeMeldeleisteHost } from './meldeleisteHost'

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
 * Beside a page (lib/splitView) the strip stands over the Karte and never over the page: from the
 * Karte's own edge if the bar ends before it. Where neither place fits, because the Verlauf and an editor
 * take the pane, it takes the pane's whole width (`over`): an alarm is never cut for a panel.
 *
 * It fits when no title and no sub-line is cut that is whole under the bar: an alarm says as much here
 * as there. ⚠️ All tries run in one layout pass and nothing is painted in between, and the answer does
 * not depend on where the strip stands. After a «no» the room of THAT place has to grow by `REGAIN`
 * before the same words are tried there again, so a bar that changes by a few pixels moves nothing –
 * and a panel that closes gives `hang` its room back while `row` is as wide as before.
 */
export type StripPlace = 'row' | 'hang' | 'over' | null
/** the width each place was refused at */
type Refused = Partial<Record<'row' | 'hang', number>>

/** px between the bar and the strip */
const GAP = 12
/** …and between the split view's edge and the strip */
const PANE_INSET = 16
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

/** Where the Karte begins while the messages stand over it beside a page, else 0. */
export const splitMapLeft = () => ('splitLane' in document.documentElement.dataset
  ? document.querySelector('.map-pane')?.getBoundingClientRect().left ?? 0 : 0)

/** Where the free part of the top row begins: right of the bar, over the Karte where that stands beside a
 *  page, and clear of the Karte home's alarm card, which stands at the left under the bar. */
function rowStart(bar: HTMLElement): number {
  const pane = splitMapLeft()
  const card = document.querySelector('[data-alarm-nudge]')?.getBoundingClientRect().right ?? 0
  return Math.max(Math.ceil(Math.max(bar.getBoundingClientRect().right, card)) + GAP, pane && pane + PANE_INSET)
}

export function placeStrip(el: HTMLElement, bar: HTMLElement, refused: Refused): { place: StripPlace; refused: Refused } {
  const pane = splitMapLeft()
  el.style.setProperty('--ml-x', `${rowStart(bar)}px`)
  setPlace(el, null)
  const cutBelow = cutTexts(el)
  const no: Refused = {}
  for (const place of ['row', 'hang'] as const) {
    setPlace(el, place)
    const width = el.offsetWidth
    const last = refused[place]
    if (last !== undefined && width < last + REGAIN) { no[place] = Math.min(last, width); continue }
    const fits = width >= MIN_WIDTH && (place === 'hang' || el.offsetTop + el.offsetHeight <= ROW_FOOT) && cutTexts(el) <= cutBelow
    if (fits) return { place, refused: {} }
    no[place] = width
  }
  setPlace(el, pane ? 'over' : null)
  return { place: pane ? 'over' : null, refused: no }
}

/** Keeps the strip at its place while `on`. `words` = what the rows say: other words are tried anew.
 *  Call it before the effect that publishes the strip's height. */
export function useStripPlace(on: boolean, box: RefObject<HTMLElement | null>, host: HTMLElement | null, words: string): void {
  const refused = useRef<{ words: string; at: Refused }>({ words, at: {} })
  useLayoutEffect(() => {
    const el = box.current
    const bar = el?.parentElement?.querySelector<HTMLElement>('.topbar')
    if (!on || !el || !bar) return
    let size = ''
    /** texts it cuts where it was last placed */
    let cut = 0
    const place = () => {
      refused.current = { words, at: placeStrip(el, bar, refused.current.words === words ? refused.current.at : {}).refused }
      size = `${el.offsetWidth}x${el.offsetHeight}`
      cut = cutTexts(el)
    }
    place()
    if (typeof ResizeObserver === 'undefined') return () => setPlace(el, null)
    // …but not at each step of the split view's edge: the strip slides along by CSS (21-split.css), and
    // the tries write and read the layout several times. It is placed anew where the edge comes to rest
    // – and on the way as soon as its place no longer holds it, so an alarm stays readable.
    const root = document.documentElement
    const moving = () => 'splitLive' in root.dataset
    const outgrown = () => {
      const { beside } = el.dataset
      return beside !== 'over' && (el.offsetWidth < MIN_WIDTH || cutTexts(el) > cut || (beside === 'row' && el.offsetTop + el.offsetHeight > ROW_FOOT))
    }
    const turned = new MutationObserver((changes) => {
      const elsewhere = changes.some((c) => c.attributeName === 'data-split-lane')
      // what had no room over the Karte may have it here, and the other way round
      if (elsewhere) refused.current.at = {}
      if (elsewhere || !moving()) place()
    })
    turned.observe(root, { attributeFilter: ['data-split-live', 'data-split-lane'] })
    // the bar, the lane's free width (the window, the rails, a panel at the right edge: 08-toasts · .ml-lane)
    // and its own size, when something else changed it (the Tafel folds the rows into a count)
    const ro = new ResizeObserver((entries) => {
      const again = moving() ? outgrown() : entries.some((e) => e.target !== el) || size !== `${el.offsetWidth}x${el.offsetHeight}`
      if (again) place()
    })
    for (const part of [bar, el.querySelector('.ml-lane'), el]) if (part) ro.observe(part)
    return () => { turned.disconnect(); ro.disconnect(); setPlace(el, null) }
  }, [on, box, host, words])
}

/** a toast lane narrower than this wraps its sentence under «Rückgängig» */
const TOAST_MIN = 480

/** The toasts of a wide screen start where the strip starts: `--ml-x` on the toaster, and `data-beside`
 *  while the top row has the room. The stylesheet decides the rest (08-toasts): in the top row while no
 *  strip stands, under the strip while that is beside the bar, else in the lane under the bar. */
export function useToastPlace(on: boolean, ref: RefObject<HTMLElement | null>): void {
  const host = useSyncExternalStore(subscribeMeldeleisteHost, getMeldeleisteHost, () => null)
  useLayoutEffect(() => {
    const el = ref.current
    const bar = host?.querySelector<HTMLElement>('.topbar')
    if (!on || !el || !bar) return
    const place = () => {
      el.style.setProperty('--ml-x', `${rowStart(bar)}px`)
      el.dataset.beside = ''
      const { paddingLeft, paddingRight } = getComputedStyle(el)
      if (!bar.offsetWidth || el.offsetWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) < TOAST_MIN) delete el.dataset.beside
    }
    place()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    // its own width too: the lane gets narrower or wider with a panel at its right
    ro?.observe(bar); ro?.observe(el)
    const turned = new MutationObserver(place)
    turned.observe(document.documentElement, { attributeFilter: ['data-split-live', 'data-split-lane'] })
    window.addEventListener('resize', place)
    return () => {
      ro?.disconnect(); turned.disconnect(); window.removeEventListener('resize', place)
      delete el.dataset.beside; el.style.removeProperty('--ml-x')
    }
  }, [on, ref, host])
}
