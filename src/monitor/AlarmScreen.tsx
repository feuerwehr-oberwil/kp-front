// The wall monitor while an alarm runs. Nobody can switch between two alarms here, so both are on the
// screen with all they need (lib/monitor · sharesTheWall).
import { Suspense, lazy } from 'react'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { fillTemplate, fmtWhen, formatTime, streetPart } from '../lib/format'
import { readAlarmText, sharesTheWall, type MonitorAlarm } from '../lib/monitor'
import { MonitorBoundary } from './MonitorBoundary'
import s from './Monitor.module.css'

// Loaded with the page and not with the alarm: at the alarm the network may be gone, or a new release
// may have replaced the file.
const mapChunk = import('./MonitorMap')
mapChunk.catch(() => { /* MonitorBoundary shows it at the alarm */ })
const MonitorMap = lazy(() => mapChunk)

/** The side holds this many large lines: vehicles, categories, other alarms. With more, the categories
 *  take two columns of smaller rows. */
const LARGE_LINES = 7
/** From here on a title or a text is set smaller: nobody can scroll to the rest of it. */
const LONG_TITLE = 36
const LONG_TEXT = 90
/** The longest category name one of two columns holds; a longer one shows its short form. */
const NAME_CHARS = 16

function sinceAlarm(alarm: MonitorAlarm, now: number): string {
  const C = appConfig.copy.monitor
  const minutes = Math.max(0, Math.floor((now - Date.parse(alarm.alarmed_at)) / 60_000))
  return minutes < 1 ? C.justNow : minutes < 60 ? fillTemplate(C.minutesAgo, { n: minutes })
    : fillTemplate(C.since, { time: fmtWhen(alarm.alarmed_at, { todayShort: true, now: new Date(now) }) })
}

function Heading({ alarm }: { alarm: MonitorAlarm }) {
  return (
    <div className={cx(alarm.title.length > LONG_TITLE && s.longTitle)}>
      {alarm.is_exercise && <span className={s.exercise}>{appConfig.copy.monitor.exercise}</span>}
      <h1>{alarm.title}</h1>
      {alarm.address && <p className={s.address}>{alarm.address}</p>}
    </div>
  )
}

function Place({ alarm, lines, mapKey, half }: { alarm: MonitorAlarm; lines: string[]; mapKey: string | null; half?: boolean }) {
  const C = appConfig.copy.monitor
  return (
    <div className={s.place}>
      {lines.length > 0 && <div className={cx(s.card, s.text, lines.join(' ').length > LONG_TEXT && s.longText)}>{lines.map((line, i) => <p key={i}>{line}</p>)}</div>}
      <section className={s.map}>
        {alarm.lat !== null && alarm.lng !== null
          ? (
            <MonitorBoundary key={alarm.id} fallback={<p className={s.quiet}>{C.noMap}</p>}>
              <Suspense fallback={null}><MonitorMap lng={alarm.lng} lat={alarm.lat} route={alarm.route} mapKey={mapKey} half={half} /></Suspense>
            </MonitorBoundary>
          )
          : <p className={s.quiet}>{C.noPlace}</p>}
        {alarm.route && <p className={s.way}>{C.routeSource}</p>}
      </section>
    </div>
  )
}

function Answers({ alarm, columns, nameChars = Infinity }: {
  alarm: MonitorAlarm; columns: 1 | 2
  /** a longer category name is shown in its short form, where there is one */
  nameChars?: number
}) {
  const C = appConfig.copy.monitor
  if (alarm.coming === null) return <section className={s.card}><p className={s.quiet}>{C.noAnswers}</p></section>
  return (
    <>
      <section className={cx(s.card, s.answers)}>
        <div className={s.coming}><b>{alarm.coming}</b><span>{C.coming}</span></div>
        <div className={s.notComing}><b>{alarm.not_coming ?? 0}</b><span>{C.notComing}</span></div>
      </section>
      {alarm.categories.length > 0 && (
        <ul className={cx(s.card, s.categories, columns === 2 && s.many)}>
          {alarm.categories.map((c) => <li key={c.name} className={cx(c.count === 0 && s.none)}><span>{c.name.length > nameChars ? c.short ?? c.name : c.name}</span><b>{c.count}</b></li>)}
        </ul>
      )}
    </>
  )
}

function Others({ alarms }: { alarms: MonitorAlarm[] }) {
  if (alarms.length === 0) return null
  return (
    <section className={cx(s.card, s.others)}>
      <h2>{appConfig.copy.monitor.others}</h2>
      {alarms.map((o) => (
        <p key={o.id}><b>{o.title}</b> {[streetPart(o.address), fmtWhen(o.alarmed_at, { todayShort: true })].filter(Boolean).join(' · ')}</p>
      ))}
    </section>
  )
}

type Props = {
  /** the alarms on the wall, the leading one first; never empty */
  alarms: MonitorAlarm[]; now: number; mapKey: string | null
  /** whether this station's alarms can be answered at all */
  answers: boolean
}

function OneAlarm({ alarms: [alarm, ...others], now, answers, mapKey }: Props) {
  const { lines, order } = readAlarmText(alarm.text)
  const small = order.length + alarm.categories.length + 2 * others.length > LARGE_LINES
  return (
    <main className={s.alarm}>
      <header className={s.head}>
        <Heading alarm={alarm} />
        <div className={s.time}><b>{formatTime(new Date(now))}</b><span>{sinceAlarm(alarm, now)}</span></div>
      </header>
      <Place alarm={alarm} lines={lines} mapKey={mapKey} />
      <aside className={s.side}>
        {order.length > 0 && (
          <section className={s.card}>
            <h2>{appConfig.copy.monitor.order}</h2>
            <ol className={cx(s.order, order.length > 4 && s.dense)}>{order.map((step, i) => <li key={i}><b>{i + 1}</b>{step}</li>)}</ol>
          </section>
        )}
        {answers && <Answers alarm={alarm} columns={small ? 2 : 1} nameChars={small ? NAME_CHARS : undefined} />}
        <Others alarms={others} />
      </aside>
    </main>
  )
}

function Half({ alarm, now, answers, mapKey }: Omit<Props, 'alarms'> & { alarm: MonitorAlarm }) {
  const { lines, order } = readAlarmText(alarm.text)
  return (
    <section className={s.half}>
      <header>
        <p className={s.since}>{sinceAlarm(alarm, now)}</p>
        <Heading alarm={alarm} />
      </header>
      {order.length > 0 && <ol className={s.chips}>{order.map((step, i) => <li key={i}><b>{i + 1}</b>{step}</li>)}</ol>}
      <Place alarm={alarm} lines={lines} mapKey={mapKey} half />
      {answers && <div className={s.halfAnswers}><Answers alarm={alarm} columns={2} nameChars={0} /></div>}
    </section>
  )
}

export function AlarmScreen({ alarms, ...rest }: Props) {
  if (!sharesTheWall(alarms)) return <OneAlarm alarms={alarms} {...rest} />
  return (
    <main className={s.two}>
      {alarms.slice(0, 2).map((a) => <Half key={a.id} alarm={a} {...rest} />)}
      <Others alarms={alarms.slice(2)} />
    </main>
  )
}
