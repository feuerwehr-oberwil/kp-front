import { closeUp, type Frame, type InventorySide, type Spot } from '../../lib/inventory'
import s from './Inventory.module.css'

// The two pictures of «Geräte» (owner picks 22.12.2026), both cut from ONE photo of the whole
// vehicle side: `SideView` says WHERE on the vehicle – the compartment framed, no arrow – and
// `CloseUp` below it says WHAT to look for – the same photo enlarged, an arrow at the tool.
// Everything is laid out in shares of the photo, so nothing is measured and a photo that is still
// loading (or missing offline) leaves its frame standing on the dark ground.

type Photo = InventorySide & { url: string }

/** The whole vehicle side with one compartment framed and the rest dimmed. `open`: lines run from
 *  the frame to where the enlarged picture stands – below it, or beside it on a wide screen. */
export function SideView({ side, frame, alt, open }: { side: Photo; frame: Frame; alt: string; open?: boolean }) {
  const { w, h } = side
  const [x, y, fw, fh] = [frame[0] * w, frame[1] * h, frame[2] * w, frame[3] * h]
  const line = w / 170
  return (
    <div className={s.photo} style={{ aspectRatio: `${w} / ${h}` }}>
      <img src={side.url} alt={alt} />
      <svg viewBox={`0 0 ${w} ${h}`} aria-hidden>
        <path className={s.dim} fillRule="evenodd" d={`M0 0H${w}V${h}H0ZM${x} ${y}h${fw}v${fh}h${-fw}Z`} />
        {open && (
          <>
            <g className={s.toBelow}>
              <path className={s.beam} d={`M${x} ${y + fh}h${fw}L${w} ${h}H0Z`} />
              <path className={s.line} strokeWidth={line * 0.8} d={`M${x} ${y + fh}L0 ${h}M${x + fw} ${y + fh}L${w} ${h}`} />
            </g>
            <g className={s.toBeside}>
              <path className={s.beam} d={`M${x + fw} ${y}v${fh}L${w} ${h}V0Z`} />
              <path className={s.line} strokeWidth={line * 0.5} d={`M${x + fw} ${y}L${w} 0M${x + fw} ${y + fh}L${w} ${h}`} />
            </g>
          </>
        )}
        <rect className={s.edge} strokeWidth={line * 1.9} x={x} y={y} width={fw} height={fh} />
        <rect className={s.line} strokeWidth={line} x={x} y={y} width={fw} height={fh} />
      </svg>
    </div>
  )
}

/** width ÷ height of the enlarged picture */
const SHAPE = 4 / 3
/** …and the size of its drawing, for the arrow */
const VIEW = { w: 400, h: 300 }

/** The same photo, enlarged: around the tool with an arrow at it, or – without a spot – the whole
 *  compartment framed. */
export function CloseUp({ side, frame, at, alt }: { side: Photo; frame: Frame; at?: Spot | null; alt: string }) {
  const [x, y, w, h] = closeUp(side, frame, at, SHAPE)
  const place = (px: number, py: number): Spot => [((px - x) / w) * VIEW.w, ((py - y) / h) * VIEW.h]
  const [fx, fy] = place(frame[0], frame[1])
  return (
    <div className={s.photo} style={{ aspectRatio: SHAPE }}>
      <img src={side.url} alt={alt} style={{ width: `${100 / w}%`, height: `${100 / h}%`, left: `${(-x / w) * 100}%`, top: `${(-y / h) * 100}%` }} />
      <svg viewBox={`0 0 ${VIEW.w} ${VIEW.h}`} aria-hidden>
        <rect className={s.edge} strokeWidth={5} x={fx} y={fy} width={(frame[2] / w) * VIEW.w} height={(frame[3] / h) * VIEW.h} />
        <rect className={s.line} strokeWidth={2.5} x={fx} y={fy} width={(frame[2] / w) * VIEW.w} height={(frame[3] / h) * VIEW.h} />
        {at && <Arrow tip={place(...at)} />}
      </svg>
    </div>
  )
}

/** An arrow whose tip touches the tool: from above, or from below where the picture ends. */
function Arrow({ tip: [x, y] }: { tip: Spot }) {
  const up = y < 84
  return <path className={s.arrow} d="M0 0 19 -30H7V-76H-7V-30H-19Z" transform={`translate(${x} ${y})${up ? ' scale(1 -1)' : ''}`} />
}

/** The row's picture: the vehicle small and dark, the compartment lit. */
export function MiniSide({ side, frame }: { side: Photo; frame: Frame }) {
  return (
    <span className={s.mini}>
      <img src={side.url} alt="" />
      <i style={{ left: `${frame[0] * 100}%`, top: `${frame[1] * 100}%`, width: `${frame[2] * 100}%`, height: `max(${frame[3] * 100}%, 6px)` }} />
    </span>
  )
}
