import { useMemo, useRef, useState } from 'react'
import { appConfig } from '../../config/appConfig'
import { cx } from '../../lib/cx'
import { getDeploymentConfig } from '../../lib/deploymentConfig'
import { fillTemplate } from '../../lib/format'
import { findTools, placePhoto, useInventory, type InventoryPlace } from '../../lib/inventory'
import { Sheet } from '../../lib/overlays'
import { useBackLayer } from '../../lib/overlays/layer'
import { useIsPhone } from '../../lib/useIsPhone'
import { Chip } from '../Chip'
import { BackRow, ListCard, ListRow } from '../ListRow'
import { SearchField } from '../SearchField'
import { Segmented } from '../Segmented'
import { whereText } from './placeText'
import { MAX_TOOL_HITS, PlaceThumb } from './ToolHits'
import { NoPhoto, SideView } from './VehiclePhoto'
import s from './Inventory.module.css'

/** «Geräte» from the menu, with or without an Einsatz. The vehicle's photo stands still and is the
 *  way in: a tap on a compartment, on the photo or in the list, changes only the list beside it. A
 *  search shows its best hit on the photo at once. One sheet, one ✕ – nothing opens over it. */
export default function InventorySheet({ onClose }: { onClose: () => void }) {
  const I = appConfig.copy.inventory
  const isPhone = useIsPhone()
  const loaded = useInventory()
  const [q, setQ] = useState('')
  /** the hit on the photo, counted in `hits` */
  const [hitAt, setHitAt] = useState(0)
  const [vehicleId, setVehicleId] = useState('')
  const [sideId, setSideId] = useState<string | null>()
  // by name and position, not by object: the lists can be read in anew while the sheet is open
  const [opened, setOpened] = useState<{ place: string; item?: number } | null>(null)
  // the station's vehicles in its own order, then what else has a list (a trailer)
  const list = useMemo(() => {
    const fleet = (getDeploymentConfig().fleet?.vehicles ?? []).map((v) => v.id)
    const at = (id: string) => { const k = fleet.indexOf(id); return k < 0 ? fleet.length : k }
    return [...loaded].sort((a, b) => at(a.id) - at(b.id) || a.label.localeCompare(b.label))
  }, [loaded])
  const hits = useMemo(() => findTools(list, q), [list, q])
  const typed = q.trim().length > 1
  const hit = typed ? hits[hitAt] ?? hits[0] : undefined

  const vehicle = hit?.vehicle ?? list.find((v) => v.id === vehicleId) ?? list[0]
  const openPlace = typed ? undefined : vehicle?.places.find((p) => p.label === opened?.place)
  const place = hit?.place ?? openPlace
  const item = hit?.item ?? (opened?.item != null ? openPlace?.items[opened.item] : undefined)
  const side = vehicle?.sides.find((x) => x.id === (place?.side ?? sideId)) ?? vehicle?.sides[0]

  const close = () => setOpened(null)
  useBackLayer(!!openPlace, close)
  const openIt = (p: InventoryPlace) => {
    if (vehicle) setVehicleId(vehicle.id)
    if (p.side) setSideId(p.side)
    setQ('')
    setOpened({ place: p.label })
  }

  // every list keeps its own place while the sheet is open: back from a compartment stands where it was left
  const tops = useRef<Record<string, number>>({})
  const listKey = typed ? `?${q}` : [vehicle?.id, openPlace ? `=${openPlace.label}` : isPhone && side?.id].join('/')

  const placeRow = (p: InventoryPlace) => <ListRow key={p.label} title={p.label || I.noPlace} end={p.items.length} onClick={() => openIt(p)} />
  const places = vehicle?.places ?? []
  const framed = vehicle ? places.filter((p) => placePhoto(vehicle, p)) : []
  const unframed = places.filter((p) => !framed.includes(p))
  const noPhoto = place ? !framed.includes(place) : !side
  const sides = vehicle && !(isPhone && noPhoto) ? (isPhone ? vehicle.sides.filter((x) => x === side) : vehicle.sides) : []

  return (
    <Sheet open wide onClose={onClose} title={I.title} sheetClassName={s.finder}>
      <SearchField className={s.search} value={q} onChange={(v) => { setQ(v); setHitAt(0) }} placeholder={I.search} aria-label={I.search} inputMode="search" />
      {!typed && list.length > 1 && (
        <div className={s.vehicles}>
          {list.map((v) => <Chip key={v.id} selected={v === vehicle} onClick={() => { setVehicleId(v.id); setSideId(undefined); close() }}>{v.label}</Chip>)}
        </div>
      )}
      {vehicle && (
        <div className={s.split}>
          <div className={s.photos}>
            {sides.map((x) => (
              <div key={x.id} className={cx(s.ground, place && place.side !== x.id && s.off)}>
                <SideView vehicle={vehicle} side={x} place={place} item={item} onPlace={openIt} />
                {sides.length > 1 && <span className={s.caption}>{x.label}</span>}
              </div>
            ))}
            {noPhoto && <NoPhoto>{place ? I.noPhoto : I.noVehiclePhoto}</NoPhoto>}
          </div>
          <div className={s.contents}>
            {openPlace && (
              <div className={s.head}>
                <BackRow label={vehicle.label} onClick={close} className={s.back} />
                <h3>{openPlace.label || I.noPlace}</h3>
              </div>
            )}
            {!typed && !openPlace && isPhone && vehicle.sides.length > 1 && (
              <div className={s.head}>
                <Segmented tabs options={vehicle.sides.map((x) => ({ value: x.id, label: x.label }))} value={side?.id} onChange={setSideId} />
              </div>
            )}
            <div key={listKey} className={s.scroll} ref={(el) => { if (el) el.scrollTop = tops.current[listKey] ?? 0 }}
              onScroll={(e) => { tops.current[listKey] = e.currentTarget.scrollTop }}>
              {typed ? (
                hits.length === 0 ? <div className="no-hits">{fillTemplate(appConfig.copy.noHits, { q: q.trim() })}</div> : (
                  <ListCard className={s.flat}>
                    {hits.slice(0, MAX_TOOL_HITS).map((h, k) => (
                      <ListRow key={k} lead={<PlaceThumb vehicle={h.vehicle} place={h.place} />} title={h.name} sub={whereText(h)} chevron={false} on={h === hit}
                        onClick={() => { setHitAt(k); (document.activeElement as HTMLElement | null)?.blur() }} />
                    ))}
                    {hits.length > MAX_TOOL_HITS && <ListRow title={fillTemplate(I.moreHits, { n: hits.length - MAX_TOOL_HITS })} />}
                  </ListCard>
                )
              ) : openPlace ? (
                <ListCard className={s.flat}>
                  {openPlace.items.map((i, k) => (
                    <ListRow key={k} title={i.label} end={i.qty} chevron={false} on={i === item} onClick={() => setOpened({ place: openPlace.label, item: k })} />
                  ))}
                </ListCard>
              ) : (
                <>
                  <ListCard className={s.flat}>{framed.filter((p) => !isPhone || p.side === side?.id).map(placeRow)}</ListCard>
                  {framed.length > 0 && unframed.length > 0 && <div className={cx('list-group-label', s.without)}>{I.withoutPhoto}</div>}
                  <ListCard className={s.flat}>{unframed.map(placeRow)}</ListCard>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </Sheet>
  )
}
