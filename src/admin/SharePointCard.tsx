// SharePoint at work: the last successful pull per area, the secret's expiry, a pull and a test on
// demand (GET/POST /api/sharepoint). Stands in the job «Pläne & Vorlagen» of ConnectionsView, under
// the keys and the folders.

import { useEffect, useState } from 'react'
import { ShellLoader } from '../components/ShellLoader'
import { ApiError, apiGet, apiPost, CONNECTOR_TIMEOUT_MS } from '../lib/api'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { appConfig } from './adminAppConfig'
import { apiErrorText } from './apiErrors'
import { Card, EmptyState, ProgressBar, ResultChip, StatusBadge, fmtDateTime } from './ui'
import { useCellLabels } from './useCellLabels'

export interface SharePointArea {
  area: string
  path: string
  site: string | null
  /** pending | ok | unchanged | refused | unreachable | auth_failed | error | needs_review */
  status: string
  detail: string | null
  /** plans area only: objects that carry plans but no coordinates, read live (0 elsewhere) */
  objectsWithoutCoordinates: number
  imported: number
  skipped: number
  missing: number
  lastRunAt: string | null
  lastSuccessAt: string | null
}
/** What a RUNNING pull reports (GET /api/sharepoint/progress, app/sync_progress). `running:
 *  false` is the normal answer; everything else is only there while a run is on. */
interface SharePointProgress {
  running: boolean
  startedAt?: string
  area?: string | null
  areasDone?: number
  areasTotal?: number
  done?: number
  total?: number
}
export interface SharePointStatus {
  configured: boolean
  credentials: boolean
  intervalMinutes: number
  /** negative once the Azure client secret has expired; null when no date was recorded */
  secretExpiresInDays: number | null
  areas: SharePointArea[]
}

/** How often the card asks how far a running pull has got. Fast enough that a 60-second sync
 *  visibly moves, slow enough that a five-minute one is 250 requests against a dictionary. */
const PROGRESS_POLL_MS = 1200

/** The sentence above the bar: which area, and how much of it — «Objektpläne · 12 von 43
 *  Dateien». Before the first count there is nothing true to say beyond «wird vorbereitet». */
function progressLabel(C: typeof appConfig.copy.admin.system, p: SharePointProgress | null): string {
  if (!p?.area) return C.spProgressStarting
  const area = C.spAreas[p.area] ?? p.area
  const line = p.total
    ? fillTemplate(C.spProgressFiles, { area, done: String(p.done ?? 0), total: String(p.total) })
    : fillTemplate(C.spProgressArea, { area })
  // …and where this area sits in the run, once there is more than one to walk
  return (p.areasTotal ?? 0) > 1
    ? `${line} · ${fillTemplate(C.spProgressAreas, { n: String((p.areasDone ?? 0) + 1), total: String(p.areasTotal) })}`
    : line
}

/** Warn this many days before the Azure client secret lapses. Long enough that a volunteer can
 *  find an afternoon and somebody with tenant access — the renewal is a portal visit, not a
 *  five-minute job, and the failure it prevents is total. */
const SECRET_WARN_DAYS = 60

/** An area's state as a badge tone. `unchanged` is a success — the folder simply had nothing
 *  new in it, which is what almost every poll finds. */
function areaTone(status: string): 'on' | 'off' | 'warn' | 'err' {
  if (status === 'ok' || status === 'unchanged') return 'on'
  if (status === 'auth_failed' || status === 'error') return 'err'
  if (status === 'pending') return 'off'
  return 'warn'
}

/**
 * SharePoint-Anbindung — the card that exists because this connector's likeliest end is silence.
 *
 * An Azure client secret expires after at most 24 months, Graph starts answering 401, and
 * nothing about the app looks different: the plans on the tablets are just the ones from
 * before. So the card leads with the two facts that make that visible — the countdown to the
 * secret's expiry, and the last SUCCESSFUL sync per area, which is deliberately not the same
 * thing as the last run.
 *
 * It renders even when nothing is configured. «Nicht eingerichtet» is a state an operator needs
 * to read; a card that draws nothing looks exactly like one whose fetch failed.
 */
/** Transient result of the «Verbindung testen» probe — same three-way shape DataView's
 *  provider pages use for their own connection tests (ok / off / err), minus the 'off' case:
 *  a probe is only ever offered once credentials exist, so it cannot come back «nicht
 *  konfiguriert». `err` carries the server's own sentence when it has one. */
type ProbeState = { kind: 'idle' } | { kind: 'testing' } | { kind: 'ok' } | { kind: 'err'; text: string }

export function SharePointCard({
  status, failed, onReload,
}: {
  status: SharePointStatus | null
  failed: boolean
  onReload: () => Promise<void>
}) {
  const tableRef = useCellLabels()
  const C = appConfig.copy.admin.system
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const [probe, setProbe] = useState<ProbeState>({ kind: 'idle' })
  const [progress, setProgress] = useState<SharePointProgress | null>(null)

  /** How far the pull has got, while it is running.
   *
   *  The POST answers only when the LAST area is done — up to five minutes on a library that has
   *  changed a lot — so until 16.09.2026 this card had a spinner and nothing else to say. The run
   *  keeps a note in the server's memory (app/sync_progress) and this polls it.
   *
   *  ⚠️ It polls on MOUNT too, not only while this device is the one syncing: the nightly run
   *  goes through the same function, so opening the page at 05:03 now shows that run instead of
   *  a card that looks idle while the plans are being replaced under it.
   *
   *  A failed poll costs the bar and nothing else — it is never allowed to end the run's own
   *  waiting, which is `runNow`'s business. */
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      try {
        const p = await apiGet<SharePointProgress>('/api/sharepoint/progress')
        if (!alive) return
        setProgress(p.running ? p : null)
        // keep asking while something runs — and while OUR run is in flight but has not reached
        // the registry yet (resolving credentials, the first Graph token)
        if (p.running || busy) timer = setTimeout(() => void tick(), PROGRESS_POLL_MS)
      } catch {
        if (alive && busy) timer = setTimeout(() => void tick(), PROGRESS_POLL_MS)
      }
    }
    void tick()
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [busy])

  /** ⚠️ Two things this button learned the hard way (FWO, 16.09.2026).
   *
   *  The run costs whatever the library changed since the last one — it fetches every changed
   *  plan from Graph before it answers — so it gets CONNECTOR_TIMEOUT_MS instead of the 20 s
   *  field bound. One new 11 MB Modul 6 took 60 s, the default aborted it, and the Verwaltung
   *  was told «Abgleich fehlgeschlagen» over a sync that had imported the sheet correctly.
   *
   *  And when our clock DOES run out, that is not a failure to report as one: the run carries on
   *  server-side. The reload therefore happens in `finally` — on the timeout path it is the
   *  whole point, because the card's own row is the honest answer and it was left showing the
   *  PREVIOUS run's counts, green, next to a red chip saying the opposite.
   */
  const runNow = async () => {
    setBusy(true)
    try {
      await apiPost('/api/sharepoint/sync', {}, undefined, CONNECTOR_TIMEOUT_MS)
      setResult({ tone: 'ok', text: C.spSynced })
    } catch (e) {
      const stillRunning = e instanceof ApiError && e.timedOut
      setResult(stillRunning
        ? { tone: 'ok', text: C.spSyncStillRunning }
        : { tone: 'err', text: apiErrorText(e, C.spSyncFailed) })
    } finally {
      await onReload()
      setBusy(false)
    }
  }

  // «Verbindung testen» — the setupOf()-gated pattern DataView's provider pages use (unconfigured
  // hides the probe and offers Anbindungen, configured-but-unreachable keeps it), applied to a
  // connector whose OWN status already tells credentials and folders apart: here that fact is
  // simply `status.credentials`, since the probe (api/sharepoint · POST /probe) only needs a
  // token — it works with zero folders configured, exactly like this button does.
  const runProbe = async () => {
    setProbe({ kind: 'testing' })
    try {
      const res = await apiPost<{ ok: boolean; detail: string | null }>('/api/sharepoint/probe', {})
      setProbe(res.ok ? { kind: 'ok' } : { kind: 'err', text: res.detail || C.spTestFailed })
    } catch {
      setProbe({ kind: 'err', text: C.spTestFailed })
    }
  }

  if (failed) return <Card title={C.sharepoint} tip={C.sharepointTip}><EmptyState tone="err" message={C.error} /></Card>
  if (status === null) return null

  const days = status.secretExpiresInDays
  // The countdown is a fact about the SECRET, independent of whether a folder is configured yet
  // — a station that set its credentials and stopped there still deserves to know its secret
  // carries no recorded expiry (dossier risk #10), or is close to one.
  const secretBadge = !status.credentials ? null
    : days === null
      ? <StatusBadge tone="warn" label={C.spSecret} state={C.spSecretMissing} />
      : days <= SECRET_WARN_DAYS
        ? (
          <StatusBadge
            tone={days < 0 ? 'err' : 'warn'}
            label={C.spSecret}
            state={days < 0 ? C.spSecretExpired : fillTemplate(C.spSecretExpires, { days: String(days) })}
          />
        )
        : null

  const probeButton = (
    <span className="adm-test">
      <button type="button" className="btn adm-int-btn" disabled={probe.kind === 'testing'} onClick={() => void runProbe()}>
        {probe.kind === 'testing' && <ShellLoader />}{probe.kind === 'testing' ? C.spTesting : C.spTestConnection}
      </button>
      {probe.kind === 'ok' && (
        <ResultChip key="ok" tone="ok" onExpire={() => setProbe({ kind: 'idle' })}>{C.spTestOk}</ResultChip>
      )}
      {probe.kind === 'err' && (
        <ResultChip key="err" tone="err" onExpire={() => setProbe({ kind: 'idle' })}>{probe.text}</ResultChip>
      )}
    </span>
  )

  return (
    <Card title={C.sharepoint} tip={C.sharepointTip}>
      {!status.configured ? (
        // Credentials exist but no folder does yet — a warn-tone badge, not the neutral
        // «nicht eingerichtet» look, because this is a station one step further along that a
        // silent scheduler.py no-op would otherwise leave looking identical to «off».
        <>
          <StatusBadge tone="warn" label="" state={C.spNoSources} />
          <p className="adm-card-cap">{C.spNoSourcesHint}</p>
          {secretBadge}
          <div className="adm-sys-actions">{probeButton}</div>
        </>
      ) : (
        <>
          {secretBadge}
          <div className="adm-table-wrap">
            <table ref={tableRef} className="adm-table">
              <thead>
                <tr>
                  <th>{C.spArea}</th>
                  <th>{C.status}</th>
                  <th>{C.spLastSuccess}</th>
                </tr>
              </thead>
              <tbody>
                {status.areas.map((a) => (
                  <tr key={a.area}>
                    <td>
                      <span className="adm-ref-title">{C.spAreas[a.area] ?? a.area}</span>
                      {a.path && <p className="adm-sys-path">{a.path}</p>}
                    </td>
                    <td>
                      {/* Label-less: the first cell already names the area, so the badge is
                          dot + state only (same idiom as CredentialsView/MembersView). */}
                      <StatusBadge
                        tone={areaTone(a.status)}
                        label=""
                        state={C.spStates[a.status] ?? a.status}
                      />
                      {/* The server's own sentence — «AADSTS7000222: … expired» is the thing an
                          operator can act on, and translating it would lose the code. */}
                      {a.detail && <p className="adm-card-cap">{a.detail}</p>}
                      {/* Not the run's fault – every plan arrived – but those plans surface at no
                          Einsatz until the object has a position (backend · sharepoint_status). */}
                      {a.objectsWithoutCoordinates > 0 && (
                        <p className="adm-card-cap">{fillTemplate(C.spNoCoords, { count: String(a.objectsWithoutCoordinates) })}</p>
                      )}
                    </td>
                    <td>
                      <span className="adm-time">{fmtDateTime(a.lastSuccessAt)}</span>
                      <p className="adm-card-cap">
                        {fillTemplate(C.spCounts, {
                          imported: String(a.imported),
                          skipped: String(a.skipped),
                          missing: String(a.missing),
                        })}
                      </p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="adm-sys-actions">
            <button type="button" className="btn adm-int-btn" disabled={busy} onClick={() => void runNow()}>
              {/* Keep the refresh action recognizable; use the shared trail while it runs. */}
              {busy ? <ShellLoader /> : <Icon id="rotate" />}
              {busy ? C.spSyncing : C.spSyncNow}
            </button>
            {probeButton}
            {result && (
              <ResultChip key={result.text} tone={result.tone} onExpire={() => setResult(null)}>
                {result.text}
              </ResultChip>
            )}
          </div>
          {/* …and what it is doing. Determinate once the area has counted its files; a travelling
              stripe before that, and for a run this card can see but not measure. */}
          {(busy || progress) && (
            <ProgressBar
              done={progress?.done}
              total={progress?.total}
              label={progressLabel(C, progress)}
            />
          )}
        </>
      )}
    </Card>
  )
}
