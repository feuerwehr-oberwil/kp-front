// The wall monitor while nothing runs: the clock, the Mitteilungen page by page, the next Termine, and a
// bar when alarms may not get through.
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { cx } from '../lib/cx'
import { deploymentName } from '../lib/deploymentConfig'
import { fillTemplate, fmtWhen, formatDate, formatTime } from '../lib/format'
import { SHORT_PAGE_CHARS, STORMY_KMH, newsPages, waitingCard, type WaitingCard, type MonitorAlarm, type MonitorData, type MonitorEvent, type MonitorWeather } from '../lib/monitor'
import { WeatherStrip } from './WeatherStrip'
import s from './Monitor.module.css'

const DAY: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long' }
const EVENT_DAY: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'long' }
const PAGE_MS = 20_000

function dayName(start: Date, now: number): string {
  const C = appConfig.copy.monitor
  const today = new Date(now)
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  return start.toDateString() === today.toDateString() ? C.today
    : start.toDateString() === tomorrow.toDateString() ? C.tomorrow : formatDate(start, EVENT_DAY)
}

function eventWhen(e: MonitorEvent, now: number): string {
  const start = new Date(e.start)
  const day = dayName(start, now)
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

function WarnBar({ title, more, partly }: { title: string; more: string; partly?: boolean }) {
  return (
    <div className={cx(s.bar, partly && s.partly)} role="alert">
      <Icon id="warn" />
      <p><b>{title}</b>{more && <span>{more}</span>}</p>
    </div>
  )
}

function PathBar({ path }: { path: NonNullable<MonitorData['alarm_path']> }) {
  const C = appConfig.copy.monitor
  const down = path.state === 'down'
  const title = down ? C.pathDown : path.state === 'degraded' ? C.pathDegraded : C.pathUnknown
  return <WarnBar title={title} more={[path.reason, down && C.pathDownHint].filter(Boolean).join(' · ')} partly={!down} />
}

/** During an alarm: the alerting system stopped answering, so nobody knows who is coming. */
export function AnswersBar({ feed, now }: { feed: NonNullable<MonitorData['feed']>; now: number }) {
  const C = appConfig.copy.monitor
  const title = feed.last_success
    ? fillTemplate(C.answersOld, { time: fmtWhen(feed.last_success, { todayShort: true, now: new Date(now) }) }) : C.answersNever
  return <WarnBar title={title} more={`${fillTemplate(C.feedNever, { source: feed.source })} · ${C.pathDownHint}`} />
}

function Storm({ card, now }: { card: Extract<WaitingCard, { kind: 'storm' }>; now: number }) {
  const C = appConfig.copy.monitor
  const hour = (at: number) => `${dayName(new Date(at), now)}, ${formatTime(new Date(at))}`
  const sameDay = new Date(card.from).toDateString() === new Date(card.to).toDateString()
  return (
    <section className={s.storm}>
      <h2><Icon id="warn" />{C.storm}</h2>
      <p><b>{Math.round(card.gust)}</b> <span>{C.stormGust}<small>{fillTemplate(C.stormWhen, { from: hour(Math.max(card.from, now)), to: sameDay ? formatTime(new Date(card.to)) : hour(card.to) })}</small></span></p>
    </section>
  )
}

function Gusts({ gusts }: { gusts: MonitorWeather['gusts'] }) {
  const top = Math.max(...gusts.map((g) => g.gust))
  return (
    <section className={s.gusts}>
      <ol>
        {gusts.map((g, i) => {
          const at = new Date(g.at)
          return (
            <li key={g.at}>
              <b>{Math.round(g.gust)}</b>
              <i className={cx(g.gust >= STORMY_KMH && s.amber)} style={{ height: `${(60 * g.gust) / top}%` }} />
              <span>{(i === 0 || at.getHours() < 2) && `${formatDate(at, { weekday: 'short' }).replace('.', '')} `}{String(at.getHours()).padStart(2, '0')}</span>
            </li>
          )
        })}
      </ol>
      <p className={s.source}>{appConfig.copy.monitor.weatherSource}</p>
    </section>
  )
}

function Soon({ event, now }: { event: MonitorEvent; now: number }) {
  const C = appConfig.copy.monitor
  const start = new Date(event.start)
  const minutes = Math.ceil((start.getTime() - now) / 60_000)
  return (
    <section className={cx(s.soon, event.title.length > 24 && s.longSoon)}>
      <h2>{fillTemplate(minutes > 0 ? C.inMinutes : C.begun, { day: dayName(start, now), n: minutes })}</h2>
      <b>{event.title}</b>
      <p>{formatTime(start)}{event.place && <span> · {event.place}</span>}</p>
    </section>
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
  // nothing warns: alarms arrive here and this is current
  const fine = !stale && !lost && path?.state !== 'down' && path?.state !== 'unknown'
  // a warning takes the place of the page or the weather, and so does «not current»
  const card = path || stale || lost ? null : waitingCard(data, now)
  // the terminal keeps the theme of its device, and somebody works at it
  const night = card?.kind === 'night' && !terminal
  const storm = card?.kind === 'storm' ? card : null
  const soon = card?.kind === 'event' ? card.event : null
  const embed = !path && !stale && !storm && !night ? data.embed : null
  const weather = !path && !stale && !embed && !storm && !night ? data.weather : null
  // old numbers are worse than none
  const ready = !stale && !lost ? data.ready : null
  const low = embed || weather || ready || storm
  const later = events.filter((e) => e !== soon)
  const lists = !night && later.length + news.length > 0
  // the ready numbers go to the side when the large card needs their place
  const aside = storm || soon
  return (
    <>
      <main className={cx(s.waiting, !lists && !(aside && ready) && s.alone, low && s.low, night && s.night, aside && s.about)}>
        <div>
          <p className={s.brigade}>{terminal ? `${deploymentName()} · ${appConfig.copy.standingLink.terminalKicker}` : deploymentName()}</p>
          <p className={s.clock}>{formatTime(clock)}</p>
          <p className={s.date}>{formatDate(clock, DAY)}</p>
          {(lost || open.length > 0) && (
            <p className={cx(s.state, !fine && s.bad)} role="status">
              <Icon id={fine ? 'check' : 'warn'} />
              {lost ? lost.last_success
                ? fillTemplate(C.feedLost, { source: lost.source, time: fmtWhen(lost.last_success, { todayShort: true, now: clock }) })
                : fillTemplate(C.feedNever, { source: lost.source })
                : fillTemplate(C.stillOpen, { names: open.map((a) => a.title).join(', ') })}
            </p>
          )}
          {/* a promise, so only while nothing says that alarms may not arrive */}
          {terminal && fine && <p className={s.hint}>{appConfig.copy.standingLink.idleHintTerminal}</p>}
          {ready && !aside && <Ready ready={ready} />}
          {storm && <Storm card={storm} now={now} />}
          {soon && <Soon event={soon} now={now} />}
        </div>
        {(lists || (aside && ready)) && (
          <div className={s.lists}>
            {aside && ready && <Ready ready={ready} />}
            {news.length > 0 && <News news={news} now={now} chars={low ? SHORT_PAGE_CHARS : undefined} />}
            {later.length > 0 && !(aside && news.length > 0) && (
              <section>
                <h2>{soon ? C.after : C.events}</h2>
                {later.slice(0, aside ? 2 : news.length === 0 ? undefined : path || low || stale ? 1 : 2).map((e) => (
                  <div key={`${e.start} ${e.title}`} className={s.item}><b>{e.title}</b><span>{eventWhen(e, now)}</span></div>
                ))}
              </section>
            )}
          </div>
        )}
      </main>
      {storm && data.weather && <Gusts gusts={data.weather.gusts} />}
      {weather && <WeatherStrip weather={weather} />}
      {embed && <Embed url={embed} now={now} />}
      {path && !stale && <PathBar path={path} />}
    </>
  )
}
