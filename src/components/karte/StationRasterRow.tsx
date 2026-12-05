// The same native station-area count appears in the readiness popover and the device sheet.
import { useSyncExternalStore } from 'react'
import { appConfig } from '../../config/appConfig'
import { fillTemplate, formatTime } from '../../lib/format'
import { fmtDay } from '../../lib/buildingCard'
import { areaSnapshot, subscribeArea } from '../../lib/stationRasterStatus'
import { ListRow } from '../ListRow'
import s from './Karte.module.css'

export function StationRasterRow() {
  const { count, total, bytes, last } = useSyncExternalStore(subscribeArea, areaSnapshot)
  const c = appConfig.copy.karte
  const sub = total ? fillTemplate(c.planCopy.areaCount, {
    n: String(count), m: String(total), mb: (bytes / 1e6).toFixed(1),
    t: last ? fmtDay(new Date(last).toISOString()) + ' ' + formatTime(new Date(last)) : '–',
  }) : c.device.mapUnknown
  const ready = total > 0 && count === total
  return <ListRow title={c.planCopy.area} sub={sub}
    lead={<span aria-hidden className={ready ? s.alarmDot : s.alarmWarn + ' ' + s.alarmDot} />} />
}
