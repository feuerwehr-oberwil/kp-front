// The wall monitor's data (`GET /api/monitor`, page /monitor): running alarms with the number of
// people who are coming, and the next Termine. Numbers only – no name ever reaches this page
// (backend/app/api/monitor.py). The credential is the Stations-Terminal's device cookie.
import { apiGet } from './api'
import type { Out } from './api/wire'

export type MonitorData = Out<'MonitorOut'>
export type MonitorAlarm = Out<'MonitorAlarm'>
export type MonitorEvent = Out<'MonitorEvent'>
export type MonitorRoute = Out<'MonitorRoute'>

export const MONITOR_PATH = '/monitor'

export const fetchMonitor = () => apiGet<MonitorData>('/api/monitor')

/** The frame that holds the whole way and the place it leads to. */
export function routeBounds(line: MonitorRoute['line'], place: [number, number]): [number, number, number, number] {
  const lngs = [...line.map((p) => p[0]), place[0]]
  const lats = [...line.map((p) => p[1]), place[1]]
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)]
}

/** One step of a marching order: «1. TLF». */
const STEP = /(\d+)\.\s*(.+)/

/**
 * An alarm text as the wall shows it: its lines, and the marching order apart. An alerting system
 * can write the order as «Ausrückeordnung: 1. TLF → 2. Hubretter»; any line of numbered steps
 * joined by arrows is read as one, and every other line stays a line. A line whose value is only
 * «-» says nothing and is left out.
 */
export function readAlarmText(text: string | null): { lines: string[]; order: string[] } {
  const lines: string[] = []
  const order: string[] = []
  for (const line of (text ?? '').split('\n').map((l) => l.trim())) {
    if (!line || /^([^:]*:\s*)?-$/.test(line)) continue
    const steps = line.split('→').map((part) => STEP.exec(part)?.[2].trim())
    if (steps.length > 1 && steps.every((step) => step !== undefined)) order.push(...steps)
    else lines.push(line)
  }
  return { lines, order }
}
