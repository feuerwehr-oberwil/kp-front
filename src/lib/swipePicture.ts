// The iPhone app's swipe back (ios · SwipeBack, lib/native/swipeBack) shows the page before under the
// finger. That page is gone from the DOM by then, so the app keeps a picture of the screen for each
// step: asked for here in the same task as the step, before the next page is painted. Everywhere
// else this file does nothing.
//
// The bars stand still in that swipe, so each picture says where its content is (`contentArea`).

/** x, y, width, height in CSS px */
export type Area = [number, number, number, number]

/** `d<depth>`: the page on that history depth · `clean`: the page without the layer that opened over
 *  it · `cover`: the screen with the layers that stay open under a covering page */
export type PictureKey = `d${number}` | 'clean' | 'cover'

type Bridge = { webkit?: { messageHandlers?: { kpSwipe?: { postMessage(m: { key: PictureKey; area: Area; from?: PictureKey; none?: true } | { back: boolean }): void } } } }
const bridge = () => (globalThis as Bridge).webkit?.messageHandlers?.kpSwipe

/** the bars of the app, the messages (they stand over every page), and any page's own head or foot (`data-bar`) */
const BARS = '.topbar, .navrail, .vrail, .rp-tabs, .ml, [data-bar]'

/** Is this bar on the screen, and not under a page or a sheet? A floating bar has gaps that let
 *  the finger through, so more than one point is asked. */
function seen(bar: Element, r: DOMRect): boolean {
  if (r.width < 1 || r.height < 1) return false
  return [0.08, 0.3, 0.5, 0.7, 0.92].some((f) => bar.contains(document.elementFromPoint(r.left + r.width * f, r.top + r.height / 2)))
}

/** What moves with the finger: the screen without the bars at its edges. */
export function contentArea(): Area {
  const w = window.innerWidth, h = window.innerHeight
  let left = 0, top = 0, bottom = h
  for (const bar of document.querySelectorAll(BARS)) {
    const r = bar.getBoundingClientRect()
    if (!seen(bar, r)) continue
    // narrow and tall is a rail; a message with a long text can be tall too, but it is wide
    if (r.height > r.width && r.width < w / 2) { if (r.left < w / 4) left = Math.max(left, r.right) }
    else if (r.top < h / 2) top = Math.max(top, r.bottom)
    else bottom = Math.min(bottom, r.top)
  }
  return [left, top, w - left, bottom - top]
}

/** The area as the finger last went down with no layer open: by the time a step is made, the DOM can
 *  already hold the next page. */
let area: Area | null = null
let layers = false
/** the picture under the layers went to the step their choice made: the next step has its own */
let handedOver = false
let layersGone = -Infinity
/** a menu closes and its choice opens a page: the picture is the page without the menu */
const HANDOVER_MS = 600
const underLayer = () => !handedOver && (layers || performance.now() - layersGone < HANDOVER_MS)

if (bridge()) window.addEventListener('pointerdown', () => {
  if (layers) return
  // a new tap is no choice in the menu that closed before it
  layersGone = -Infinity
  area = contentArea()
}, { capture: true, passive: true })

const send = (key: PictureKey, from?: PictureKey) => bridge()?.postMessage({ key, area: area ?? contentArea(), from })

/** What the screen shows of the page a step leaves: that page (`shown`), another one while the page
 *  has a picture from before (`kept`), or nothing, for a page stepped over (`never`). */
export type LeftPage = 'shown' | 'kept' | 'never'

/** Is there a step back at all? Told ahead: a quick finger moves before the page can be asked. */
export function sayStepBack(back: boolean): void {
  bridge()?.postMessage({ back })
}

/** The page on `depth` is about to be left for a deeper one. */
export function pictureOfStep(depth: number, left: LeftPage): void {
  if (!bridge() || left === 'kept') return
  if (left === 'never') { bridge()?.postMessage({ key: `d${depth}`, area: area ?? contentArea(), none: true }); return }
  const menu = underLayer()
  send(`d${depth}`, menu ? 'clean' : undefined)
  handedOver ||= menu
}

/** The first layer opens, or the last one is gone. */
export function pictureUnderLayers(open: boolean): void {
  if (!bridge()) return
  if (open) {
    if (!underLayer()) send('clean')
    handedOver = false
  }
  layers = open
  if (!open) layersGone = performance.now()
}

/** A page opens over layers that stay open under it. */
export function pictureOfCovered(): void {
  if (bridge()) send('cover')
}
