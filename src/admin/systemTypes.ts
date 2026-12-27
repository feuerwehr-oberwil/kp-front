// The answer of GET /api/system. Every section may be null: the endpoint never fails as a whole.

import type { AttentionItem } from './attention'
import type { SetupState } from './setupSteps'

export interface SystemVersion {
  release: string
  commit: string
  branch: string | null
  env: string
}
export interface SystemDatabase {
  ok: boolean
}
export interface SystemMonitoring { heartbeatConfigured: boolean }
/** An account new devices are refused for right now: somebody is guessing at its PIN
 *  (backend auth/pin_limiter · NewDeviceBudget). */
export interface SystemLoginLock { userId: string; displayName: string; minutesLeft: number }
export interface SystemCounts {
  incidents: number | null
  incidents_open: number | null
  personnel_active: number | null
  users: number | null
  reference_datasets: number | null
}
export interface SystemStorage {
  media_dir: string
  used_bytes: number
  file_count: number
  disk_total_bytes: number | null
  disk_free_bytes: number | null
}
export interface SystemIntegrations {
  diveraConfigured: boolean
  traccarConfigured: boolean
  personnel?: { provider: string | null; configured: boolean; capabilities: string[] }
  alarms?: { provider: string | null; configured: boolean; capabilities: string[] }
  vehicles?: { provider: string | null; configured: boolean; capabilities: string[] }
  providers?: Array<{
    provider: string
    domain: 'personnel' | 'alarms' | 'vehicles'
    configured: boolean
    active: boolean
    capabilities: string[]
  }>
}
/** Counts one polling connector records about its last run. Shapes differ per connector
 *  (backend · connector_state); only `staleOutstanding` is read here — the rest is recorded for
 *  the log and for whatever asks next. */
export interface SystemConnectorCounts {
  /** personnel: leavers the «safe» level counted but deliberately did NOT deactivate */
  staleOutstanding?: number | null
  /** outbound webhook: the event of its last ended delivery (`incident.created` | `alarm.attached`) */
  event?: string
  [key: string]: unknown
}
export interface SystemConnector {
  id: string
  direction: 'in' | 'out'
  configured: boolean
  state: 'online' | 'offline' | null
  detail: string | null
  /** when it last TRIED, when it last actually WORKED, and why it did not. Null on the rows that
   *  record no health (webhooks, push, …) — never absent, so «nothing to report» and «this build
   *  does not know» stay distinguishable (backend · `_NO_HEALTH`). */
  lastAttempt?: string | null
  lastSuccess?: string | null
  lastError?: string | null
  counts?: SystemConnectorCounts | null
  /** outbound webhook with an unreadable address: its 1-based place in `alarms.webhooks` */
  position?: number
}
export interface SystemResponse {
  version: SystemVersion | null
  database: SystemDatabase | null
  counts: SystemCounts | null
  storage: SystemStorage | null
  integrations: SystemIntegrations | null
  connectors: SystemConnector[] | null
  /** whether this deployment can tell anybody it has died (api/system) — a boolean, never the URL */
  monitoring: SystemMonitoring | null
  /** empty on every ordinary day; null when the server's read failed; absent from a server older
   *  than this page (read as empty) */
  loginLocks?: SystemLoginLock[] | null
  /** «Einrichtung», derived server-side — see SetupChecklist. */
  setup: SetupState | null
  /** «Braucht Aufmerksamkeit» (backend app/attention.py): null when the server's read failed;
   *  absent from a server older than this page (no card) */
  attention?: AttentionItem[] | null
  /** when the last backup reported itself; null = never reported, which is not «no backup» */
  lastBackup?: string | null
}
