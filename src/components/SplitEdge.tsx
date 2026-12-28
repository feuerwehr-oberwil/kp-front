import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { glide } from '../lib/reducedMotion'
import { dragSplit, FULL_GAP, PAGE_MIN, splitPx } from '../lib/splitView'
import { useDragInterrupt } from '../lib/useDragInterrupt'
import type { SplitGoal, useSplit } from '../lib/useSplit'
import s from './SplitEdge.module.css'

/** px a press may wander before it drags: the two presses of a double click move nothing */
const SLOP = 4
const KEY_STEP = 40
const GLIDE_MS = 220

/**
 * The edge between an open page and the Karte (lib/splitView). A drag moves it freely and it stays
 * where it is let go; it holds a little at half, and past either end letting go leaves only the Karte or
 * only the page – a word at the edge says so before. A double click or Enter goes to half, the arrow
 * keys move it, Home and End go to its ends. On the way only `split.move` runs, so nothing in the
 * workspace renders; `split.go` settles it. Mount it with the page as its key: another page ends the way.
 */
export function SplitEdge({ split, page }: { split: ReturnType<typeof useSplit>; page: string }) {
  const { place, screen, max, go, move } = split
  const C = appConfig.copy.split
  const edge = useRef<HTMLDivElement>(null)
  /** the way it is on: by a pointer, by a held arrow key, or gliding by itself */
  const way = useRef<{ by: number | 'key' | 'glide'; start: number; grab: number; from: number; px: number; to: SplitGoal; on: boolean } | null>(null)
  const stop = useRef(() => {})
  const [word, setWord] = useState('')

  const percent = (px: number) => C.width.replace('{n}', String(Math.round((px / screen) * 100)))
  /** what a screen reader hears of the edge while nothing renders */
  const say = (px: number) => {
    edge.current?.setAttribute('aria-valuenow', String(px))
    edge.current?.setAttribute('aria-valuetext', percent(px))
  }
  const show = (px: number) => {
    const w = way.current
    if (!w) return
    w.px = px
    // left of where it began the map needs its largest size: taken once
    if (px < w.from) w.from = PAGE_MIN
    move(px, w.from)
    say(px)
    edge.current?.setAttribute('data-moving', '')
  }
  /** The way is over: rest at `to`, or null for where it began. */
  const end = (to: SplitGoal | null) => {
    way.current = null
    stop.current()
    edge.current?.removeAttribute('data-moving')
    setWord('')
    if (to === null) { move(null); say(place); return }
    // a width the screen no longer has room for rests elsewhere than it was left
    const px = go(to)
    if (px !== null) say(px)
  }
  const send = (from: number, px: number, to: SplitGoal) => {
    way.current = { by: 'glide', start: from, grab: 0, from: Math.min(from, px), px: from, to, on: true }
    setWord('')
    stop.current = glide(GLIDE_MS, (t) => move(Math.round(from + (px - from) * t), Math.min(from, px), to !== 'half'), () => end(to))
  }

  // whatever takes the pointer or the keys away leaves the edge where it is seen, and never closes a page
  const lost = () => {
    const w = way.current
    if (w && w.by !== 'glide') end(w.on ? (w.to === 'half' ? 'half' : w.px) : null)
  }
  useDragInterrupt({
    cancel: () => {
      if (!way.current?.on || way.current.by === 'glide') return false
      end(null)
      return true
    },
    lost,
    gone: () => { if (way.current) { way.current = null; stop.current(); move(null) } },
  }, `${screen} ${max}`)

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || way.current) return
    way.current = { by: e.pointerId, start: place, grab: e.clientX - place, from: place, px: place, to: 'beside', on: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const w = way.current
    if (w?.by !== e.pointerId) return
    const x = e.clientX - w.grab
    if (!w.on && Math.abs(x - w.start) < SLOP) return
    w.on = true
    const at = dragSplit(x, screen, max)
    w.to = at.to
    show(at.px)
    setWord(at.to === 'closed' ? C.close : at.to === 'full' ? C.full.replace('{page}', page) : at.to === 'half' ? C.half : '')
  }
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    const w = way.current
    if (w?.by !== e.pointerId) return
    if (!w.on) end(null)
    else if (w.to === 'closed') send(w.px, 0, 'closed')
    else if (w.to === 'full') send(w.px, screen - FULL_GAP, 'full')
    else end(w.to)
  }
  /** another finger that comes and goes on the edge ends nothing */
  const onLost = (e: PointerEvent) => { if (way.current?.by === e.pointerId) lost() }
  const toHalf = () => { if (!way.current) send(place, splitPx('half', screen, max), 'half') }

  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -KEY_STEP, ArrowRight: KEY_STEP, Home: -screen, End: screen }[e.key]
    if (step === undefined && e.key !== 'Enter') return
    // these keys are the edge's here, not the map's behind it
    e.preventDefault()
    e.stopPropagation()
    if (step === undefined) { toHalf(); return }
    if (way.current && way.current.by !== 'key') return
    way.current ??= { by: 'key', start: place, grab: 0, from: place, px: place, to: 'beside', on: true }
    const px = splitPx(way.current.px + step, screen, max)
    way.current.to = px
    show(px)
  }
  const onKeyUp = () => { if (way.current?.by === 'key') lost() }

  if (split.layout === 'full') return (
    <button type="button" className={s.tab} aria-label={C.back} onClick={(e) => {
      go('beside')
      // reached by the keyboard, it hands the focus to the edge that takes its place
      if (e.detail === 0) edge.current?.focus({ preventScroll: true })
      send(screen - FULL_GAP, place, 'beside')
    }}>
      <Icon id="chevron-left" />
      <span>{C.map}</span>
    </button>
  )
  return (
    <div ref={edge} className={s.edge} data-split-edge role="separator" tabIndex={0} aria-orientation="vertical" aria-label={C.edge}
      aria-valuemin={PAGE_MIN} aria-valuemax={max} aria-valuenow={place} aria-valuetext={percent(place)}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onLost} onLostPointerCapture={onLost}
      onDoubleClick={toHalf} onKeyDown={onKey} onKeyUp={onKeyUp} onBlur={onKeyUp}>
      {word && <span className={s.word} aria-hidden="true">{word}</span>}
    </div>
  )
}
