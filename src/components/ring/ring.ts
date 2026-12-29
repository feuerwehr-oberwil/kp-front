// An alarm by hand through the alarm server (docs/alarm-server.md): one reference per order, and how it went.
import { ApiError, apiPost } from '../../lib/api'
import type { In, Out } from '../../lib/api/wire'
import { newId } from '../../lib/ids'

export type Mode = NonNullable<Out<'AlarmServerState'>['mode']>
export type OrderText = Omit<In<'AlarmOrder'>, 'external_ref' | 'expected_mode'>
export type Order = Out<'AlarmOrdered'>

/** So long the same order counts as a retry of an unanswered one. */
const KNOWN_MS = 24 * 3_600_000
const UNANSWERED = 'kp.alarm.orders'

interface Tried { ref: string; at: number }
const orderKey = (text: OrderText) => JSON.stringify({ ...text, group_keys: [...text.group_keys ?? []].sort(), personnel_ids: [...text.personnel_ids ?? []].sort() })

/** Holds them where the device's storage is full or closed: an alarm goes out all the same. */
let here: Record<string, Tried> = {}

/** The orders without an answer, on the device: a reload must not make a second alarm of one. */
function unanswered(): Record<string, Tried> {
  let kept: Record<string, Tried> = {}
  try { kept = JSON.parse(localStorage.getItem(UNANSWERED) ?? '{}') as Record<string, Tried> } catch { /* `here` has this page's */ }
  return Object.fromEntries(Object.entries({ ...kept, ...here }).filter(([, o]) => Date.now() - o.at < KNOWN_MS))
}
function note(key: string, order: Tried | null) {
  const { [key]: _, ...others } = unanswered()
  here = order ? { ...others, [key]: order } : others
  try {
    if (Object.keys(here).length) localStorage.setItem(UNANSWERED, JSON.stringify(here))
    else localStorage.removeItem(UNANSWERED)
  } catch { /* see `here` */ }
}

const underWay = new Map<string, Promise<Order>>()

/** ⚠️ One reference per order until the server answered, also when the sheet was closed or the page loaded again
 *  in between: the same order again rings nobody twice, and one that is still under way is not sent a second time. */
export function sendOrder(text: OrderText, expected_mode: Mode): Promise<Order> {
  const key = orderKey(text), running = underWay.get(key)
  if (running) return running
  const order = unanswered()[key] ?? { ref: newId('incident'), at: Date.now() }
  note(key, order)
  const sent = apiPost<Order>('/api/alarm-server/dispatch', { ...text, external_ref: order.ref, expected_mode } satisfies In<'AlarmOrder'>)
    .then((said) => { note(key, null); return said })
    .finally(() => { underWay.delete(key) })
  underWay.set(key, sent)
  return sent
}

/** The server runs in another mode than the page said, and sent nothing: its present one. */
export function otherMode(e: unknown): Mode | null {
  const mode = e instanceof ApiError && e.code === 'alarm_mode' ? e.data?.mode : null
  return mode === 'live' || mode === 'shadow' || mode === 'off' ? mode : null
}

/** Which sentence says how it went; never a plain «sent». `repeated`: it went out before, this is the result of then. */
export function outcomeKey(r: Pick<Order, 'mode' | 'outcome' | 'repeated'>): 'notLive' | 'again' | 'none' | 'partial' | 'all' {
  if (r.mode !== 'live') return 'notLive'
  return r.repeated && r.outcome !== 'none' ? 'again' : r.outcome
}
