import { prefersReducedMotion } from './reducedMotion'

/** How long a row takes to unfold or fold (ms) – short, it sits in the middle of a working loop. */
const GLIDE_MS = 200
const PAD = '--glide-pad'
/** the ports a glide is moving right now: their heights are on the way, nothing to trim by */
const gliding = new WeakSet<HTMLElement>()

/** How far the list must scroll so that a box is in view: nothing while it fits, else just as far
 *  as it lacks – and never so far that its head leaves the top. All in px from the port's top. */
export function revealShift(top: number, height: number, from: number, to: number): number {
  if (top < from) return top - from
  return Math.min(Math.max(0, top + height - to), top - from)
}

const padOf = (list: HTMLElement) => parseFloat(list.style.getPropertyValue(PAD)) || 0
const setPad = (list: HTMLElement, px: number) => {
  if (px > 0) list.style.setProperty(PAD, `${px}px`)
  else list.style.removeProperty(PAD)
}
/** the height of the port's content without the room added below it */
const contentHeight = (port: HTMLElement, list: HTMLElement) =>
  list.getBoundingClientRect().bottom - port.getBoundingClientRect().top + port.scrollTop - padOf(list)
  + (parseFloat(getComputedStyle(port).paddingBottom) || 0)

/** The room a glide left under the list goes as soon as it is scrolled out of view: call on scroll. */
export function trimRoom(port: HTMLElement, list: HTMLElement) {
  const pad = padOf(list)
  if (pad && !gliding.has(port)) setPad(list, Math.min(pad, Math.max(0, port.scrollTop + port.clientHeight - contentHeight(port, list))))
}

/**
 * Unfold or fold one row of a scrolling list in place, as ONE movement: its head stays where the
 * finger is, the rows below follow its height, and the list scrolls only when the row would not fit
 * (`revealShift`) or is pointed at from elsewhere (`park` = its head goes to the top).
 *
 * Call it in a layout effect, once the new shape is in the DOM. `before` is what was there at the
 * tap: the row's height (absent = the height does not change) and the scroll position, which the
 * browser clamps as soon as a folded row makes the list shorter. `list` wears the class that turns
 * `--glide-pad` into padding: room below it, so that the last row can stay in its place too.
 * `inset` / `foot` = px of the port that something covers at its top / bottom. Returns the function
 * that ends the movement at once, in its final state.
 */
export function glideRow({ port, list, row, before, park = false, inset = 0, foot = 0 }: {
  port: HTMLElement; list: HTMLElement; row: HTMLElement
  before: { height?: number; scrollTop: number }; park?: boolean; inset?: number; foot?: number
}): () => void {
  setPad(list, padOf(list) + (before.height ?? 0))
  port.scrollTop = before.scrollTop
  const height = row.offsetHeight, start = port.scrollTop
  const top = row.getBoundingClientRect().top - port.getBoundingClientRect().top
  const folds = before.height != null && before.height > height
  const shift = park ? top - inset : folds ? Math.min(0, top - inset) : revealShift(top, height, inset, port.clientHeight - foot)
  const end = Math.max(0, start + shift)
  setPad(list, Math.max(0, end + port.clientHeight - contentHeight(port, list)))

  let frame = 0, t0: number | undefined
  const finish = () => {
    cancelAnimationFrame(frame)
    if (!gliding.delete(port)) return
    row.style.removeProperty('height'); row.style.removeProperty('overflow'); port.style.removeProperty('overflow-anchor')
    port.scrollTop = end
  }
  const draw = (k: number) => {
    if (before.height != null) row.style.height = `${before.height + (height - before.height) * k}px`
    port.scrollTop = start + (end - start) * k
  }
  gliding.add(port)
  if (prefersReducedMotion() || (end === start && (before.height ?? height) === height)) { finish(); return finish }
  // the browser's own scroll anchoring would hold a row below instead
  port.style.setProperty('overflow-anchor', 'none')
  if (before.height != null) row.style.overflow = 'hidden'
  const step = (now: number) => {
    t0 ??= now
    const x = Math.min(1, (now - t0) / GLIDE_MS)
    if (x >= 1) { finish(); return }
    draw(1 - (1 - x) ** 3)
    frame = requestAnimationFrame(step)
  }
  draw(0)
  frame = requestAnimationFrame(step)
  return finish
}
