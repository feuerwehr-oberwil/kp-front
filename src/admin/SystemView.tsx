import { useCallback, useEffect, useState } from 'react'
import { apiGet } from '../lib/api'
import { ShellLoader } from '../components/ShellLoader'
import { Icon } from '../lib/icons'
import { appConfig } from './adminAppConfig'
import { fillTemplate, fmtFileSize, formatTime } from '../lib/format'
import { providerLabel } from '../lib/deploymentConfig'
import { Card, StatusBadge, Metric, UsageBar, EmptyState, NotLoaded, ResultChip, ConfirmButton, fmtRelTime } from './ui'
import { useCellLabels } from './useCellLabels'
import { RosterSnapshotDetail, type RosterSnapshotCounts } from './RosterSnapshotDetail'
import { connectorLabel, OUTBOUND_WEBHOOK, UNREADABLE_WEBHOOK } from './connectorLabel'
import { connectorHealth, pollsFor } from './connectorHealth'
import type { SystemResponse } from './systemTypes'
import { clearTiles, countTiles } from '../lib/tileStore'
import './system.css'

// ─── helpers ─────────────────────────────────────────────────────────────────

/** Count or "—" when the COUNT query failed server-side. */
function fmtCount(n: number | null | undefined): string {
  return n == null ? '—' : String(n)
}

/** Wall clock to the second — «Stand 17:49:20», the last heartbeat of the print agent.
 *  ⚠️ The DEPLOYMENT's locale (lib/format · formatTime), like every other time in the Verwaltung
 *  (ui · fmtDate / fmtDateTime / fmtRelTime), never the browser's: that printed «05:49:20 PM»
 *  into a German page on any device set to en-US, which is most tablets out of the box. */
function fmtClock(d: Date): string {
  return formatTime(d, true)
}

/** Clamp a fraction to [0, 100] for bar widths. */
function pct(part: number | null | undefined, whole: number | null | undefined): number {
  if (part == null || whole == null || !Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return 0
  return Math.max(0, Math.min(100, (part / whole) * 100))
}

// ─── client-side offline cache (this device's PWA storage) ─────────────────────

type CacheInfo = { name: string; entries: number }
type OfflineState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'ok'; usage: number | null; quota: number | null; caches: CacheInfo[] }

async function readOfflineCache(): Promise<OfflineState> {
  const hasCaches = typeof caches !== 'undefined'
  const hasEstimate = typeof navigator !== 'undefined' && !!navigator.storage?.estimate
  if (!hasCaches && !hasEstimate) return { kind: 'unavailable' }

  let usage: number | null = null
  let quota: number | null = null
  if (hasEstimate) {
    try {
      const est = await navigator.storage.estimate()
      usage = est.usage ?? null
      quota = est.quota ?? null
    } catch { /* keep nulls */ }
  }

  const cacheList: CacheInfo[] = []
  if (hasCaches) {
    try {
      const keys = await caches.keys()
      await Promise.all(
        keys.map(async (name) => {
          try {
            const c = await caches.open(name)
            const reqs = await c.keys()
            cacheList.push({ name, entries: reqs.length })
          } catch {
            cacheList.push({ name, entries: 0 })
          }
        }),
      )
    } catch { /* leave list empty */ }
    // the tiles live in IndexedDB (lib/tileStore), one row per kind
    const kinds = ['map', 'plan', 'manifest'] as const
    const tiles = await Promise.all(kinds.map(async (kind) => ({ name: `kp-tiles/${kind}`, entries: await countTiles(kind) })))
    cacheList.push(...tiles.filter((t) => t.entries > 0))
    cacheList.sort((a, b) => a.name.localeCompare(b.name))
  }

  return { kind: 'ok', usage, quota, caches: cacheList }
}

function OfflineCacheCard() {
  const tableRef = useCellLabels()
  const [state, setState] = useState<OfflineState>({ kind: 'loading' })
  const [clearing, setClearing] = useState(false)
  const [cleared, setCleared] = useState(false)
  const [clearFailed, setClearFailed] = useState(false)

  const reload = useCallback(async () => {
    setState({ kind: 'loading' })
    setState(await readOfflineCache())
  }, [])

  useEffect(() => { void reload() }, [reload])

  const C = appConfig.copy.admin.system

  // ⚠️ No `window.confirm()` — see BrandingFields for why one is worse than useless in an
  // installed PWA. The ask lives on the button itself now (ConfirmButton · admin/ui).
  const onClear = async () => {
    if (typeof caches === 'undefined') return
    setClearing(true)
    setCleared(false)
    setClearFailed(false)
    try {
      const keys = await caches.keys()
      const [tiles] = await Promise.all([clearTiles(), ...keys.map((k) => caches.delete(k))])
      if (!tiles) throw new Error('tile store not cleared')
      setCleared(true)
      await reload()
    } catch {
      setClearFailed(true)
    } finally {
      setClearing(false)
    }
  }

  const totalEntries = state.kind === 'ok'
    ? state.caches.reduce((sum, c) => sum + c.entries, 0)
    : 0

  // ⚠️ The «Lokale Wartung …» paragraph used to sit UNDER the button it explains — the last line
  // of the card, read after the tap it was meant to inform. It is head ⓘ now, next to what the
  // cache itself is: same two sentences, one place, before the decision instead of after it.
  return (
    <Card
      title={C.offlineCache}
      tip={`${C.offlineCacheTip} ${C.offlineCacheCaption}`}
    >
      {state.kind === 'loading' && <EmptyState loading message={C.cacheReading} />}
      {state.kind === 'unavailable' && <EmptyState message={C.cacheUnavailable} />}
      {state.kind === 'ok' && (
        <>
          {/* ⚠️ A browser that reports no estimate says so IN THE ROW. It used to be a centred
              «nicht verfügbar»-block between two lists — the empty-state shape, in the middle of
              a card that is not empty, for one value that is simply unknown. */}
          {state.usage != null && state.quota != null && state.quota > 0 ? (
            <div className="adm-sys-storage">
              <Metric label={C.usedQuota} value={`${fmtFileSize(state.usage)} / ${fmtFileSize(state.quota)}`} />
              <UsageBar pctFilled={pct(state.usage, state.quota)} />
            </div>
          ) : (
            <Metric label={C.usedQuota} value={C.notAvailable} />
          )}

          <div className="adm-sys-caches">
            <Metric label={C.cacheStorage} value={fillTemplate(C.cacheSummary, { caches: state.caches.length, entries: totalEntries })} />
            {state.caches.length > 0 && (
              <div className="adm-table-wrap">
                <table ref={tableRef} className="adm-table">
                  <thead>
                    <tr>
                      <th>{C.cache}</th>
                      <th className="adm-num">{C.entries}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.caches.map((c) => (
                      <tr key={c.name}>
                        <td><span className="adm-mono">{c.name}</span></td>
                        <td className="adm-num adm-mono">{c.entries}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="adm-sys-actions">
            <ConfirmButton
              label={clearing ? C.clearing : C.clearCaches}
              question={C.clearConfirm}
              disabled={clearing || typeof caches === 'undefined'}
              onConfirm={() => void onClear()}
            />
            {clearFailed && <ResultChip key="failed" tone="err">{C.clearFailed}</ResultChip>}
            {cleared && (
              <ResultChip key="cleared" tone="ok" onExpire={() => setCleared(false)}>{C.cleared}</ResultChip>
            )}
          </div>
        </>
      )}
    </Card>
  )
}

// ─── server system status ──────────────────────────────────────────────────────

type ServerState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ok'; data: SystemResponse }

/**
 * Technik — a READ-OUT, not a settings page, and it deliberately stays cards.
 *
 * ⚠️ Nothing here is a setting: Systemzustand, Verbindungen, Bestand and Speicher are
 * measurements the server took, and the only two controls on the page are actions
 * («Aktualisieren», «Caches leeren»). Pouring them into the settings table (ui.tsx ·
 * SettingsSheet) would put an Einstellung | Wert | Standard header over numbers that have no
 * default and cannot be typed — a table promising an edit for every row, none of which exists.
 * Explanatory prose still belongs in a ⓘ, so each card carries its own on the head.
 */
export function SystemView({ onNavigate }: { onNavigate?: (id: string) => void } = {}) {
  const tableRef = useCellLabels()
  const [state, setState] = useState<ServerState>({ kind: 'loading' })
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  /** the last «Aktualisieren» failed: the numbers below are from `updatedAt` */
  const [stale, setStale] = useState(false)
  const C = appConfig.copy.admin.system

  const load = useCallback(async () => {
    setState((cur) => cur.kind === 'ok' ? cur : { kind: 'loading' })
    setRefreshing(true)
    setStale(false)
    try {
      const data = await apiGet<SystemResponse>('/api/system')
      setState({ kind: 'ok', data })
      setUpdatedAt(new Date())
    } catch {
      setState((cur) => cur.kind === 'ok' ? cur : { kind: 'error' })
      setStale(true)
    } finally { setRefreshing(false) }
  }, [])

  /** The same fetch without the loading card — after a button inside the page, so the page
   *  (and the button's own result chip) stays where it is while the new numbers arrive. */
  const reloadQuietly = useCallback(async () => {
    try {
      setState({ kind: 'ok', data: await apiGet<SystemResponse>('/api/system') })
      setUpdatedAt(new Date())
    } catch {
      // the visible numbers stay; the toolbar's «Aktualisieren» is the loud retry
    }
  }, [])

  useEffect(() => { void load() }, [load])

  return (
    <div className="adm-editor">
      <div className="adm-sys-toolbar">
        <span className="adm-sys-updated">
          {updatedAt ? fillTemplate(C.updatedAt, { time: fmtClock(updatedAt) }) : C.liveSnapshot}
        </span>
        <button type="button" className="btn adm-int-btn" onClick={() => void load()} disabled={refreshing} aria-busy={refreshing || undefined}>
          {refreshing ? <ShellLoader /> : <Icon id="rotate" />}
          {C.refresh}
        </button>
      </div>
      {state.kind === 'loading' && (
        <Card><EmptyState loading message={C.loading} /></Card>
      )}
      {(state.kind === 'error' || stale) && (
        <Card><NotLoaded failed message={C.error} onRetry={load} /></Card>
      )}

      {state.kind === 'ok' && (() => {
        const { version, database, counts, storage } = state.data
        const isProd = version?.env === 'production'
        /** A version cell's text. One fallback for all three: a server that answered without a
         *  version block says «nicht verfügbar» rather than three dashes that read as empty
         *  fields, and a present-but-blank field is the dash. */
        const vFact = (value: string | null | undefined): string =>
          version ? (value?.trim() ? value : '—') : C.notAvailable
        return (
          <>
            {/* «Systemzustand» — the page's ONE primary status surface, and the only place for
                any of these six facts. Server/Datenbank/Umgebung used to sit in a strip and
                Release/Commit/Branch in a card of their own further down: two surfaces saying
                related things about the same running server, and «welcher Stand läuft hier
                gerade» meant reading both.
                ⚠️ Every cell is already labelled, so a badge here is dot + state only — a
                badge that repeats its own row label reads «Umgebung Umgebung Produktion».
                ⚠️ The raw env string («production») never reaches the UI; only the human label
                does. */}
            <Card title={C.healthSummary} tip={C.versionTip}>
              {/* ⚠️ The same key/value row «Bestand» and «Speicher» are built from, not six
                  bordered tiles: three cards standing side by side said the same kind of thing —
                  a label and one value — in two different shapes, and the tiles were the shape
                  that could not line up with anything. Two columns, because six rows of short
                  facts in one column make a tall card out of a glance. */}
              <div className="adm-sys-summary">
                <div className="adm-sys-metric">
                  <span className="adm-sys-metric-label">{C.server}</span>
                  <StatusBadge tone="on" label="" state={C.reachable} />
                </div>
                <div className="adm-sys-metric">
                  <span className="adm-sys-metric-label">{C.database}</span>
                  <StatusBadge tone={database?.ok ? 'on' : 'err'} label="" state={database?.ok ? C.ok : C.error2} />
                </div>
                <div className="adm-sys-metric">
                  <span className="adm-sys-metric-label">{C.environment}</span>
                  <StatusBadge tone={isProd ? 'on' : 'warn'} label="" state={isProd ? C.production : C.development} />
                </div>
                <div className="adm-sys-metric">
                  <span className="adm-sys-metric-label">{C.release}</span>
                  <span className="adm-sys-metric-value adm-mono">{vFact(version?.release ? `v${version.release}` : null)}</span>
                </div>
                <div className="adm-sys-metric">
                  <span className="adm-sys-metric-label">{C.commit}</span>
                  {/* Short hash in the cell, full one on hover: seven characters are what a git
                      command wants, and the full forty would push the label off a third of a row. */}
                  <span className="adm-sys-metric-value adm-mono" title={version?.commit || undefined}>
                    {vFact(version?.commit.slice(0, 7))}
                  </span>
                </div>
                <div className="adm-sys-metric">
                  <span className="adm-sys-metric-label">{C.branch}</span>
                  <span className="adm-sys-metric-value adm-mono">{vFact(version?.branch)}</span>
                </div>
              </div>
            </Card>
            <div className="adm-sys-grid">
            {/* Verbindungen — ONE table for everything this deployment talks to:
                provider integrations (Divera/Traccar) and every consumer/producer
                (print-relay agent with live heartbeat, capture poster, stats export,
                webhooks, web push, STT). Read-only; configured via env/CLI/admin. */}
            <Card title={C.connectors} tip={C.connectorsTip}>
              {state.data.integrations || state.data.connectors?.length ? (
                <div className="adm-table-wrap">
                  <table ref={tableRef} className="adm-table">
                    <thead>
                      <tr>
                        <th>{C.connection}</th>
                        <th>{C.domain}</th>
                        <th>{C.status}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(state.data.integrations?.providers ?? []).filter((provider) => provider.configured).map((provider) => (
                        <tr key={`${provider.domain}:${provider.provider}`}>
                          <td><span className="adm-ref-title">{providerLabel(provider.provider)}</span></td>
                          <td>{provider.domain === 'personnel' ? C.personnelProvider : provider.domain === 'alarms' ? C.alarmProvider : C.vehicleProvider}</td>
                          <td>
                            {/* Label-less: the Verbindung cell already names the provider. */}
                            <StatusBadge
                              tone={provider.active ? 'on' : provider.configured ? 'warn' : 'off'}
                              label=""
                              state={provider.active ? C.active : provider.configured ? C.configured : C.notConfigured}
                            />
                          </td>
                        </tr>
                      ))}
                      {(state.data.connectors ?? []).filter((conn) => conn.configured).map((conn, index) => {
                        const webhook = conn.id === OUTBOUND_WEBHOOK
                        const unreadable = conn.id === UNREADABLE_WEBHOOK
                        const label = connectorLabel(conn.id, conn.detail, conn.position)
                        // The polling rows are judged on their own health (last success + the
                        // per-connector staleness window), the webhook receivers on their last
                        // delivery; everything else still reads off the configured/state pair the
                        // server sends.
                        // A run the deactivation cap HELD is not an outage: the feed works, a
                        // person has to look at it. Its own word, and the cap's sentence below
                        // instead of the server's English refusal line.
                        const snapshot = conn.id === 'roster_snapshot' ? conn.counts as RosterSnapshotCounts | null | undefined : null
                        const held = Boolean(snapshot?.held)
                        const health = held
                          ? { tone: 'warn' as const, state: C.snapHeld }
                          : unreadable
                          ? { tone: 'err' as const, state: C.connOffline }
                          : pollsFor(conn.id) || webhook
                          ? connectorHealth(conn, Date.now())
                          : {
                            tone: !conn.configured ? 'off' as const
                              : conn.state === 'offline' ? 'warn' as const : 'on' as const,
                            state: !conn.configured ? C.notConfigured
                              : conn.state === 'online' ? C.connOnline
                              : conn.state === 'offline' ? C.connOffline : C.configured,
                          }
                        // «N Abgänge warten» — what the «safe» level counts but deliberately
                        // does not act on. It is the one connector fact somebody has to GO
                        // somewhere to finish, so it is a link, not a sentence.
                        const leavers = conn.counts?.staleOutstanding ?? 0
                        return (
                          <tr key={webhook || unreadable ? `${conn.id}:${index}` : conn.id}>
                            <td><span className="adm-ref-title">{label}</span></td>
                            <td>{conn.direction === 'in' ? C.directionIn : C.directionOut}</td>
                            <td>
                              <StatusBadge tone={health.tone} label="" state={health.state} />
                              {conn.id === 'print_relay' && conn.detail && (
                                <p className="adm-card-cap">
                                  {fillTemplate(C.connLastSeen, { time: fmtClock(new Date(conn.detail)) })}
                                </p>
                              )}
                              {unreadable && <p className="adm-card-cap">{C.connUnreadableAddress}</p>}
                              {webhook && conn.lastAttempt && (
                                <p className="adm-card-cap">
                                  {/* a failed one was a try, not a delivery */}
                                  {fillTemplate(conn.lastError ? C.connLastTry : C.connLastDelivery, {
                                    time: fmtRelTime(conn.lastAttempt),
                                    event: conn.counts?.event ?? '',
                                  })}
                                </p>
                              )}
                              {pollsFor(conn.id) && conn.configured && conn.lastSuccess && (
                                <p className="adm-card-cap">
                                  {fillTemplate(C.connLastSuccess, { time: fmtRelTime(conn.lastSuccess) })}
                                </p>
                              )}
                              {/* The server's own sentence — «401 Unauthorized», «name or
                                  service not known» — is the searchable half, so it is printed
                                  rather than translated into «Fehler». */}
                              {conn.configured && conn.lastError && !held && (
                                <p className="adm-card-cap">{conn.lastError}</p>
                              )}
                              {conn.id === 'roster_snapshot' && conn.configured && (
                                <RosterSnapshotDetail counts={snapshot} onReload={reloadQuietly} />
                              )}
                              {leavers > 0 && onNavigate && (
                                <button
                                  type="button"
                                  className="btn adm-int-btn adm-sys-nudge"
                                  onClick={() => onNavigate('mannschaft')}
                                >
                                  {fillTemplate(C.connLeavers, { n: leavers })}
                                </button>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              ) : <EmptyState message={C.notAvailable} />}
            </Card>

            {/* Datenbank has no card of its own: the health strip above carries the same
                `database.ok`, and a card holding one badge added nothing. */}

            {/* Bestand */}
            <Card
              title={C.inventory}
              tip={C.inventoryTip}
            >
              {counts ? (
                <div className="adm-sys-counts">
                  <Metric label={C.incidentsTotal} value={fmtCount(counts.incidents)} />
                  <Metric label={C.incidentsOpen} value={fmtCount(counts.incidents_open)} />
                  <Metric label={C.personnelActive} value={fmtCount(counts.personnel_active)} />
                  <Metric label={C.users} value={fmtCount(counts.users)} />
                  <Metric label={C.referenceData} value={fmtCount(counts.reference_datasets)} />
                </div>
              ) : (
                <EmptyState message={C.notAvailable} />
              )}
            </Card>

            {/* Speicher */}
            <Card
              title={C.storage}
              tip={C.storageTip}
            >
              {storage ? (
                <>
                  <Metric label={C.mediaUsed} value={fmtFileSize(storage.used_bytes)} />
                  <Metric label={C.files} value={String(storage.file_count)} />
                  <Metric label={C.directory} value={storage.media_dir} />
                  {storage.disk_total_bytes != null ? (
                    <div className="adm-sys-storage">
                      <Metric
                        label={C.diskUsed}
                        value={`${fmtFileSize((storage.disk_total_bytes ?? 0) - (storage.disk_free_bytes ?? 0))} / ${fmtFileSize(storage.disk_total_bytes)}`}
                      />
                      <UsageBar
                        pctFilled={pct(
                          (storage.disk_total_bytes ?? 0) - (storage.disk_free_bytes ?? 0),
                          storage.disk_total_bytes,
                        )}
                        tone="amber"
                      />
                      <p className="adm-card-cap">{fillTemplate(C.free, { size: fmtFileSize(storage.disk_free_bytes) })}</p>
                    </div>
                  ) : (
                    // same rule as the cache card: an unknown value is still this row's value
                    <Metric label={C.diskUsed} value={C.notAvailable} />
                  )}
                </>
              ) : (
                <EmptyState message={C.notAvailable} />
              )}
            </Card>

            {/* Client-side offline cache (this device) — a half-row card in the grid. */}
            <OfflineCacheCard />
            </div>
          </>
        )
      })()}

      {/* Offline cache stays reachable even when the server fetch fails. */}
      {state.kind !== 'ok' && <OfflineCacheCard />}
    </div>
  )
}
