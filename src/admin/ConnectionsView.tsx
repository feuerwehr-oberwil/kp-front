// Verbindungen – by JOB, not by service: «where do our alarms come from», one row each, and
// everything that belongs to it (keys, address, test, state) opens under the row.
//
// ⚠️ A kind of data has ONE source, so two services never fill the same list – except alarms, where
// every path a station has may be active at once: a second way in is what a failed first one needs.
//
// The rows read three things the server already answers (credentials, connectors, the config draft);
// the panels are the pieces that own their part: Credentials, DataView, LinksView, SystemView.

import { useCallback, useState, type ReactNode } from 'react'
import { apiGet } from '../lib/api'
import { useReadOnMount } from '../lib/firstReads'
import { fillTemplate } from '../lib/format'
import { appConfig } from './adminAppConfig'
import { AgentKeys } from './AgentKeys'
import { useConfig } from './ConfigContext'
import { areaTone, connectorHealth } from './connectorHealth'
import { CredentialRows, IncidentLinkKey, StaysInEnv, type CredentialState } from './Credentials'
import { AlarmProviderView, VehicleProviderView } from './DataView'
import { AlarmAddresses, LinksView } from './LinksView'
import { SharePointCard, type SharePointStatus } from './SharePointCard'
import { SharePointFolders } from './SharePointFolders'
import type { Out } from '../lib/api/wire'
import type { SystemConnector, SystemResponse } from './systemTypes'
import { Card, NotLoaded, ReadTogether, Select, SettingRow, SettingsSheet, fmtRelTime } from './ui'
import './connections.css'

type Tone = 'ok' | 'warn' | 'err' | 'off'

/** What one row says while it is closed. */
interface Job {
  id: string
  title: string
  /** the source in use («Divera»), or what happens without one */
  source: string
  detail: string
  tone: Tone
  state: string
  panel: ReactNode
}

function JobRow({ job, open, onToggle }: { job: Job; open: boolean; onToggle: () => void }) {
  const C = appConfig.copy.admin.jobs
  return (
    <>
      <div className="job-row">
        <h3 className="job-title" id={`job-${job.id}`}>{job.title}</h3>
        <div className="job-what">
          <b>{job.source}</b>
          <p className="adm-card-cap">{job.detail}</p>
        </div>
        <span className={`job-state ${job.tone}`}>{job.state}</span>
        <button type="button" className="btn adm-int-btn" aria-expanded={open} aria-describedby={`job-${job.id}`} onClick={onToggle}>
          {open ? C.close : job.tone === 'off' ? C.connect : C.change}
        </button>
      </div>
      {open && <div className="job-panel">{job.panel}</div>}
    </>
  )
}

/** `#agenten` names a card, not a job: bring it into view once it stands (a stable ref, so once). */
const showAgents = (el: HTMLElement | null) => {
  if (window.location.hash === '#agenten') el?.scrollIntoView?.()
}

export function ConnectionsView({ onNavigate }: { onNavigate: (id: string) => void }) {
  return <ReadTogether><Connections onNavigate={onNavigate} /></ReadTogether>
}

function Connections({ onNavigate }: { onNavigate: (id: string) => void }) {
  const C = appConfig.copy.admin.jobs
  const { draft, set } = useConfig()
  const [creds, setCreds] = useState<CredentialState[] | 'failed' | null>(null)
  const [connectors, setConnectors] = useState<SystemConnector[]>([])
  const [now, setNow] = useState(() => Date.now())
  const [sharePoint, setSharePoint] = useState<SharePointStatus | null>(null)
  const [sharePointFailed, setSharePointFailed] = useState(false)
  // the job a link names (/admin/verbindungen#alarme – the Status page's «Erneuern») opens at once
  const [open, setOpen] = useState<string | null>(() => window.location.hash.slice(1) || null)

  const [alarmServer, setAlarmServer] = useState<Out<'AlarmServerState'> | null>(null)

  const loadSharePoint = useCallback(() => apiGet<SharePointStatus>('/api/sharepoint/status').then(
    (s) => { setSharePoint(s); setSharePointFailed(false) }, () => setSharePointFailed(true)), [])
  const load = useCallback(() => Promise.all([
    apiGet<CredentialState[]>('/api/integrations/credentials').then(setCreds, () => setCreds('failed')),
    // the page stands without them: a row then says «verbunden» and not since when
    apiGet<SystemResponse>('/api/system').then((s) => { setConnectors(s.connectors ?? []); setNow(Date.now()) }, () => undefined),
    loadSharePoint(),
    apiGet<Out<'AlarmServerState'>>('/api/alarm-server').then(setAlarmServer, () => setAlarmServer(null)),
  ]).then(() => undefined), [loadSharePoint])
  useReadOnMount(load)

  if (!Array.isArray(creds)) {
    return <Card><NotLoaded failed={creds === 'failed'} message={appConfig.copy.admin.zugaenge.loadFailed} onRetry={load} /></Card>
  }

  const has = (name: string) => creds.some((c) => c.name === name && c.configured)
  const rows = (...names: string[]) => <CredentialRows creds={creds} names={names} onChanged={() => void load()} />
  const health = (id: string): Pick<Job, 'tone' | 'state' | 'detail'> => {
    const conn = connectors.find((c) => c.id === id)
    if (!conn) return { tone: 'ok', state: C.connected, detail: '' }
    const { tone, state } = connectorHealth(conn, now)
    const when = conn.lastSuccess ? fillTemplate(C.lastWorked, { when: fmtRelTime(conn.lastSuccess) }) : ''
    return { tone: tone === 'on' ? 'ok' : tone, state: tone === 'on' ? C.fine : state, detail: conn.lastError ?? when }
  }
  const off = { tone: 'off', state: C.notConnected } as const

  const diveraAlarms = has('divera_access_key') || has('divera_webhook_secret')
  const alarmPaths = [
    has('divera_access_key') && C.alarms.diveraPull,
    has('divera_webhook_secret') && C.alarms.diveraWebhook,
    has('alarm_webhook_secret') && C.alarms.webhook,
  ].filter((path) => typeof path === 'string')
  const alarmState = alarmPaths.length === 0
    ? { ...off, detail: C.alarms.none }
    : diveraAlarms ? health('divera_alarms') : { tone: 'ok' as const, state: C.connected, detail: '' }

  const source = draft?.roster?.source ?? 'manual'
  const people = source === 'divera' ? health('divera_personnel')
    : source === 'snapshot' ? health('roster_snapshot')
      : { tone: 'ok' as const, state: C.fine, detail: C.people.manualDetail }

  const areas = new Map((sharePoint?.areas ?? []).map((a) => [a.area, a]))
  const pulled = draft?.sharepoint?.sources ?? []
  // the worst first: a broken pull says more than one that waits for a person
  const states = [...areas.values()]
  const failing = states.find((a) => areaTone(a.status) === 'err') ?? states.find((a) => areaTone(a.status) === 'warn')
  const expired = (sharePoint?.secretExpiresInDays ?? 0) < 0
  const plans = pulled.length === 0 || !sharePoint?.credentials
    ? { ...off, detail: C.plans.none, source: C.plans.byHand }
    : {
      source: 'SharePoint',
      tone: expired || (failing && areaTone(failing.status) === 'err') ? 'err' as const : failing ? 'warn' as const : 'ok' as const,
      state: expired ? C.plans.expired : failing ? appConfig.copy.admin.system.spStates[failing.status] ?? failing.status : C.fine,
      // the server's own sentence is English and stands in the panel (SharePointCard)
      detail: failing?.status === 'needs_review' ? C.plans.needsReview : failing?.detail ?? fillTemplate(C.lastWorked, { when: fmtRelTime(areas.get('plans')?.lastSuccessAt ?? null) }),
    }

  const incoming: Job[] = [
    {
      id: 'alarme', title: C.alarms.title, source: alarmPaths.join(' + ') || C.alarms.byHand, ...alarmState,
      panel: (
        <>
          <p className="adm-card-cap">{C.alarms.hint}</p>
          <SettingsSheet>{rows('divera_access_key', 'divera_webhook_secret', 'alarm_webhook_secret')}</SettingsSheet>
          <AlarmProviderView />
          <AlarmAddresses />
        </>
      ),
    },
    {
      id: 'personal', title: C.people.title, source: C.people.sources[source], ...people,
      panel: (
        <>
          <SettingsSheet>
            <SettingRow label={C.source}>
              <Select value={source} ariaLabel={C.source} onChange={(v) => set(['roster', 'source'], v)}
                options={(['manual', 'divera', 'snapshot'] as const).map((value) => ({ value, label: C.people.sources[value] }))} />
            </SettingRow>
            {source === 'divera' && rows('divera_personnel_access_key', 'divera_access_key')}
            {source === 'snapshot' && rows('station_index_source', 'station_index_token', 'roster_snapshot_source', 'roster_snapshot_token')}
          </SettingsSheet>
          <button type="button" className="btn adm-int-btn" onClick={() => onNavigate('mannschaft')}>{C.people.open}</button>
        </>
      ),
    },
    {
      id: 'plaene', title: C.plans.title, ...plans,
      panel: (
        <>
          <p className="adm-card-cap">{C.plans.hint}</p>
          <SettingsSheet>
            {rows('sharepoint_tenant_id', 'sharepoint_client_id', 'sharepoint_client_secret', 'sharepoint_secret_expires')}
          </SettingsSheet>
          <SharePointFolders sources={pulled} onChange={(next) => set(['sharepoint', 'sources'], next)} />
          {sharePoint?.credentials && <SharePointCard status={sharePoint} failed={sharePointFailed} onReload={loadSharePoint} />}
        </>
      ),
    },
    {
      id: 'ortung', title: C.vehicles.title, source: has('traccar_url') ? 'Traccar' : C.vehicles.none,
      ...(has('traccar_url') ? health('traccar') : { ...off, detail: C.vehicles.noneDetail }),
      panel: (
        <>
          <SettingsSheet>{rows('traccar_url', 'traccar_email', 'traccar_password')}</SettingsSheet>
          <VehicleProviderView />
        </>
      ),
    },
  ]

  /** A job that is only its keys: set = connected. */
  const plain = (id: Extract<keyof typeof C.plain, string>, needs: string, ...names: string[]): Job => {
    const text = C.plain[id]
    const on = has(needs)
    return {
      id, title: text.title, source: on ? text.on : text.off, detail: on ? text.onDetail : text.offDetail,
      ...(on ? { tone: 'ok', state: C.connected } as const : off),
      panel: <SettingsSheet>{rows(needs, ...names)}</SettingsSheet>,
    }
  }
  const alarming: Job = (() => {
    const job = plain('alarmServer', 'alarm_server_url', 'alarm_server_key')
    if (!has('alarm_server_url') || !alarmServer?.configured) return job
    const { mode, problem, missing_rights: missing } = alarmServer
    if (problem) return { ...job, tone: 'err', state: C.alarmServer[problem], detail: '' }
    if (missing?.length) return { ...job, tone: 'warn', state: C.alarmServer.rights, detail: missing.map((r) => C.alarmServer.right[r]).join(', ') }
    // «in Ordnung» only when the server told what the key may do
    return mode === 'live' ? { ...job, state: missing ? C.fine : C.connected } : { ...job, tone: 'warn', state: mode === 'off' ? C.alarmServer.off : C.alarmServer.shadow, detail: C.alarmServer.silent }
  })()
  const outgoing: Job[] = [
    alarming,
    plain('push', 'vapid_public_key', 'vapid_private_key', 'vapid_subject'),
    plain('print', 'print_agent_secret'),
    plain('outage', 'healthcheck_ping_url'),
    plain('filing', 'sharepoint_export_client_id', 'sharepoint_export_tenant_id', 'sharepoint_export_client_secret'),
  ]
  const more: Job[] = [
    plain('login', 'entra_login_client_id', 'entra_login_tenant_id', 'entra_login_client_secret', 'entra_login_accounts'),
    plain('speech', 'stt_base_url', 'stt_api_key', 'stt_model', 'stt_language'),
    plain('basemap', 'carto_api_key'),
    plain('visits', 'object_visits_integration_key'),
  ]

  const list = (title: string, jobs: Job[]) => (
    <Card title={title}>
      <div className="job-list">
        {jobs.map((job) => (
          <JobRow key={job.id} job={job} open={open === job.id} onToggle={() => setOpen(open === job.id ? null : job.id)} />
        ))}
      </div>
    </Card>
  )

  return (
    <div className="adm-editor">
      {list(C.incoming, incoming)}
      {list(C.outgoing, outgoing)}
      {list(C.more, more)}
      <LinksView />
      <IncidentLinkKey />
      <div ref={showAgents}><AgentKeys /></div>
      <StaysInEnv />
    </div>
  )
}
