// The wall monitor while an alarm runs. Nobody can switch between two alarms here, so both are on the
// screen with all they need (lib/monitor · sharesTheWall); more of them are a list with a map (openPlaces).
import { Suspense, lazy } from 'react'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { fillTemplate, fmtWhen, formatTime, streetPart } from '../lib/format'
import { liveVehicles, openPlaces, readAlarmText, sharesTheWall, type LiveVehicle, type MonitorPosition, type OpenPlace, vehicleLines, type MonitorAlarm, type MonitorVehicle } from '../lib/monitor'
import { MonitorBoundary } from './MonitorBoundary'
import s from './Monitor.module.css'

// Loaded with the page and not with the alarm: at the alarm the network may be gone, or a new release
// may have replaced the file.
const mapChunk = import('./MonitorMap')
mapChunk.catch(() => { /* MonitorBoundary shows it at the alarm */ })
const MonitorMap = lazy(() => mapChunk)
const PlacesMap = lazy(() => mapChunk.then((m) => ({ default: m.PlacesMap })))

/** From here on a title or a text is set smaller: nobody can scroll to the rest of it. */
const LONG_TITLE = 36
const LONG_TEXT = 90
/** Title and message on one line under the street. */
const LONG_LINE = 62
const MESSAGE = /^Meldung:\s*/i

function sinceAlarm(alarm: MonitorAlarm, now: number): string {
  const C = appConfig.copy.monitor
  const minutes = Math.max(0, Math.floor((now - Date.parse(alarm.alarmed_at)) / 60_000))
  return minutes < 1 ? C.justNow : minutes < 60 ? fillTemplate(C.minutesAgo, { n: minutes })
    : fillTemplate(C.since, { time: fmtWhen(alarm.alarmed_at, { todayShort: true, now: new Date(now) }) })
}

function Heading({ alarm, line }: { alarm: MonitorAlarm; line?: string }) {
  return (
    <div className={cx(alarm.title.length > LONG_TITLE && s.longTitle)}>
      {alarm.is_exercise && <span className={s.exercise}>{appConfig.copy.monitor.exercise}</span>}
      <h1>{alarm.title}</h1>
      {alarm.address && <p className={s.address}>{alarm.address}</p>}
      {line && <p className={s.address}>{line}</p>}
    </div>
  )
}

/** The street first: somebody who runs in needs to know where to. */
function Where({ alarm, line }: { alarm: MonitorAlarm; line?: string }) {
  if (!alarm.address) return <Heading alarm={alarm} line={line} />
  const [street, ...town] = alarm.address.split(',')
  return (
    <div className={cx(s.where, alarm.address.length > LONG_TITLE && s.longWhere)}>
      {alarm.is_exercise && <span className={s.exercise}>{appConfig.copy.monitor.exercise}</span>}
      <h1>{street}{town.length > 0 && <small> {town.join(',').trim()}</small>}</h1>
      <p><b>{alarm.title}</b>{line && <span> · {line}</span>}</p>
    </div>
  )
}

function Place({ alarm, lines, mapKey, live, half }: { alarm: MonitorAlarm; lines: string[]; mapKey: string | null; live: LiveVehicle[]; half?: boolean }) {
  const C = appConfig.copy.monitor
  const map = (closeUp: boolean) => alarm.lat !== null && alarm.lng !== null && (
    <MonitorBoundary key={alarm.id} fallback={<p className={s.quiet}>{C.noMap}</p>}>
      <Suspense fallback={null}><MonitorMap lng={alarm.lng} lat={alarm.lat} route={alarm.route} mapKey={mapKey} live={live} half={half} hydrants={closeUp ? alarm.hydrants : undefined} /></Suspense>
    </MonitorBoundary>
  )
  const located = alarm.lat !== null && alarm.lng !== null
  return (
    <div className={s.place}>
      {lines.length > 0 && <div className={cx(s.card, s.text, lines.join(' ').length > LONG_TEXT && s.longText)}>{lines.map((line, i) => <p key={i}>{line}</p>)}</div>}
      <div className={s.maps}>
        {(half || !located || alarm.route) && (
          <section className={s.map}>
            {located ? map(false) : <p className={s.quiet}>{C.noPlace}</p>}
            {!half && located && <p className={s.plate}>{C.way}</p>}
            {alarm.route && <p className={s.way}>{C.routeSource}</p>}
          </section>
        )}
        {!half && located && <section className={s.map}>{map(true)}<p className={s.plate}>{C.closeUp}</p></section>}
      </div>
    </div>
  )
}

const TONE = { left: s.amberText, on_scene: s.greenText, back: undefined, station: undefined }

function vehicleState({ state, at }: MonitorVehicle): string {
  const C = appConfig.copy.monitor
  const word = { left: C.left, on_scene: C.onScene, back: C.back, station: C.atStation }
  return [state ? word[state] : C.notKnown, at && formatTime(new Date(at))].filter(Boolean).join(' ')
}

function Vehicles({ alarm, order }: { alarm: MonitorAlarm; order: string[] }) {
  const { lines, moving } = vehicleLines(order, alarm.vehicles)
  if (lines.length === 0) return null
  return (
    <section className={cx(s.card, s.vehicles)}>
      <h2>{moving ? appConfig.copy.monitor.vehicles : appConfig.copy.monitor.order}</h2>
      <ol className={cx(moving ? s.moving : s.order, lines.length > (moving ? 6 : 3) && s.dense)}>
        {lines.map(({ place, label, vehicle }) => (
          <li key={`${place} ${label}`}>
            <i>{place}</i><b>{label}</b>
            {moving && <span className={cx(vehicle?.state && TONE[vehicle.state])}>{vehicle ? vehicleState(vehicle) : appConfig.copy.monitor.notKnown}</span>}
          </li>
        ))}
      </ol>
    </section>
  )
}

/** One line of numbers under the vehicles. */
function Coming({ alarm, old }: { alarm: MonitorAlarm; old: boolean }) {
  const C = appConfig.copy.monitor
  if (old || alarm.coming === null) return <section className={s.card}><p className={s.quiet}>{old ? C.answersUnknown : C.noAnswers}</p></section>
  return (
    <section className={cx(s.card, s.crew)}>
      <p className={s.coming}><b>{alarm.coming}</b><span>{C.coming}</span></p>
      <ul>{alarm.categories.map((c) => <li key={c.name} className={cx(c.count === 0 && s.none)}><b>{c.count}</b><span>{c.short ?? c.name}</span></li>)}</ul>
    </section>
  )
}

/** The same numbers on a half of the screen. */
function Answers({ alarm, old }: { alarm: MonitorAlarm; old: boolean }) {
  const C = appConfig.copy.monitor
  if (old) return <section className={s.card}><p className={s.quiet}>{C.answersUnknown}</p></section>
  if (alarm.coming === null) return <section className={s.card}><p className={s.quiet}>{C.noAnswers}</p></section>
  return (
    <>
      <section className={cx(s.card, s.answers)}>
        <div className={s.coming}><b>{alarm.coming}</b><span>{C.coming}</span></div>
        <div className={s.notComing}><b>{alarm.not_coming ?? 0}</b><span>{C.notComing}</span></div>
      </section>
      {alarm.categories.length > 0 && (
        <ul className={cx(s.card, s.categories)}>
          {alarm.categories.map((c) => <li key={c.name} className={cx(c.count === 0 && s.none)}><span>{c.short ?? c.name}</span><b>{c.count}</b></li>)}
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
  /** the vehicles outside the Magazin */
  live: LiveVehicle[]
  /** whether this station's alarms can be answered at all */
  answers: boolean
  /** the alerting system stopped answering: the numbers are from before that */
  answersOld: boolean
}

function OneAlarm({ alarms: [alarm, ...others], now, answers, answersOld, mapKey, live }: Props) {
  const { lines, order } = readAlarmText(alarm.text)
  // one short line stands with the title; the word «Meldung» says nothing there
  const only = lines.length === 1 ? lines[0].replace(MESSAGE, '') : undefined
  const beside = only && only.length + alarm.title.length <= LONG_LINE ? only : undefined
  return (
    <main className={s.alarm}>
      <header className={s.head}>
        <Where alarm={alarm} line={beside} />
        <div className={s.time}><b>{formatTime(new Date(now))}</b><span>{sinceAlarm(alarm, now)}</span></div>
      </header>
      <Place alarm={alarm} lines={beside ? [] : lines} mapKey={mapKey} live={live} />
      <aside className={s.side}>
        <Vehicles alarm={alarm} order={order} />
        {answers && <Coming alarm={alarm} old={answersOld} />}
        <Others alarms={others} />
      </aside>
    </main>
  )
}

function Half({ alarm, now, answers, answersOld, mapKey, live }: Omit<Props, 'alarms'> & { alarm: MonitorAlarm }) {
  const { lines, order } = readAlarmText(alarm.text)
  const vehicles = vehicleLines(order, alarm.vehicles).lines.filter(({ place, vehicle }) => place !== null || vehicle?.at)
  return (
    <section className={s.half}>
      <header>
        <p className={s.since}>{sinceAlarm(alarm, now)}</p>
        <Heading alarm={alarm} />
      </header>
      {vehicles.length > 0 && <ol className={s.chips}>{vehicles.map(({ place, label, vehicle }) => <li key={`${place} ${label}`}>{place && <b>{place}</b>}{label}{vehicle?.at && <span> {vehicleState(vehicle)}</span>}</li>)}</ol>}
      <Place alarm={alarm} lines={lines} mapKey={mapKey} live={live} half />
      {answers && <div className={s.halfAnswers}><Answers alarm={alarm} old={answersOld} /></div>}
    </section>
  )
}

/** One open Einsatz: where, what, and who is there – or who goes, as long as nobody has left. */
function PlaceRow({ place: { n, alarm, vehicles, order, lines } }: { place: OpenPlace }) {
  const street = streetPart(alarm.address)
  const what = [formatTime(new Date(alarm.alarmed_at)), street && alarm.title, lines[0]?.replace(MESSAGE, '')].filter(Boolean).join(' · ')
  return (
    <li className={s.card}>
      <i>{n}</i>
      <p><b>{street || alarm.title}</b><span>{what}</span></p>
      {vehicles.length > 0 ? (
        <ul>
          {(['on_scene', 'left', 'back'] as const).map((state) => ({ state, labels: vehicles.filter((v) => v.state === state).map((v) => v.label) }))
            .filter(({ labels }) => labels.length > 0)
            .map(({ state, labels }) => <li key={state} className={cx(TONE[state])}><b>{labels.join(', ')}</b> {vehicleState({ label: '', state, at: null })}</li>)}
        </ul>
      ) : order.length > 0 ? (
        <ul className={s.goes}><li>{appConfig.copy.monitor.order}</li><li><b>{order.join(', ')}</b></li></ul>
      ) : <ul className={s.isOpen}><li><b>{appConfig.copy.monitor.placeOpen}</b></li></ul>}
    </li>
  )
}

function ManyPlaces({ places, rows, others, now, mapKey, live }: { places: OpenPlace[]; rows: OpenPlace[]; others: MonitorAlarm[] } & Pick<Props, 'now' | 'mapKey' | 'live'>) {
  const C = appConfig.copy.monitor
  const newest = places[places.length - 1].alarm
  const hidden = places.length - rows.length
  const located = places.flatMap(({ n, alarm: { lng, lat } }) => (lng === null || lat === null ? [] : [{ n, lng, lat }]))
  return (
    <main className={cx(s.alarm, s.many)}>
      <header className={s.head}>
        <div className={s.where}>
          {newest.is_exercise && <span className={s.exercise}>{C.exercise}</span>}
          <h1>{fillTemplate(C.openPlaces, { n: places.length })}</h1>
          <p><b>{sinceAlarm(newest, now)}</b><span> · {[streetPart(newest.address), newest.title].filter(Boolean).join(' · ')}</span></p>
        </div>
        <div className={s.time}><b>{formatTime(new Date(now))}</b>{hidden > 0 && <span>{fillTemplate(C.olderPlaces, { n: hidden })}</span>}</div>
      </header>
      <div className={s.place}>
        <ol className={cx(s.places, rows.length > 8 && s.twoColumns)}>{rows.map((p) => <PlaceRow key={p.alarm.id} place={p} />)}</ol>
        <Others alarms={others} />
      </div>
      <section className={s.map}>
        {located.length > 0 ? (
          <MonitorBoundary fallback={<p className={s.quiet}>{C.noMap}</p>}>
            <Suspense fallback={null}><PlacesMap places={located} mapKey={mapKey} live={live} /></Suspense>
          </MonitorBoundary>
        ) : <p className={s.quiet}>{C.noPlace}</p>}
      </section>
    </main>
  )
}

export function AlarmScreen({ alarms, positions, ...screen }: Omit<Props, 'live'> & { positions: MonitorPosition[] }) {
  const rest = { ...screen, live: liveVehicles(positions, alarms) }
  const many = openPlaces(alarms)
  if (many) return <ManyPlaces {...many} others={alarms.filter((a) => a.is_exercise !== alarms[0].is_exercise)} now={rest.now} mapKey={rest.mapKey} live={rest.live} />
  if (!sharesTheWall(alarms)) return <OneAlarm alarms={alarms} {...rest} />
  return (
    <main className={s.two}>
      {alarms.slice(0, 2).map((a) => <Half key={a.id} alarm={a} {...rest} />)}
      <Others alarms={alarms.slice(2)} />
    </main>
  )
}
