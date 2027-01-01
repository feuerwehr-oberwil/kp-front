import { appConfig } from './adminAppConfig'
import { fillTemplate, formatTime } from '../lib/format'
import { fmtDateTime } from './ui'
import { connectorLabel } from './connectorLabel'

/** One row of `/api/system` · `attention` (backend app/attention.py · Item). */
export interface AttentionItem {
  area: 'archive' | 'report_keep' | 'print' | 'connector' | 'webhook_missed' | 'backup' | 'disk' | 'client_errors'
  count: number
  /** ISO: the oldest affected Einsatz, the miss (report_keep, webhook_missed), the first failed job, the connector's or backup's last success, the last report */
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
export function attentionText(item: AttentionItem): string {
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
    case 'backup':
      if (item.detail === 'cleanup') return C.attentionBackupCleanup
      return since ? fillTemplate(C.attentionBackupSince, { since }) : C.attentionBackupNever
    case 'disk':
      return fillTemplate(C.attentionDisk, { percent: item.detail ?? '' })
    case 'client_errors':
      return fillTemplate(C.attentionClientErrors, { since })
  }
}

/** Where a row is dealt with: a page id, or a job of Verbindungen (`verbindungen#<job>`). */
export function attentionTarget(item: AttentionItem): string {
  if (item.area === 'archive' || item.area === 'report_keep') return 'einsaetze'
  if (item.area === 'print') return 'verbindungen#print'
  if (item.area === 'client_errors' || item.area === 'backup' || item.area === 'disk') return 'system'
  if (item.connector === 'traccar') return 'verbindungen#ortung'
  if (item.connector === 'divera_personnel' || item.connector === 'roster_snapshot') return 'verbindungen#personal'
  if (item.connector?.startsWith('divera')) return 'verbindungen#alarme'
  return 'system'
}
