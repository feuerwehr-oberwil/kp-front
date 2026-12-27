// What the iPhone app's swipe back asks the page (ios · SwipeBack): what one step back does from here,
// and to make that step. The finger moves the page's content only; the bars stay where they are.
import { appHistoryDepth, isFlatStep, whenSettled } from '../../objectVisits/route'
import { topLayer } from '../overlays/layer'
import { contentArea, sayStepBack, type Area, type PictureKey } from '../swipePicture'

/** `flat`: a sheet or a menu closes, nothing slides. null: no step back from here. */
type Step = { flat: true } | { flat: false; key: PictureKey; area: Area } | null

export function askSwipe(): Step {
  let settled = false
  whenSettled(() => { settled = true })
  const depth = appHistoryDepth()
  if (!settled || depth === 0) return null
  const layer = topLayer()
  if (layer) return layer.page ? { flat: false, key: layer.overLayers ? 'cover' : 'clean', area: contentArea() } : { flat: true }
  return isFlatStep() ? { flat: true } : { flat: false, key: `d${depth - 1}`, area: contentArea() }
}

/** Longest wait for the page before to be painted; the picture of it lies over the page until then. */
const PAINT_MS = 700

export function stepBack(): Promise<void> {
  // the page closed by itself under the finger: one more step would leave the app
  if (appHistoryDepth() === 0) return Promise.resolve()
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
