import { appConfig } from '../../config/appConfig'
import { cx } from '../../lib/cx'
import { fillTemplate } from '../../lib/format'
import { Icon } from '../../lib/icons'
import { placePhoto, worthCloseUp, type LoadedInventory } from '../../lib/inventory'
import { Sheet } from '../../lib/overlays'
import { Button } from '../Button'
import { ListCard, ListRow } from '../ListRow'
import { whereText, type PlaceTarget } from './placeText'
import { CloseUp, SideView } from './VehiclePhoto'
import s from './Inventory.module.css'

/** how many neighbours the sheet names before «und N weitere» */
const NEIGHBOURS = 4

/** Where a tool lies: the whole vehicle side with its compartment framed, below it the same photo
 *  enlarged with an arrow at the tool. Opened from a list row it has no tool yet – then the
 *  compartment's contents stand under the photo, and a tap on one looks for it. */
export default function PlaceSheet({ target, onPick, onRecord, onClose }: {
  target: PlaceTarget
  /** a tap on one of the compartment's tools */
  onPick: (t: PlaceTarget) => void
  /** «Als Material erfassen» – only where material is recorded */
  onRecord?: (label: string, vehicle: LoadedInventory) => void
  onClose: () => void
}) {
  const I = appConfig.copy.inventory
  const { vehicle, place, item } = target
  const name = target.name ?? item?.label
  const photo = placePhoto(vehicle, place)
  const near = place.items.filter((i) => i !== item).map((i) => (i.label.length > 38 ? `${i.label.slice(0, 36).trimEnd()} …` : i.label))
  const alt = fillTemplate(I.photoAlt, { vehicle: vehicle.label, side: photo?.side.label ?? '' })
  const close = photo && worthCloseUp(photo.frame, item?.at)
  return (
    <Sheet open fit wide={!!close} onClose={onClose} title={name ?? (place.label || vehicle.label)} sheetClassName={s.sheet}
      footer={onRecord && name
        ? <Button variant="primary" onClick={() => onRecord(name, vehicle)}><Icon id="plus" />{I.record}</Button>
        : undefined}>
      {name && <p className={s.where}><Icon id="truck" />{whereText(target)}</p>}
      {photo ? (
        <div className={s.photos}>
          <SideView side={photo.side} frame={photo.frame} alt={alt} open={close || undefined} />
          {close && <CloseUp side={photo.side} frame={photo.frame} at={item?.at} alt={I.closeUpAlt} />}
        </div>
      ) : (
        <div className={cx(s.none, s.photos)}><Icon id="photo" />{I.noPhoto}</div>
      )}
      {name ? near.length > 0 && (
        <p className={s.also}>
          {I.samePlace} {near.slice(0, NEIGHBOURS).join(' · ')}
          {near.length > NEIGHBOURS && ` ${fillTemplate(I.more, { n: near.length - NEIGHBOURS })}`}
        </p>
      ) : (
        <ListCard>
          {place.items.map((i, k) => (
            <ListRow key={k} title={i.label} end={i.qty} onClick={() => onPick({ vehicle, place, item: i })} />
          ))}
        </ListCard>
      )}
    </Sheet>
  )
}
