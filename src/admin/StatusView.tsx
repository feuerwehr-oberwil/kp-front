// Status – the page an admin lands on. Left: what needs a person, then what runs. Right: what changed
// lately and by whom, with an undo each.
//
// ⚠️ «Alles läuft» is said only when every read answered and nothing is open: a new station and a
// server that did not answer both say so instead.

import { useCallback, useState, type ReactNode } from 'react'
import { apiGet } from '../lib/api'
import type { DeploymentConfig } from '../lib/deploymentConfig'
import { useReadOnMount } from '../lib/firstReads'
import { fillTemplate, formatTime } from '../lib/format'
import { appConfig } from './adminAppConfig'
import { attentionTarget, attentionText } from './attention'
import { ChangeList } from './ChangeList'
import { useConfig } from './ConfigContext'
import { areaTone, connectorHealth, pollsFor } from './connectorHealth'
import { connectorLabel } from './connectorLabel'
import { openSetupSteps } from './setupSteps'
import type { SharePointStatus } from './SharePointCard'
import type { SystemResponse } from './systemTypes'
import { Card, NotLoaded, ReadTogether, fmtDateTime, fmtRelTime } from './ui'
import './connections.css'
import './status.css'

/** A secret this close to its end is on the list: renewing it needs somebody with tenant access. */
const SECRET_WARN_DAYS = 30

interface Todo { id: string; title: string; detail?: string; tone: 'err' | 'warn'; go?: string; action?: ReactNode }

function Row({ title, detail, tone, children }: { title: string; detail?: string | null; tone?: string; children?: ReactNode }) {
  return (
    <div className="job-row">
      {tone && <i className={`st-dot ${tone}`} aria-hidden />}
      <div className="job-what"><b>{title}</b>{detail && <p className="adm-card-cap">{detail}</p>}</div>
      {children}
    </div>
  )
}

export function StatusView({ onNavigate }: { onNavigate: (target: string) => void }) {
  return <ReadTogether><Status onNavigate={onNavigate} /></ReadTogether>
}

function Status({ onNavigate }: { onNavigate: (target: string) => void }) {
  const C = appConfig.copy.admin.status
  const S = appConfig.copy.admin.system
  const { draft, set, applyServerConfig } = useConfig()
  const [system, setSystem] = useState<SystemResponse | 'failed' | null>(null)
  const [sharePoint, setSharePoint] = useState<SharePointStatus | 'failed' | null>(null)
  const [at, setAt] = useState(() => new Date())

  const load = useCallback(() => Promise.all([
    apiGet<SystemResponse>('/api/system').then((s) => { setSystem(s); setAt(new Date()) }, () => setSystem('failed')),
    apiGet<SharePointStatus>('/api/sharepoint/status').then(setSharePoint, () => setSharePoint('failed')),
  ]).then(() => undefined), [])
  useReadOnMount(load)

  /** After an undo the settings on this page are the old ones: read them again before anybody edits. */
  const undone = async () => {
    applyServerConfig(await apiGet<DeploymentConfig>('/api/config'))
    await load()
  }

  if (system === null || system === 'failed') return <Card><NotLoaded failed={system === 'failed'} message={S.error} onRetry={load} /></Card>

  const todos: Todo[] = []
  for (const [i, item] of (system.attention ?? []).entries()) {
    todos.push({ id: `a${i}`, title: attentionText(item), detail: item.error ?? undefined, tone: 'err', go: attentionTarget(item) })
  }
  if (sharePoint && sharePoint !== 'failed' && sharePoint.configured) {
    const days = sharePoint.secretExpiresInDays
    if (days !== null && days <= SECRET_WARN_DAYS) {
      todos.push({
        id: 'secret', tone: days < 0 ? 'err' : 'warn', go: 'verbindungen#plaene', detail: C.secretDetail,
        title: days < 0 ? C.secretExpired : fillTemplate(C.secretExpires, { days }),
      })
    }
    for (const area of sharePoint.areas) {
      const name = S.spAreas[area.area] ?? area.area
      const tone = areaTone(area.status)
      if ((tone === 'err' || tone === 'warn') && !(days !== null && days < 0)) {
        todos.push({ id: area.area, tone, go: 'verbindungen#plaene', title: `${name}: ${S.spStates[area.status] ?? area.status}`, detail: area.status === 'needs_review' ? appConfig.copy.admin.jobs.plans.needsReview : area.detail ?? undefined })
      }
      if (area.objectsWithoutCoordinates > 0) {
        todos.push({ id: 'coords', tone: 'warn', go: 'objektplaene', title: fillTemplate(C.noPosition, { n: area.objectsWithoutCoordinates }), detail: C.noPositionDetail })
      }
    }
  }
  for (const lock of system.loginLocks ?? []) {
    todos.push({ id: lock.userId, tone: 'err', title: fillTemplate(S.loginLockRow, { name: lock.displayName, minutes: lock.minutesLeft }), detail: S.loginLocksTip })
  }
  const leavers = system.connectors?.find((c) => c.id === 'divera_personnel')?.counts?.staleOutstanding ?? 0
  if (leavers > 0) todos.push({ id: 'leavers', tone: 'warn', go: 'mannschaft', title: fillTemplate(S.connLeavers, { n: leavers }) })

  // a failing connection is on the attention list; one that only fell silent is on none
  const now = at.getTime()
  const silent = (system.connectors ?? []).filter((c) => pollsFor(c.id) && connectorHealth(c, now).tone === 'warn'
    // without the nightly sync somebody starts it by hand, when they need it
    && !(c.id === 'divera_personnel' && draft?.roster?.autoSync === 'off'))
  for (const c of silent) {
    todos.push({
      id: c.id, tone: 'warn', title: `${connectorLabel(c.id)}: ${S.connStale}`,
      detail: fillTemplate(appConfig.copy.admin.jobs.lastWorked, { when: fmtRelTime(c.lastSuccess) }),
      go: attentionTarget({ area: 'connector', count: 1, since: null, error: null, connector: c.id, detail: null }),
    })
  }

  const steps = openSetupSteps(system.setup, draft)
  const first = steps.filter((s) => s.first)
  const later = steps.filter((s) => !s.first)
  const acknowledge = (id: string) => set(['setup', 'acknowledged'], [...(draft?.setup?.acknowledged ?? []), id])

  // a failed section is null, and a row that could not be read never counts as fine
  const unread = system.attention === null || system.setup === null || system.connectors === null || sharePoint === 'failed'
  const heading = todos.length ? fillTemplate(todos.length === 1 ? C.oneOpen : C.manyOpen, { n: todos.length })
    : unread ? C.unread
      : first.length ? fillTemplate(first.length === 1 ? C.oneStep : C.manySteps, { n: first.length })
        // the works run; the title still counts what «later» lists below
        : later.length ? fillTemplate(later.length === 1 ? C.fineOneOpen : C.fineManyOpen, { n: later.length })
          : C.allFine

  const running = (['divera_alarms', 'divera_personnel', 'roster_snapshot', 'traccar'] as const).flatMap((id) => {
    const conn = system.connectors?.find((c) => c.id === id && c.configured)
    return conn && conn.lastSuccess && connectorHealth(conn, now).tone === 'on' ? [{ id, when: conn.lastSuccess }] : []
  })
  const go = (target: string, label: string, primary = false) => (
    <button type="button" className={`btn ${primary ? 'adm-save-btn' : 'adm-int-btn'}`} onClick={() => onNavigate(target)}>{label}</button>
  )

  return (
    <>
      <div className="st-head" role="status">
        <h1 className="adm-h1">{heading}</h1>
        <p className="adm-card-cap">{first.length > 0 && !todos.length ? C.nothingBlocks : fillTemplate(C.checked, { time: formatTime(at) })}</p>
      </div>
      <div className="st-cols">
        <div className="adm-editor">
          {unread && <Card><NotLoaded failed message={C.unread} onRetry={load} /></Card>}
          {(todos.length > 0 || first.length > 0) && (
            <Card title={C.todo}>
              <div className="job-list">
                {todos.map((t, i) => <Row key={t.id} title={t.title} detail={t.detail} tone={t.tone}>{t.go && go(t.go, C.open, i === 0)}</Row>)}
                {first.map((s, i) => <Row key={s.id} title={s.title} detail={s.detail} tone="warn">{go(s.go, C.setUp, !todos.length && i === 0)}</Row>)}
              </div>
            </Card>
          )}
          <Card title={C.running}>
            <div className="job-list">
              {running.map(({ id, when }) => (
                <Row key={id} title={C.runningNames[id]} detail={fillTemplate(appConfig.copy.admin.jobs.lastWorked, { when: fmtRelTime(when) })}>
                  <span className="job-state ok">{appConfig.copy.admin.jobs.fine}</span>
                </Row>
              ))}
              <Row title={C.backup} detail={system.lastBackup ? fmtDateTime(system.lastBackup) : C.backupUnknown}>
                {system.lastBackup && <span className="job-state ok">{appConfig.copy.admin.jobs.fine}</span>}
              </Row>
            </div>
          </Card>
          {later.length > 0 && (
            <Card title={C.later} caption={C.laterCaption}>
              <div className="job-list">
                {later.map((s) => (
                  <Row key={s.id} title={s.title} detail={s.detail}>
                    <button type="button" className="btn adm-int-btn" onClick={() => acknowledge(s.id)}>{appConfig.copy.admin.setup.ackDo}</button>
                    {go(s.go, C.setUp)}
                  </Row>
                ))}
              </div>
            </Card>
          )}
        </div>
        <div className="adm-editor">
          {first.length > 0 && (
            <Card title={C.agentTitle} caption={C.agentBody}>{go('verbindungen#agenten', C.agentGo)}</Card>
          )}
          <Card title={C.changes}><ChangeList onUndone={undone} /></Card>
          <p className="adm-card-cap">
            {fillTemplate(C.version, { version: system.version?.release ?? '–' })}
          </p>
        </div>
      </div>
    </>
  )
}
