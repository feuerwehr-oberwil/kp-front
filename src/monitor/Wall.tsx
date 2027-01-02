// The station's screen without an open Einsatz: the wall monitor (MonitorApp) and the waiting
// Stations-Terminal (TerminalScreen) are this one screen, fed by `useWall`.
import { appConfig } from '../config/appConfig'
import { NoticePage } from '../components/NoticePage'
import { Splash } from '../components/Splash'
import { cx } from '../lib/cx'
import { fillTemplate, formatTime } from '../lib/format'
import { Icon, IconSprite } from '../lib/icons'
import { AlarmScreen } from './AlarmScreen'
import { AnswersBar, WaitingScreen } from './WaitingScreen'
import type { useWall } from './useWall'
import s from './Monitor.module.css'

function Refused({ disabled }: { disabled: boolean }) {
  const C = appConfig.copy.standingLink
  return <NoticePage wall title={disabled ? C.disabledTitle : C.notEnrolledTitle} hint={disabled ? C.disabledHint : appConfig.copy.monitor.notEnrolledHint} />
}

export function Wall({ data, refused, now, staleSince, shown, open, quiet, terminal }: ReturnType<typeof useWall> & {
  /** it stands on the Stations-Terminal: the page says so, and the PC keeps its mouse pointer */
  terminal?: boolean
}) {
  const lost = data?.feed && !data.feed.ok ? data.feed : null
  return (
    <div className={cx(s.wall, terminal && s.pointer)}>
      <IconSprite />
      {refused ? <Refused disabled={refused === 403} />
        : !quiet ? <AlarmScreen alarms={shown} positions={data?.positions ?? []} now={now} answers={data?.feed != null} answersOld={lost !== null} mapKey={data?.map_key ?? null} />
          : data ? <WaitingScreen data={data} open={open} now={now} stale={staleSince !== null} terminal={terminal} />
            : staleSince === null ? <Splash /> : null}
      {lost && !quiet && !refused && staleSince === null && <AnswersBar feed={lost} now={now} />}
      {staleSince !== null && !refused && (
        <p className={s.stale} role="alert">
          <Icon id="warn" />{fillTemplate(appConfig.copy.monitor.stale, { time: formatTime(new Date(staleSince)) })}
        </p>
      )}
    </div>
  )
}
