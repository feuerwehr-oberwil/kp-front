// An alarm by hand through the alarm server (docs/alarm-server.md), and how it went.
import { ApiError, apiPost } from '../../lib/api'
import type { In, Out } from '../../lib/api/wire'

export type Mode = NonNullable<Out<'AlarmServerState'>['mode']>
export type OrderText = Omit<In<'AlarmOrder'>, 'expected_mode'>
export type Order = Out<'AlarmOrdered'>

/** ⚠️ The backend names the order: the same words to the same people from any device ring nobody twice. */
export const sendOrder = (text: OrderText, expected_mode: Mode) =>
  apiPost<Order>('/api/alarm-server/dispatch', { ...text, expected_mode } satisfies In<'AlarmOrder'>)

/** The present mode of the server, where an error names it. */
export function modeOf(e: unknown): Mode | null {
  const mode = e instanceof ApiError ? e.data?.mode : null
  return mode === 'live' || mode === 'shadow' || mode === 'off' ? mode : null
}

/** The server runs in another mode than the page said, and sent nothing: its present one. */
export const otherMode = (e: unknown) => (e instanceof ApiError && e.code === 'alarm_mode' ? modeOf(e) : null)

/** Which sentence says how it went; never a plain «sent». `repeated`: it went out before, this is the result of then. */
export function outcomeKey(r: Pick<Order, 'mode' | 'outcome' | 'repeated'>): 'notLive' | 'again' | 'none' | 'partial' | 'all' {
  if (r.mode !== 'live') return 'notLive'
  return r.repeated && r.outcome !== 'none' ? 'again' : r.outcome
}
