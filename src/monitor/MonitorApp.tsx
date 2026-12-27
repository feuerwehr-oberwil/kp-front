// The wall monitor in the Magazin (/monitor). A screen nobody operates: a clock and the next
// Termine while nothing runs, the alarm the moment one comes in. The device is set up once as a
// Stations-Terminal (Verwaltung · Links & Zugänge); after that the address is enough.
//
// ⚠️ It must never look current when it is not. A red bar says since when the server has not
// answered, over whatever stood there last (lib/useMonitor).
// ⚠️ It runs for months: updates, crashes and the sign of life are in lib/unattended.

import { appConfig } from '../config/appConfig'
import { Icon, IconSprite } from '../lib/icons'
import { Splash } from '../components/Splash'
import { fillTemplate, formatTime } from '../lib/format'
import { splitAlarms } from '../lib/monitor'
import { useMonitor } from '../lib/useMonitor'
import { useWakeLock } from '../lib/useWakeLock'
import { reloadAfterCrash, useLifeSign, useUnattendedUpdates } from '../lib/unattended'
import { AlarmScreen } from './AlarmScreen'
import { MonitorBoundary } from './MonitorBoundary'
import { WaitingScreen } from './WaitingScreen'
import s from './Monitor.module.css'

function Refused({ disabled }: { disabled: boolean }) {
  const C = appConfig.copy.standingLink
  return (
    <main className={s.refused} role="alert">
      <Icon id="warn" />
      <h1>{disabled ? C.disabledTitle : C.notEnrolledTitle}</h1>
      <p>{disabled ? C.disabledHint : appConfig.copy.monitor.notEnrolledHint}</p>
    </main>
  )
}

function Monitor() {
  const { data, refused, now, staleSince } = useMonitor()
  useWakeLock(true)
  const { shown, open } = splitAlarms(data?.alarms ?? [], now)
  const quiet = shown.length === 0
  useUnattendedUpdates(quiet)
  useLifeSign(quiet, formatTime(new Date(now)))
  return (
    <div className={s.wall}>
      <IconSprite />
      {refused ? <Refused disabled={refused === 403} />
        : !quiet ? <AlarmScreen alarms={shown} now={now} answers={data?.feed != null} mapKey={data?.map_key ?? null} />
          : data ? <WaitingScreen data={data} open={open} now={now} stale={staleSince !== null} />
            : staleSince === null ? <Splash /> : null}
      {staleSince !== null && !refused && (
        <p className={s.stale} role="alert">
          <Icon id="warn" />{fillTemplate(appConfig.copy.monitor.stale, { time: formatTime(new Date(staleSince)) })}
        </p>
      )}
    </div>
  )
}

export default function MonitorApp() {
  return (
    <MonitorBoundary onCrash={reloadAfterCrash} fallback={<div className={s.wall}><main className={s.refused} role="alert"><h1>{appConfig.copy.monitor.restarting}</h1></main></div>}>
      <Monitor />
    </MonitorBoundary>
  )
}
