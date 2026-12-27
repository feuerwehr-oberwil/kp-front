// The wall monitor in the Magazin (/monitor). A screen nobody operates: a clock and the next
// Termine while nothing runs, the alarm the moment one comes in. The device is set up once as a
// Stations-Terminal (Verwaltung · Links & Zugänge); after that the address is enough.
//
// ⚠️ It must never look current when it is not. A red bar says since when the server has not
// answered, over whatever stood there last (lib/useMonitor).
// ⚠️ It runs for months: updates, crashes and the sign of life are in lib/unattended.

import { Suspense, lazy } from 'react'
import { appConfig } from '../config/appConfig'
import { Icon, IconSprite } from '../lib/icons'
import { Splash } from '../components/Splash'
import { cx } from '../lib/cx'
import { deploymentName } from '../lib/deploymentConfig'
import { fillTemplate, fmtWhen, formatDate, formatTime, streetPart } from '../lib/format'
import { readAlarmText, splitAlarms, type MonitorAlarm, type MonitorData, type MonitorEvent } from '../lib/monitor'
import { useMonitor } from '../lib/useMonitor'
import { useWakeLock } from '../lib/useWakeLock'
import { reloadAfterCrash, useLifeSign, useUnattendedUpdates } from '../lib/unattended'
import { MonitorBoundary } from './MonitorBoundary'
import s from './Monitor.module.css'

// Loaded with the page and not with the alarm: at the alarm the network may be gone, or a new release
// may have replaced the file.
const mapChunk = import('./MonitorMap')
mapChunk.catch(() => { /* MonitorBoundary shows it at the alarm */ })
const MonitorMap = lazy(() => mapChunk)

const DAY: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long' }
const EVENT_DAY: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'long' }

function Answers({ alarm }: { alarm: MonitorAlarm }) {
  const C = appConfig.copy.monitor
  if (alarm.coming === null) return <p className={s.quiet}>{C.noAnswers}</p>
  return (
    <>
      <div className={s.answers}>
        <div className={s.coming}><b>{alarm.coming}</b><span>{C.coming}</span></div>
        <div className={s.notComing}><b>{alarm.not_coming ?? 0}</b><span>{C.notComing}</span></div>
      </div>
      {alarm.categories.length > 0 && (
        <ul className={s.categories}>
          {alarm.categories.map((c) => <li key={c.name} className={cx(c.count === 0 && s.none)}><span>{c.name}</span><b>{c.count}</b></li>)}
        </ul>
      )}
    </>
  )
}

function AlarmScreen({ alarm, others, now, answers, mapKey }: {
  alarm: MonitorAlarm; others: MonitorAlarm[]; now: number; mapKey: string | null
  /** whether this station's alarms can be answered at all */
  answers: boolean
}) {
  const C = appConfig.copy.monitor
  const { lines, order } = readAlarmText(alarm.text)
  const minutes = Math.max(0, Math.floor((now - Date.parse(alarm.alarmed_at)) / 60_000))
  const since = minutes < 1 ? C.justNow : minutes < 60 ? fillTemplate(C.minutesAgo, { n: minutes })
    : fillTemplate(C.since, { time: fmtWhen(alarm.alarmed_at, { todayShort: true, now: new Date(now) }) })
  return (
    <main className={s.alarm}>
      <header className={s.head}>
        <div>
          {alarm.is_exercise && <span className={s.exercise}>{C.exercise}</span>}
          <h1>{alarm.title}</h1>
          {alarm.address && <p className={s.address}>{alarm.address}</p>}
        </div>
        <div className={s.time}>
          <b>{formatTime(new Date(now))}</b>
          <span>{since}</span>
        </div>
      </header>
      <div className={s.place}>
        {lines.length > 0 && <div className={cx(s.card, s.text)}>{lines.map((line, i) => <p key={i}>{line}</p>)}</div>}
        <section className={s.map}>
          {alarm.lat !== null && alarm.lng !== null
            ? (
              <MonitorBoundary key={alarm.id} fallback={<p className={s.quiet}>{C.noMap}</p>}>
                <Suspense fallback={null}><MonitorMap lng={alarm.lng} lat={alarm.lat} route={alarm.route} mapKey={mapKey} /></Suspense>
              </MonitorBoundary>
            )
            : <p className={s.quiet}>{C.noPlace}</p>}
          {alarm.route && (
            <p className={s.way}>{C.routeSource}</p>
          )}
        </section>
      </div>
      <aside className={s.side}>
        {order.length > 0 && (
          <section className={s.card}>
            <h2>{C.order}</h2>
            <ol className={cx(s.order, order.length > 4 && s.dense)}>{order.map((step, i) => <li key={i}><b>{i + 1}</b>{step}</li>)}</ol>
          </section>
        )}
        {answers && <section className={s.card}><Answers alarm={alarm} /></section>}
        {others.length > 0 && (
          <section className={cx(s.card, s.others)}>
            <h2>{C.others}</h2>
            {others.map((o) => (
              <p key={o.id}><b>{o.title}</b> {[streetPart(o.address), fmtWhen(o.alarmed_at, { todayShort: true })].filter(Boolean).join(' · ')}</p>
            ))}
          </section>
        )}
      </aside>
    </main>
  )
}

function eventWhen(e: MonitorEvent, now: number): string {
  const C = appConfig.copy.monitor
  const start = new Date(e.start)
  const today = new Date(now)
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  const day = start.toDateString() === today.toDateString() ? C.today
    : start.toDateString() === tomorrow.toDateString() ? C.tomorrow : formatDate(start, EVENT_DAY)
  return [e.all_day ? day : `${day}, ${formatTime(start)}`, e.place].filter(Boolean).join(' · ')
}

function WaitingScreen({ data, open, now }: { data: MonitorData; open: MonitorAlarm[]; now: number }) {
  const C = appConfig.copy.monitor
  const clock = new Date(now)
  const { events, news } = data
  return (
    <main className={cx(s.waiting, events.length + news.length === 0 && s.alone)}>
      <div>
        <p className={s.brigade}>{deploymentName()}</p>
        <p className={s.clock}>{formatTime(clock)}</p>
        <p className={s.date}>{formatDate(clock, DAY)}</p>
        <p className={cx(s.state, data.feed && !data.feed.ok && s.bad)} role="status">
          <Icon id={data.feed && !data.feed.ok ? 'warn' : 'check'} />
          {!data.feed || data.feed.ok ? (open.length > 0 ? fillTemplate(C.stillOpen, { names: open.map((a) => a.title).join(', ') }) : C.idle)
            : data.feed.last_success ? fillTemplate(C.feedLost, { source: data.feed.source, time: fmtWhen(data.feed.last_success, { todayShort: true, now: clock }) })
              : fillTemplate(C.feedNever, { source: data.feed.source })}
        </p>
      </div>
      {events.length + news.length > 0 && (
        <div className={s.lists}>
          {news.length > 0 && (
            <section>
              <h2>{C.news}</h2>
              {news.map((n) => (
                <div key={`${n.at} ${n.title}`} className={s.item}>
                  <b>{n.title}</b>
                  {n.text && <p className={s.newsText}>{n.text}</p>}
                  <span>{fmtWhen(n.at, { todayShort: true, now: clock })}</span>
                </div>
              ))}
            </section>
          )}
          {events.length > 0 && (
            <section>
              <h2>{C.events}</h2>
              {events.slice(0, news.length > 0 ? 2 : undefined).map((e) => (
                <div key={`${e.start} ${e.title}`} className={s.item}><b>{e.title}</b><span>{eventWhen(e, now)}</span></div>
              ))}
            </section>
          )}
        </div>
      )}
    </main>
  )
}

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
  const { shown: [alarm, ...others], open } = splitAlarms(data?.alarms ?? [], now)
  useUnattendedUpdates(!alarm)
  useLifeSign(!alarm, formatTime(new Date(now)))
  return (
    <div className={s.wall}>
      <IconSprite />
      {refused ? <Refused disabled={refused === 403} />
        : alarm ? <AlarmScreen alarm={alarm} others={others} now={now} answers={data?.feed != null} mapKey={data?.map_key ?? null} />
          : data ? <WaitingScreen data={data} open={open} now={now} />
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
