// The wall monitor while nothing runs: the clock, the Mitteilungen page by page, the next Termine, and a
// bar when alarms may not get through.
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { cx } from '../lib/cx'
import { deploymentName } from '../lib/deploymentConfig'
import { fillTemplate, fmtWhen, formatDate, formatTime } from '../lib/format'
import { SHORT_PAGE_CHARS, newsPages, type MonitorAlarm, type MonitorData, type MonitorEvent } from '../lib/monitor'
import { WeatherStrip } from './WeatherStrip'
import s from './Monitor.module.css'

const DAY: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long' }
const EVENT_DAY: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'long' }
const PAGE_MS = 20_000

function eventWhen(e: MonitorEvent, now: number): string {
  const C = appConfig.copy.monitor
  const start = new Date(e.start)
  const today = new Date(now)
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  const day = start.toDateString() === today.toDateString() ? C.today
    : start.toDateString() === tomorrow.toDateString() ? C.tomorrow : formatDate(start, EVENT_DAY)
  return [e.all_day ? day : `${day}, ${formatTime(start)}`, e.place].filter(Boolean).join(' · ')
}

function News({ news, now, chars }: { news: MonitorData['news']; now: number; chars?: number }) {
  const C = appConfig.copy.monitor
  const pages = newsPages(news, chars)
  // by the clock: no timer that a re-render or a reload could lose
  const shown = Math.floor(now / PAGE_MS) % pages.length
  const { item, text } = pages[shown]
  return (
    <section className={s.news}>
      <h2>{news.length > 1 ? fillTemplate(C.newsOf, { n: item + 1, total: news.length }) : C.news}</h2>
      <b>{news[item].title}</b>
      {text && <p>{text}</p>}
      <span>{fmtWhen(news[item].at, { todayShort: true, now: new Date(now) })}</span>
      {pages.length > 1 && <div className={s.dots} aria-hidden="true">{pages.map((_, i) => <i key={i} className={cx(i === shown && s.on)} />)}</div>}
    </section>
  )
}

/** How many people could come now, by the status they set for themselves. */
function Ready({ ready }: { ready: NonNullable<MonitorData['ready']> }) {
  return (
    <section className={s.ready}>
      <p><b>{ready.ready}</b> {fillTemplate(appConfig.copy.monitor.ready, { total: ready.total })}</p>
      {/* read down the first column, then the second */}
      <ul style={{ gridTemplateRows: `repeat(${Math.ceil(ready.groups.length / 2)}, auto)` }}>
        {ready.groups.map((g) => (
          <li key={g.label}>
            <span>{g.label}</span>
            <i aria-hidden="true"><i className={cx(g.color && s[g.color])} style={{ width: `${g.total ? (100 * g.ready) / g.total : 0}%` }} /></i>
            <b>{g.ready}<small>/{g.total}</small></b>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The station's own page (monitor.embed). Loaded again every hour: it runs for months, and a page that
 *  failed once would stay an error. */
function Embed({ url, now }: { url: string; now: number }) {
  return (
    <div className={s.embed} aria-hidden="true">
      <iframe key={Math.floor(now / 3_600_000)} src={url} title={url} tabIndex={-1} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" />
    </div>
  )
}

function PathBar({ path }: { path: NonNullable<MonitorData['alarm_path']> }) {
  const C = appConfig.copy.monitor
  const down = path.state === 'down'
  const title = down ? C.pathDown : path.state === 'degraded' ? C.pathDegraded : C.pathUnknown
  const more = [path.reason, down && C.pathDownHint].filter(Boolean).join(' · ')
  return (
    <div className={cx(s.bar, !down && s.partly)} role="alert">
      <Icon id="warn" />
      <p><b>{title}</b>{more && <span>{more}</span>}</p>
    </div>
  )
}

export function WaitingScreen({ data, open, now, stale, terminal }: {
  data: MonitorData; open: MonitorAlarm[]; now: number
  /** the page has its own bar up: it is not current */
  stale: boolean
  terminal?: boolean
}) {
  const C = appConfig.copy.monitor
  const clock = new Date(now)
  const { events, news, feed } = data
  const path = data.alarm_path && data.alarm_path.state !== 'ok' ? data.alarm_path : null
  const lost = feed && !feed.ok ? feed : null
  // no green tick beside a warning that alarms may not arrive, or that this is not current
  const fine = !stale && !lost && path?.state !== 'down' && path?.state !== 'unknown'
  // a warning takes the place of the page or the weather, and so does «not current»
  const embed = !path && !stale ? data.embed : null
  const weather = !path && !stale && !embed ? data.weather : null
  // old numbers are worse than none
  const ready = !stale && !lost ? data.ready : null
  const low = embed || weather || ready
  return (
    <>
      <main className={cx(s.waiting, events.length + news.length === 0 && s.alone, low && s.low)}>
        <div>
          <p className={s.brigade}>{terminal ? `${deploymentName()} · ${appConfig.copy.standingLink.terminalKicker}` : deploymentName()}</p>
          <p className={s.clock}>{formatTime(clock)}</p>
          <p className={s.date}>{formatDate(clock, DAY)}</p>
          {(fine || lost || open.length > 0) && (
            <p className={cx(s.state, !fine && s.bad)} role="status">
              <Icon id={fine ? 'check' : 'warn'} />
              {lost ? lost.last_success
                ? fillTemplate(C.feedLost, { source: lost.source, time: fmtWhen(lost.last_success, { todayShort: true, now: clock }) })
                : fillTemplate(C.feedNever, { source: lost.source })
                : open.length > 0 ? fillTemplate(C.stillOpen, { names: open.map((a) => a.title).join(', ') }) : C.idle}
            </p>
          )}
          {/* a promise, so only while nothing says that alarms may not arrive */}
          {terminal && fine && <p className={s.hint}>{appConfig.copy.standingLink.idleHintTerminal}</p>}
          {ready && <Ready ready={ready} />}
        </div>
        {events.length + news.length > 0 && (
          <div className={s.lists}>
            {news.length > 0 && <News news={news} now={now} chars={low ? SHORT_PAGE_CHARS : undefined} />}
            {events.length > 0 && (
              <section>
                <h2>{C.events}</h2>
                {events.slice(0, news.length === 0 ? undefined : path || low || stale ? 1 : 2).map((e) => (
                  <div key={`${e.start} ${e.title}`} className={s.item}><b>{e.title}</b><span>{eventWhen(e, now)}</span></div>
                ))}
              </section>
            )}
          </div>
        )}
      </main>
      {weather && <WeatherStrip weather={weather} />}
      {embed && <Embed url={embed} now={now} />}
      {path && !stale && <PathBar path={path} />}
    </>
  )
}
