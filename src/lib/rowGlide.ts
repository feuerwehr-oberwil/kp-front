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

/** Whether a glide moves this port right now: until it ends, no height and no place is final. */
export const isGliding = (port: HTMLElement) => gliding.has(port)

/** Whether a row is in view as far as it can be: all of it, or from its head when it is taller than the port. */
export function rowInView(port: HTMLElement, row: HTMLElement, inset: number, foot = 0): boolean {
  const box = row.getBoundingClientRect()
  return Math.abs(revealShift(box.top - port.getBoundingClientRect().top, box.height, inset, port.clientHeight - foot)) < 1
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

/** Do something that changes the heights of a list while one row stays where it is on the screen. */
export function holdRow(port: HTMLElement, row: HTMLElement, change: () => void) {
  const top = row.getBoundingClientRect().top
  change()
  port.scrollTop += row.getBoundingClientRect().top - top
}

/**
 * Unfold or fold one row of a scrolling list in place, as ONE movement: its head stays where the
 * finger is, the rows below follow its height, and the list scrolls only when the row would not fit
 * (`revealShift`) or is pointed at from elsewhere (`to`: its head at the top, or the row in the middle).
 *
 * Call it in a layout effect, once the new shape is in the DOM. `before` is what was there at the
 * tap: the row's height (absent = the height does not change) and the scroll position, which the
 * browser clamps as soon as a folded row makes the list shorter. `list` wears the class that turns
 * `--glide-pad` into padding: room below it, so that the last row can stay in its place too.
 * `inset` / `foot` = px of the port that something covers at its top / bottom.
 *
 * Returns the function that lets go of the list at once, wherever it is: the row takes its final
 * height, the scroll stays. A finger or a wheel that scrolls the list does the same. `onEnd` runs
 * only when the glide came to its end by itself.
 */
export function glideRow({ port, list, row, before, to, inset = 0, foot = 0, onEnd }: {
  port: HTMLElement; list: HTMLElement; row: HTMLElement
  before: { height?: number; scrollTop: number }; to?: 'top' | 'middle'; inset?: number; foot?: number; onEnd?: () => void
}): () => void {
  setPad(list, padOf(list) + (before.height ?? 0))
  port.scrollTop = before.scrollTop
  const height = row.offsetHeight, start = port.scrollTop
  const top = row.getBoundingClientRect().top - port.getBoundingClientRect().top
  const folds = before.height != null && before.height > height
  const shift = to === 'top' ? top - inset
    : to === 'middle' ? Math.min(top - (inset + port.clientHeight - height) / 2, Math.max(0, contentHeight(port, list) - port.clientHeight - start))
    : folds ? Math.min(0, top - inset) : revealShift(top, height, inset, port.clientHeight - foot)
  const end = Math.max(0, start + shift)
  setPad(list, Math.max(0, end + port.clientHeight - contentHeight(port, list)))
  if (prefersReducedMotion() || (end === start && (before.height ?? height) === height)) { port.scrollTop = end; return () => {} }

  let frame = 0, t0: number | undefined
  const stop = () => {
    cancelAnimationFrame(frame)
    port.removeEventListener('touchmove', stop); port.removeEventListener('wheel', stop)
    if (!gliding.delete(port)) return
    row.style.removeProperty('height'); row.style.removeProperty('overflow'); port.style.removeProperty('overflow-anchor')
  }
  const draw = (k: number) => {
    if (before.height != null) row.style.height = `${before.height + (height - before.height) * k}px`
    port.scrollTop = start + (end - start) * k
  }
  const step = (now: number) => {
    if (!row.isConnected) { stop(); return }
    t0 ??= now
    const x = Math.min(1, (now - t0) / GLIDE_MS)
    if (x >= 1) { stop(); port.scrollTop = end; onEnd?.(); return }
    draw(1 - (1 - x) ** 3)
    frame = requestAnimationFrame(step)
  }
  gliding.add(port)
  port.addEventListener('touchmove', stop, { passive: true }); port.addEventListener('wheel', stop, { passive: true })
  // the browser's own scroll anchoring would hold a row below instead
  port.style.setProperty('overflow-anchor', 'none')
  if (before.height != null) row.style.overflow = 'hidden'
  draw(0)
  frame = requestAnimationFrame(step)
  return stop
}
