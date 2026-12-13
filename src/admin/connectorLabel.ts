import { appConfig } from './adminAppConfig'
import { fillTemplate } from '../lib/format'

/** One row per outbound alarm webhook receiver (backend · `_webhook_receivers`): `detail` is its
 *  host, the health fields its last ENDED delivery. No staleness window – a quiet station sends
 *  nothing for weeks, and that is not a fault. */
export const OUTBOUND_WEBHOOK = 'outbound_webhook'
/** A receiver whose address cannot be read: never delivered to, so always failed, and named by
 *  its place in the list rather than by any part of its text. */
export const UNREADABLE_WEBHOOK = 'outbound_webhook_unreadable'

/** What a connector row of `/api/system` is called – in the System tab's connector table and on
 *  the «Braucht Aufmerksamkeit» card. `detail`: a webhook's host; `position`: an unreadable
 *  webhook's 1-based place in the list. An id this build does not know reads as itself. */
export function connectorLabel(id: string, detail?: string | null, position?: number | string | null): string {
  const C = appConfig.copy.admin.system
  const named: Record<string, string> = {
    divera_alarms: C.connDiveraAlarms,
    traccar: C.connTraccar,
    divera_personnel: C.connDiveraPersonnel,
    roster_snapshot: C.connRosterSnapshot,
    print_relay: C.connPrintRelay,
    capture: C.connCapture,
    stats: C.connStats,
    divera_webhook: C.connDiveraWebhook,
    alarm_webhook: C.connAlarmWebhook,
    push: C.connPush,
    stt: C.connStt,
  }
  if (named[id]) return named[id]
  if (id === OUTBOUND_WEBHOOK) return fillTemplate(C.connOutboundWebhook, { host: detail ?? '' })
  if (id === UNREADABLE_WEBHOOK) return fillTemplate(C.connOutboundWebhook, { host: fillTemplate(C.connReceiverN, { n: position ?? '' }) })
  return id
}
