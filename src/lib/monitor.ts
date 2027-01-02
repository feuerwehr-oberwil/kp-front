// The wall monitor's data (`GET /api/monitor`, page /monitor): running alarms with the number of
// people who are coming, and the next Termine. Numbers only – no name ever reaches this page
// (backend/app/api/monitor.py). The credential is the Stations-Terminal's device cookie.
import { apiGet } from './api'
import { linkSessionHeaders } from './linkMode'
import type { Out } from './api/wire'

export type MonitorData = Out<'MonitorOut'>
export type MonitorAlarm = Out<'MonitorAlarm'>
export type MonitorEvent = Out<'MonitorEvent'>
export type MonitorWeather = Out<'MonitorWeather'>
export type MonitorRoute = Out<'MonitorRoute'>
export type MonitorVehicle = Out<'MonitorVehicle'>
export type MonitorPosition = Out<'MonitorPosition'>

export const MONITOR_PATH = '/monitor'

/** Always asked the way /monitor asks, also from /terminal: the credential is the device cookie. The
 *  terminal's own link session would be refused here, and it outlives the Einsatz it was made for. */
export const fetchMonitor = () => apiGet<MonitorData>('/api/monitor', { headers: linkSessionHeaders(MONITOR_PATH) })

/** An Einsatz that nobody closed must not hold the wall for weeks: this long after its alarm the wall
 *  goes back to waiting and only names it. */
const ON_THE_WALL_MS = 12 * 3_600_000

/** The alarms the wall shows, and the older ones that are still open in KP Front. */
export function splitAlarms(alarms: MonitorAlarm[], now: number): { shown: MonitorAlarm[]; open: MonitorAlarm[] } {
  const fresh = (a: MonitorAlarm) => now - Date.parse(a.alarmed_at) < ON_THE_WALL_MS
  return { shown: alarms.filter(fresh), open: alarms.filter((a) => !fresh(a)) }
}

/** Two alarms get half of the screen each. An Übung leaves the whole one to a real alarm. */
export const sharesTheWall = ([first, second]: MonitorAlarm[]): boolean => second !== undefined && first.is_exercise === second.is_exercise

/** From this many open Einsätze of one kind on, the wall is a list with a map: a way to one address no longer
 *  helps. */
const MANY = 3
/** More rows than this nobody reads from across the room; the map has them all. */
const ROWS = 16

/** `order`: the vehicles that should go there and are not out at another place. */
export type OpenPlace = { n: number; alarm: MonitorAlarm; vehicles: MonitorVehicle[]; order: string[]; lines: string[] }

const sameLabel = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The last report of each vehicle over these alarms, and the alarm it belongs to. */
export function lastReports(alarms: MonitorAlarm[]): { alarm: MonitorAlarm; vehicle: MonitorVehicle }[] {
  const last = new Map<string, { alarm: MonitorAlarm; vehicle: MonitorVehicle; at: number }>()
  for (const alarm of alarms) for (const vehicle of alarm.vehicles) {
    const at = vehicle.at ? Date.parse(vehicle.at) : NaN
    if (at >= (last.get(vehicle.label)?.at ?? 0)) last.set(vehicle.label, { alarm, vehicle, at })
  }
  return [...last.values()]
}

/** A vehicle on the map: where its tracker sees it now, and what it last reported. */
export type LiveVehicle = Pick<MonitorPosition, 'label' | 'lng' | 'lat'> & { state: MonitorVehicle['state'] }

export function liveVehicles(positions: MonitorPosition[], alarms: MonitorAlarm[]): LiveVehicle[] {
  const reports = lastReports(alarms)
  return positions.map(({ label, lng, lat }) => ({ label, lng, lat, state: reports.find((r) => r.vehicle.label === label)?.vehicle.state ?? null }))
}

/** The open Einsätze as numbered places, the oldest first so that a new one renumbers none, or null while they
 *  are few. A vehicle stands at one place, where it was reported last. Of too many places the oldest ones have
 *  no row, but never one that is not on the map. */
export function openPlaces(alarms: MonitorAlarm[]): { places: OpenPlace[]; rows: OpenPlace[] } | null {
  const same = alarms.filter((a) => a.is_exercise === alarms[0].is_exercise)
  if (same.length < MANY) return null
  same.sort((a, b) => Date.parse(a.alarmed_at) - Date.parse(b.alarmed_at))
  const reports = lastReports(same)
  const places = same.map((alarm, i) => {
    const { order, lines } = readAlarmText(alarm.text)
    return {
      n: i + 1, alarm, lines,
      vehicles: reports.filter((r) => r.alarm === alarm).map((r) => r.vehicle),
      order: order.filter((label) => !reports.some((r) => r.vehicle.state !== 'back' && sameLabel(r.vehicle.label, label))),
    }
  })
  const dropped = new Set(places.filter((p) => p.alarm.lat !== null && p.alarm.lng !== null).slice(0, Math.max(0, places.length - ROWS)))
  return { places, rows: places.filter((p) => !dropped.has(p)) }
}

/** What fits on the wall at once, in characters. A line break costs as much as a full line. */
const PAGE_CHARS = 420
export const SHORT_PAGE_CHARS = 200
const LINE_CHARS = 42

/** The Mitteilungen as pages for a screen nobody can scroll: a long text goes on on the next page.
 *  `item` is the Mitteilung a page belongs to. */
export function newsPages(news: MonitorData['news'], chars = PAGE_CHARS): { item: number; text: string }[] {
  return news.flatMap(({ text }, item) => {
    const pages = ['']
    let room = chars
    for (const word of (text ?? '').trim().match(/\S+\s*/g) ?? []) {
      const cost = word.includes('\n') ? word.length + LINE_CHARS / 2 : word.length
      if (cost > room && pages[pages.length - 1]) { pages.push(''); room = chars }
      pages[pages.length - 1] += word
      room -= cost
    }
    return pages.map((page) => ({ item, text: page.trim() }))
  })
}

/** The frame that holds the whole way and the place it leads to. */
export function routeBounds(line: MonitorRoute['line'], place: [number, number]): [number, number, number, number] {
  const lngs = [...line.map((p) => p[0]), place[0]]
  const lats = [...line.map((p) => p[1]), place[1]]
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)]
}

const GUST_STEP_MS = 2 * 3_600_000
/** A gust of this in the next day makes the storm the main thing on the waiting wall; its bars and its
 *  hours start a step lower. */
const STORM_KMH = 70
export const STORMY_KMH = 60
const SOON_MS = 2 * 3_600_000
/** People still arrive after the start. */
const BEGUN_MS = 15 * 60_000
/** Not before an Übung evening is over. */
const NIGHT = { from: 23, to: 6 }

export type WaitingCard =
  | { kind: 'storm'; gust: number; from: number; to: number }
  | { kind: 'event'; event: MonitorEvent }
  | { kind: 'night' }
  | null

/** What the waiting wall is about now. One card by rule, never a slide show: a storm before the next
 *  Termin before the dark night. */
export function waitingCard({ weather, events }: Pick<MonitorData, 'weather' | 'events'>, now: number): WaitingCard {
  const ahead = weather?.gusts.filter((g) => Date.parse(g.at) + GUST_STEP_MS > now) ?? []
  const gust = Math.max(0, ...ahead.map((g) => g.gust))
  if (gust >= STORM_KMH) {
    const hours = ahead.filter((g) => g.gust >= STORMY_KMH).map((g) => Date.parse(g.at))
    return { kind: 'storm', gust, from: hours[0], to: hours[hours.length - 1] + GUST_STEP_MS }
  }
  const event = events.find((e) => !e.all_day && Date.parse(e.start) - now <= SOON_MS && now - Date.parse(e.start) < BEGUN_MS)
  if (event) return { kind: 'event', event }
  const hour = new Date(now).getHours()
  return hour >= NIGHT.from || hour < NIGHT.to ? { kind: 'night' } : null
}

export type VehicleLine = { place: number | null; label: string; vehicle: MonitorVehicle | null }

const isOut = (v: MonitorVehicle) => v.state !== null && v.state !== 'station'

/** The vehicles beside an alarm: the marching order, and from the first one that left on every vehicle of
 *  the station. The order keeps its places, so no line jumps. */
export function vehicleLines(order: string[], vehicles: MonitorVehicle[]): { lines: VehicleLine[]; moving: boolean } {
  const moving = vehicles.some(isOut)
  const lines = order.map((label, i) => {
    const vehicle = vehicles.find((v) => sameLabel(v.label, label)) ?? null
    return { place: i + 1, label: vehicle?.label ?? label, vehicle }
  })
  const rest = vehicles.filter((v) => !order.some((label) => sameLabel(v.label, label)))
  return { moving, lines: moving ? [...lines, ...rest.map((vehicle) => ({ place: null, label: vehicle.label, vehicle }))] : lines }
}

/** One step of a marching order: «1. TLF». */
const STEP = /(\d+)\.\s*(.+)/
/** A line that names itself the order can hold one vehicle only. */
const ORDER = /^Ausrücke?ordnung:\s*/i

/**
 * An alarm text as the wall shows it: its lines, and the marching order apart. An alerting system
 * can write the order as «Ausrückeordnung: 1. TLF → 2. Hubretter»; any line of numbered steps
 * joined by arrows is read as one, a single step only behind that word, and every other line stays a line. A line whose value is only
 * «-» says nothing and is left out.
 */
export function readAlarmText(text: string | null): { lines: string[]; order: string[] } {
  const lines: string[] = []
  const order: string[] = []
  for (const line of (text ?? '').split('\n').map((l) => l.trim())) {
    if (!line || /^([^:]*:\s*)?-$/.test(line)) continue
    const steps = line.split('→').map((part) => STEP.exec(part)?.[2].trim())
    if ((steps.length > 1 || ORDER.test(line)) && steps.every((step) => step !== undefined)) order.push(...steps)
    else lines.push(line)
  }
  return { lines, order }
}
