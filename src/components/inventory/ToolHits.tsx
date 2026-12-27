import { Fragment, useState } from 'react'
import { appConfig } from '../../config/appConfig'
import { cx } from '../../lib/cx'
import { fillTemplate } from '../../lib/format'
import { Icon } from '../../lib/icons'
import { placePhoto, type InventoryItem, type InventoryPlace, type ToolHit, type VehicleInventory } from '../../lib/inventory'
import { scrollBehavior } from '../../lib/reducedMotion'
import { Button } from '../Button'
import { ListGroup, ListRow } from '../ListRow'
import { MiniSide, NoPhoto, SideView } from './VehiclePhoto'
import { whereText } from './placeText'
import s from './Inventory.module.css'

/** rows before «N weitere»: more are never read, a longer word finds the tool */
export const MAX_TOOL_HITS = 20
/** how many neighbours an opened hit names before «und N weitere» */
const NEIGHBOURS = 4

/** The small photo in front of a row – or the hatched blank while the compartment has none. */
export function PlaceThumb({ vehicle, place }: { vehicle: VehicleInventory; place: InventoryPlace }) {
  const photo = placePhoto(vehicle, place)
  return photo ? <MiniSide {...photo} /> : <span className={cx(s.mini, s.none)}><Icon id="photo" /></span>
}

/** The tools the search on Material found on the vehicles. A tap unfolds the photo under the row,
 *  one at a time, so the other hits stay in reach. */
export function ToolHits({ hits, label, onRecord }: {
  hits: ToolHit[]
  label: string
  /** «Als Material erfassen»; absent where nothing is recorded */
  onRecord?: (label: string, vehicle: VehicleInventory) => void
}) {
  const I = appConfig.copy.inventory
  const [open, setOpen] = useState<InventoryItem | null>(null)
  return (
    <ListGroup label={label} count={hits.length} className={s.group}>
      {hits.slice(0, MAX_TOOL_HITS).map((h, k) => {
        const on = h.item === open
        return (
          <Fragment key={k}>
            <ListRow lead={<PlaceThumb vehicle={h.vehicle} place={h.place} />} title={h.name} sub={whereText(h)}
              chevron={false} end={<Icon id={on ? 'chevron-up' : 'chevron-down'} />} aria-expanded={on} onClick={() => setOpen(on ? null : h.item)} />
            {on && <OpenHit hit={h} onRecord={onRecord} />}
          </Fragment>
        )
      })}
      {hits.length > MAX_TOOL_HITS && <ListRow title={fillTemplate(I.moreHits, { n: hits.length - MAX_TOOL_HITS })} />}
    </ListGroup>
  )
}

const intoView = (el: HTMLElement | null) => { el?.scrollIntoView?.({ block: 'nearest', behavior: scrollBehavior() }) }

function OpenHit({ hit: { vehicle, place, item, name }, onRecord }: { hit: ToolHit; onRecord?: (label: string, vehicle: VehicleInventory) => void }) {
  const I = appConfig.copy.inventory
  const photo = placePhoto(vehicle, place)
  const near = place.items.filter((i) => i !== item).map((i) => (i.label.length > 38 ? `${i.label.slice(0, 36).trimEnd()} …` : i.label))
  return (
    <div className={s.fold} ref={intoView}>
      {photo ? <div className={s.ground}><SideView vehicle={vehicle} side={photo.side} place={place} item={item} /></div> : <NoPhoto>{I.noPhoto}</NoPhoto>}
      {near.length > 0 && (
        <p>
          {I.samePlace} {near.slice(0, NEIGHBOURS).join(' · ')}
          {near.length > NEIGHBOURS && ` ${fillTemplate(I.more, { n: near.length - NEIGHBOURS })}`}
        </p>
      )}
      {onRecord && <Button variant="primary" onClick={() => onRecord(name, vehicle)}><Icon id="plus" />{I.record}</Button>}
    </div>
  )
}
