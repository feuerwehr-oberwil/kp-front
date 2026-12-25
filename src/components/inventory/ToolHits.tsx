import { lazy, Suspense, useState } from 'react'
import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import { Icon } from '../../lib/icons'
import { placePhoto, type InventoryPlace, type ToolHit, type VehicleInventory } from '../../lib/inventory'
import { cx } from '../../lib/cx'
import { ListGroup, ListRow } from '../ListRow'
import { MiniSide } from './VehiclePhoto'
import { whereText, type PlaceTarget } from './placeText'
import s from './Inventory.module.css'

const PlaceSheet = lazy(() => import('./PlaceSheet'))

/** rows before «N weitere»: more are never read, a longer word finds the tool */
export const MAX_TOOL_HITS = 20

/** The small photo in front of a row – or the hatched blank while the compartment has none. */
export function PlaceThumb({ vehicle, place }: { vehicle: VehicleInventory; place: InventoryPlace }) {
  const photo = placePhoto(vehicle, place)
  return photo ? <MiniSide {...photo} /> : <span className={cx(s.mini, s.none)}><Icon id="photo" /></span>
}

/** The tools a search found on the vehicles, each opening its photo – one list for the search on
 *  Material and for «Geräte» in the menu. */
export function ToolHits({ hits, label, onRecord }: {
  hits: ToolHit[]
  label: string
  /** «Als Material erfassen» in the sheet; absent where nothing is recorded */
  onRecord?: (label: string, vehicle: VehicleInventory) => void
}) {
  const I = appConfig.copy.inventory
  const [open, setOpen] = useState<PlaceTarget | null>(null)
  return (
    <>
      <ListGroup label={label} count={hits.length} className={s.group}>
        {hits.slice(0, MAX_TOOL_HITS).map((h, k) => (
          <ListRow key={k} lead={<PlaceThumb vehicle={h.vehicle} place={h.place} />} title={h.name} sub={whereText(h)} onClick={() => setOpen(h)} />
        ))}
        {hits.length > MAX_TOOL_HITS && <ListRow title={fillTemplate(I.moreHits, { n: hits.length - MAX_TOOL_HITS })} />}
      </ListGroup>
      {open && (
        <Suspense fallback={null}>
          <PlaceSheet target={open} onPick={setOpen} onClose={() => setOpen(null)}
            onRecord={onRecord && ((l, v) => { setOpen(null); onRecord(l, v) })} />
        </Suspense>
      )}
    </>
  )
}
