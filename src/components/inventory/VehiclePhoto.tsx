import type { ReactNode } from 'react'
import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import { Icon } from '../../lib/icons'
import { photoUrl, placePhoto, type InventoryItem, type InventoryPlace, type InventorySide, type PlacePhoto, type VehicleInventory } from '../../lib/inventory'
import s from './Inventory.module.css'

// The picture of «Geräte»: one photo of the whole vehicle side, with an arrow at the tool.
// Everything is laid out in shares of the photo, so nothing is measured and a photo that is still
// loading (or missing offline) leaves its frame standing on the dark ground.

/** One vehicle side. `place` lights its compartment and dims the rest; `item` adds the arrow at the
 *  tool's spot. A tool without a spot gets the arrow at the frame's edge: into the middle it would
 *  point at whatever happens to lie there. With `onPlace` every compartment is framed and a button. */
export function SideView({ vehicle, side, place, item, onPlace }: {
  vehicle: VehicleInventory
  side: InventorySide
  place?: InventoryPlace
  item?: InventoryItem
  onPlace?: (place: InventoryPlace) => void
}) {
  const { w, h } = side
  const here = vehicle.places.flatMap((p) => { const photo = placePhoto(vehicle, p); return photo?.side === side ? [{ p, frame: photo.frame }] : [] })
  const lit = here.find(({ p }) => p === place)
  const [fx, fy, sw, sh] = lit?.frame ?? [0, 0, 0, 0]
  const [x, y, fw, fh] = [fx * w, fy * h, sw * w, sh * h]
  const unit = w / 800
  const long = 76 * unit
  const at = item?.at
  // from above, or from below where the photo ends too soon
  const up = (at ? at[1] * h : y) < long
  const tip = at ? [at[0] * w, at[1] * h] : [x + fw / 2, up ? Math.min(y + fh, h - long) : y]
  return (
    <div className={s.photo} style={{ ['--shape' as string]: w / h }}>
      <img src={photoUrl(vehicle.id, side.id)} alt={fillTemplate(appConfig.copy.inventory.photoAlt, { vehicle: vehicle.label, side: side.label })} />
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
        {lit && <path className={s.dim} fillRule="evenodd" d={`M0 0H${w}V${h}H0ZM${x} ${y}h${fw}v${fh}h${-fw}Z`} />}
        {onPlace && here.filter((o) => o !== lit).flatMap(({ p, frame }) => ['edge', 'other'].map((c) => (
          <rect key={p.label + c} className={s[c]} x={frame[0] * w} y={frame[1] * h} width={frame[2] * w} height={frame[3] * h} />
        )))}
        {lit && <rect className={s.edge} x={x} y={y} width={fw} height={fh} />}
        {lit && <rect className={s.line} x={x} y={y} width={fw} height={fh} />}
        {lit && item && <path className={s.arrow} d="M0 0 19 -30H7V-76H-7V-30H-19Z" transform={`translate(${tip[0]} ${tip[1]}) scale(${unit} ${up ? -unit : unit})`} />}
      </svg>
      {onPlace && here.map(({ p, frame }) => (
        <button key={p.label} type="button" className={s.hot} aria-label={p.label || appConfig.copy.inventory.noPlace} aria-current={p === place || undefined} onClick={() => onPlace(p)}
          style={{ left: `${(frame[0] + frame[2] / 2) * 100}%`, top: `${(frame[1] + frame[3] / 2) * 100}%`, width: `${frame[2] * 100}%`, height: `${frame[3] * 100}%` }} />
      ))}
    </div>
  )
}

/** Where a photo would stand: hatched, with what is missing in words. */
export function NoPhoto({ children }: { children: ReactNode }) {
  return <div className={s.none}><Icon id="photo" />{children}</div>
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
