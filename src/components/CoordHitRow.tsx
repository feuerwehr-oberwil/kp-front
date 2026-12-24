import type { ComponentProps } from 'react'
import { fmtDistance, fmtLV95, fmtWGS, haversineM } from '../lib/geo'
import { Icon } from '../lib/icons'
import type { LngLat } from '../types'
import { ListRow } from './ListRow'

/** THE result row for typed coordinates (lib/coordParse · parseCoordinate), in each search that
 *  takes them: the glyph of «Koordinaten abgreifen», LV95 as the app prints it, WGS84 under it and
 *  the distance from `from` at the end – the guard against a typing error. It shows no address,
 *  because it must work offline. Put it in a `ListCard`; the list's own props (`role`, `chevron`)
 *  pass through. */
export function CoordHitRow({ at, from, onPick, ...row }: {
  at: LngLat
  /** where the distance is measured from: the middle of the map, the pin that moves */
  from?: LngLat | null
  onPick: () => void
} & Omit<ComponentProps<typeof ListRow>, 'lead' | 'title' | 'sub' | 'end' | 'onClick'>) {
  return (
    <ListRow {...row} onClick={onPick} lead={<Icon id="coords" />} title={`LV95 ${fmtLV95(at[0], at[1])}`}
      sub={`WGS84 ${fmtWGS(at[0], at[1])}`} end={from ? fmtDistance(haversineM(from, at)) : undefined} />
  )
}
