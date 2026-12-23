import type { PlacePhoto, Spot } from '../../lib/inventory'
import s from './Inventory.module.css'

// The picture of «Geräte» (owner picks 22.12.2026: one photo of the whole vehicle side, with an
// arrow at the tool). Everything is laid out in shares of the photo, so nothing is measured and a
// photo that is still loading (or missing offline) leaves its frame standing on the dark ground.

/** The whole vehicle side: the compartment framed, the rest dimmed, an arrow at the tool's spot. A
 *  tool without one – or a compartment opened on its own – gets the arrow at the frame's edge: into
 *  its middle it would point at whatever happens to lie there. */
export function SideView({ url, side: { w, h }, frame, at, alt }: PlacePhoto & { at?: Spot | null; alt: string }) {
  const [x, y, fw, fh] = [frame[0] * w, frame[1] * h, frame[2] * w, frame[3] * h]
  const unit = w / 800
  const long = 76 * unit
  // from above, or from below where the photo ends too soon
  const up = (at ? at[1] * h : y) < long
  const tip = at ? [at[0] * w, at[1] * h] : [x + fw / 2, up ? Math.min(y + fh, h - long) : y]
  return (
    <div className={s.photo} style={{ ['--shape' as string]: w / h }}>
      <img src={url} alt={alt} />
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
        <path className={s.dim} fillRule="evenodd" d={`M0 0H${w}V${h}H0ZM${x} ${y}h${fw}v${fh}h${-fw}Z`} />
        <rect className={s.edge} x={x} y={y} width={fw} height={fh} />
        <rect className={s.line} x={x} y={y} width={fw} height={fh} />
        <path className={s.arrow} d="M0 0 19 -30H7V-76H-7V-30H-19Z" transform={`translate(${tip[0]} ${tip[1]}) scale(${unit} ${up ? -unit : unit})`} />
      </svg>
    </div>
  )
}

/** The row's picture: the vehicle small and dark, the compartment lit. */
export function MiniSide({ url, side, frame }: PlacePhoto) {
  return (
    <span className={s.mini}>
      <span style={{ ['--shape' as string]: side.w / side.h }}>
        <img src={url} alt="" />
        <i style={{ left: `${frame[0] * 100}%`, top: `${frame[1] * 100}%`, width: `${frame[2] * 100}%`, height: `max(${frame[3] * 100}%, 6px)` }} />
      </span>
    </span>
  )
}
