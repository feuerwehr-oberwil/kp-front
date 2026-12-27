// The wall monitor in the Magazin (/monitor). A screen nobody operates: a clock and the next
// Termine while nothing runs, the alarm the moment one comes in. The device is set up once as a
// Stations-Terminal (Verwaltung · Links & Zugänge); after that the address is enough.
//
// ⚠️ It must never look current when it is not. A red bar says since when the server has not
// answered, over whatever stood there last (lib/useMonitor).
// ⚠️ It runs for months: updates, crashes and the sign of life are in lib/unattended.

import { appConfig } from '../config/appConfig'
import { NoticePage } from '../components/NoticePage'
import { formatTime } from '../lib/format'
import { reloadAfterCrash, useLifeSign } from '../lib/unattended'
import { useAlwaysNight } from '../lib/useAutoTheme'
import { useWakeLock } from '../lib/useWakeLock'
import { MonitorBoundary } from './MonitorBoundary'
import { Wall } from './Wall'
import { useWall } from './useWall'
import s from './Monitor.module.css'

function Monitor() {
  const wall = useWall()
  useAlwaysNight()
  useWakeLock(true)
  useLifeSign(wall.quiet, formatTime(new Date(wall.now)))
  return <Wall {...wall} />
}

export default function MonitorApp() {
  return (
    <MonitorBoundary onCrash={reloadAfterCrash} fallback={<div className={s.wall}><NoticePage wall lead={null} title={appConfig.copy.monitor.restarting} /></div>}>
      <Monitor />
    </MonitorBoundary>
  )
}
