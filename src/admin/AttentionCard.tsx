import { appConfig } from './adminAppConfig'
import { fillTemplate, formatTime } from '../lib/format'
import { Card, EmptyState, fmtDateTime } from './ui'
import { connectorLabel } from './connectorLabel'

/** One row of `/api/system` · `attention` (backend app/attention.py · Item). */
export interface AttentionItem {
  area: 'archive' | 'report_keep' | 'print' | 'connector' | 'webhook_missed' | 'client_errors'
  count: number
  /** ISO: the oldest affected Einsatz, the miss (report_keep, webhook_missed), the first failed job, the connector's last success, the last report */
  since: string | null
  error: string | null
  connector: string | null
  detail: string | null
}

/** «Seit» in the Verwaltung's words: today the time («02:10 Uhr»), before that date and time. */
function sinceText(iso: string): string {
  const d = new Date(iso)
  const C = appConfig.copy.admin.system
  return d.toDateString() === new Date().toDateString() ? fillTemplate(C.attentionToday, { time: formatTime(d) }) : fmtDateTime(iso)
}

/** What a row says; the server's own error line goes under it, as on the connector table. */
function rowText(item: AttentionItem): string {
  const C = appConfig.copy.admin.system
  const since = item.since ? sinceText(item.since) : ''
  switch (item.area) {
    case 'archive':
      return fillTemplate(item.count === 1 ? C.attentionArchiveOne : C.attentionArchiveMany, { count: item.count, since })
    case 'report_keep':
      return fillTemplate(item.count === 1 ? C.attentionReportKeepOne : C.attentionReportKeepMany, { count: item.count, since })
    case 'print':
      return fillTemplate(item.count === 1 ? C.attentionPrintOne : C.attentionPrintMany, { count: item.count })
    case 'connector':
      return fillTemplate(since ? C.attentionConnectorSince : C.attentionConnector, {
        name: connectorLabel(item.connector ?? '', item.detail, item.detail), since,
      })
    case 'webhook_missed':
      return fillTemplate(C.attentionWebhookMissed, { name: connectorLabel(item.connector ?? '', item.detail, item.detail), since })
    case 'client_errors':
      return fillTemplate(C.attentionClientErrors, { since })
  }
}

/**
 * «Braucht Aufmerksamkeit» – the top card of the System tab (hunt 11.12.2026, kp-front-1): what a
 * person has to look at, from the same list the heartbeat fails the external monitor with (backend
 * app/attention.py). `items` null: the server's read failed – never shown as «Alles in Ordnung».
 */
export function AttentionCard({ items }: { items: AttentionItem[] | null }) {
  const C = appConfig.copy.admin.system
  return (
    <Card title={C.attentionTitle} tip={C.attentionTip}>
      {items === null && <EmptyState message={C.notAvailable} />}
      {items?.length === 0 && <p className="adm-hint">{C.attentionEmpty}</p>}
      {items?.map((item, i) => (
        <div key={`${item.area}:${item.connector ?? ''}:${i}`} role="status">
          <p className="adm-hint">{rowText(item)}</p>
          {item.error && <p className="adm-card-cap">{item.error}</p>}
        </div>
      ))}
    </Card>
  )
}
