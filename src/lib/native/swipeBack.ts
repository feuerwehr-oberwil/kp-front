// What the iPhone app's swipe back asks the page (ios · SwipeBack): what one step back does from here,
// and to make that step. The finger moves the page's content only; the bars stay where they are.
import { appHistoryDepth, isFlatStep, whenSettled } from '../../objectVisits/route'
import { topLayer } from '../overlays/layer'
import { contentArea, sayStepBack, type Area, type PictureKey } from '../swipePicture'

/** `depth`: where the step starts, given back with it · `flat`: a sheet or a menu closes, nothing
 *  slides. null: no step back from here. */
type Step = { depth: number; flat: true } | { depth: number; flat: false; key: PictureKey; area: Area } | null

export function askSwipe(): Step {
  let settled = false
  whenSettled(() => { settled = true })
  const depth = appHistoryDepth()
  if (!settled || depth === 0) return null
  const layer = topLayer()
  if (layer) return layer.page ? { depth, flat: false, key: layer.overLayers ? 'cover' : 'clean', area: contentArea() } : { depth, flat: true }
  return isFlatStep() ? { depth, flat: true } : { depth, flat: false, key: `d${depth - 1}`, area: contentArea() }
}

/** Longest wait for the page before to be painted; the picture of it lies over the page until then. */
const PAINT_MS = 700

export function stepBack(depth: number): Promise<void> {
  // what the swipe began on closed by itself under the finger: a step now would be one too many
  if (askSwipe()?.depth !== depth) return Promise.resolve()
  return new Promise((done) => {
    // a menu's entry under the page is walked over first: paint only counts where the walk ends
    window.addEventListener('popstate', () => whenSettled(() => requestAnimationFrame(() => requestAnimationFrame(() => done()))), { once: true })
    setTimeout(done, PAINT_MS)
    window.history.back()
  })
}

declare global {
  interface Window { kpSwipe?: { ask: typeof askSwipe; back: typeof stepBack } }
}
window.kpSwipe = { ask: askSwipe, back: stepBack }
// a reload starts at the app's floor; a push says so itself (objectVisits/route)
const say = () => sayStepBack(appHistoryDepth() > 0)
say()
window.addEventListener('popstate', say)
