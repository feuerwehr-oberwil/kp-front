import { useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { dragSplit, splitPx, stepSplit, type SplitWidth } from '../lib/splitView'
import { IconButton } from './Button'
import s from './SplitEdge.module.css'

/** px a press may wander before it drags */
const SLOP = 6

/**
 * The edge between an open page and the Karte (lib/splitView). An arrow moves it one step; a drag
 * ends at the next step in its direction. While it is dragged only the edge moves: the page and the
 * Karte take their new widths once, at the end – a map that is resized every frame stutters.
 * One tab stop, the separator with the arrow keys; the two buttons are the same steps for a hand.
 */
export function SplitEdge({ at, go }: { at: SplitWidth; go: (to: SplitWidth | 'closed') => void }) {
  const C = appConfig.copy.split
  const drag = useRef<{ x: number; id: number; on: boolean } | null>(null)
  const screen = window.innerWidth
  const px = splitPx(at, screen)

  const reach = (dir: -1 | 1) => {
    const next = stepSplit(at, dir)
    return (next === 'closed' ? 0 : splitPx(next, screen)) - px
  }
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button === 0 && !drag.current) drag.current = { x: e.clientX, id: e.pointerId, on: false }
  }
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (d?.id !== e.pointerId) return
    const dx = e.clientX - d.x
    if (!d.on) {
      if (Math.abs(dx) < SLOP) return
      // captured only now: a captured press never clicks the arrow it began on
      d.on = true
      e.currentTarget.setPointerCapture(e.pointerId)
      e.currentTarget.dataset.dragging = ''
    }
    e.currentTarget.style.translate = `${Math.max(reach(-1), Math.min(dx, reach(1)))}px 0`
  }
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (d?.id !== e.pointerId) return
    drag.current = null
    if (!d.on) return
    delete e.currentTarget.dataset.dragging
    e.currentTarget.style.translate = ''
    const to = dragSplit(at, e.clientX - d.x)
    if (e.type === 'pointerup' && to !== at) go(to)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    // the arrow keys are the edge's here, not the map's behind it
    e.stopPropagation()
    const to = stepSplit(at, e.key === 'ArrowLeft' ? -1 : 1)
    if (to !== at) go(to)
  }
  const back = at === 'narrow' ? C.close : C.narrower

  return (
    <div className={s.edge} data-split-edge data-at={at} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={end} onPointerCancel={end}>
      <div className={s.pill}>
        <IconButton tabIndex={-1} className={s.step} label={back} onClick={() => go(stepSplit(at, -1))}>
          <Icon id="chevron-left" />
        </IconButton>
        <div className={s.grip} role="separator" tabIndex={0} aria-orientation="vertical" aria-label={C.edge}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((px / screen) * 100)} aria-valuetext={C[at]} onKeyDown={onKey} />
        {at !== 'full' && (
          <IconButton tabIndex={-1} className={s.step} label={C.wider} onClick={() => go(stepSplit(at, 1))}>
            <Icon id="chevron" />
          </IconButton>
        )}
      </div>
    </div>
  )
}
