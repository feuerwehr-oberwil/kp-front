import { lazy, Suspense, useMemo, useState } from 'react'
import { appConfig } from '../../config/appConfig'
import { getDeploymentConfig } from '../../lib/deploymentConfig'
import { fillTemplate } from '../../lib/format'
import { findTools, useInventory } from '../../lib/inventory'
import { Sheet } from '../../lib/overlays'
import { Chip } from '../Chip'
import { ListCard, ListRow } from '../ListRow'
import { SearchField } from '../SearchField'
import type { PlaceTarget } from './placeText'
import { PlaceThumb, ToolHits } from './ToolHits'
import s from './Inventory.module.css'

const PlaceSheet = lazy(() => import('./PlaceSheet'))

/** «Geräte» from the menu, with or without an Einsatz (owner pick 2A, 22.12.2026): the search, and
 *  while nothing is typed one vehicle's compartments to look through. */
export default function InventorySheet({ onClose }: { onClose: () => void }) {
  const I = appConfig.copy.inventory
  const loaded = useInventory()
  const [q, setQ] = useState('')
  const [vehicleId, setVehicleId] = useState('')
  const [open, setOpen] = useState<PlaceTarget | null>(null)
  // the station's vehicles in its own order, then what else has a list (a trailer)
  const list = useMemo(() => {
    const fleet = (getDeploymentConfig().fleet?.vehicles ?? []).map((v) => v.id)
    const at = (id: string) => { const k = fleet.indexOf(id); return k < 0 ? fleet.length : k }
    return [...loaded].sort((a, b) => at(a.id) - at(b.id) || a.label.localeCompare(b.label))
  }, [loaded])
  const hits = useMemo(() => findTools(list, q), [list, q])
  const vehicle = list.find((v) => v.id === vehicleId) ?? list[0]
  const typed = q.trim().length > 1
  return (
    <Sheet open onClose={onClose} title={I.title}>
      <SearchField value={q} onChange={setQ} placeholder={I.search} aria-label={I.search} inputMode="search" />
      {typed && hits.length > 0 && <ToolHits hits={hits} label={I.onVehicles} />}
      {typed && hits.length === 0 && <div className="no-hits">{fillTemplate(appConfig.copy.noHits, { q: q.trim() })}</div>}
      {!typed && vehicle && (
        <>
          <div className={s.vehicles}>
            {list.map((v) => <Chip key={v.id} selected={v === vehicle} onClick={() => setVehicleId(v.id)}>{v.label}</Chip>)}
          </div>
          <ListCard className={s.places}>
            {vehicle.places.map((p) => (
              <ListRow key={p.label} lead={<PlaceThumb vehicle={vehicle} place={p} />} title={p.label || I.noPlace}
                end={p.items.length} onClick={() => setOpen({ vehicle, place: p })} />
            ))}
          </ListCard>
        </>
      )}
      {open && <Suspense fallback={null}><PlaceSheet target={open} onPick={setOpen} onClose={() => setOpen(null)} /></Suspense>}
    </Sheet>
  )
}
