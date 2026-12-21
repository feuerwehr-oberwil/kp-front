import { ShellLoader } from '../ShellLoader'
import { useEffect, useState } from 'react'
import { Icon } from '../../lib/icons'
import { SyncGlyph } from '../SyncGlyph'
import { fillTemplate, fmtFileSize } from '../../lib/format'
import { appConfig } from '../../config/appConfig'
import type { SyncStatus } from '../../lib/incidents'
import { isStorageDegraded, onStorageDegraded } from '../../lib/idb'
import { getInstallPlatform, isStandalone } from '../../lib/installPrompt'
import { installOffered } from '../../lib/installPolicy'
import { estimateStorage } from '../../lib/storageBudget'
import { fmtDay } from '../../lib/buildingCard'
import { storedAddresses } from '../../lib/karte/stationAddresses'
import { storedStationObjects } from '../../lib/api/stationReference'
import { hasTile } from '../../lib/tileStore'
import { InstallSteps } from '../InstallGuide'
import { useReportOfflineState } from './deviceState'

// --- Offline-Bereitschaft (readiness diagnostics) ----------------------------------
// The «Offline» part of «Dieses Gerät» inside an Einsatz (SettingsSheet · `readiness`; a sheet
// of its own until 13.11.2026, M9). A single glance, BEFORE losing coverage, at what
// field-critical data this device has offline. Honest by construction: bundled data (symbols, Gefahrgut) is always ready;
// runtime-cached data (map tiles, plans, Leitungen) is PROBED against the SW Cache so we
// never claim "bereit" for something that isn't actually stored; network-only data
// (Wetter, Adresssuche) is labelled "nur online" so it's clear it WON'T be
// there at 3am offline. The "Alles laden" action warms everything that can be cached.
type ReadyState = 'ready' | 'online' | 'missing' | 'unknown'

const READY_META: Record<ReadyState, { dot: string; cls: string }> = {
  ready: { dot: '●', cls: 'ready' },     // stored offline — works with no signal
  online: { dot: '◐', cls: 'online' },   // works now, but only while online
  missing: { dot: '○', cls: 'missing' }, // not available
  unknown: { dot: '·', cls: 'unknown' }, // still probing
}

/** One line of the list. `sub` = a part of the row above (one plan PDF under «Pläne»);
 *  `noteState` colours the note apart from the dot – a plan the server lacks is ○, but its
 *  «Verwaltung melden» is a call to act, so amber. */
function ReadyRow({ label, state, note, noteState = state, sub }: {
  label: string; state: ReadyState; note: string; noteState?: ReadyState; sub?: boolean
}) {
  const m = READY_META[state]
  return (
    <div className={sub ? 'or-row or-sub' : 'or-row'}>
      <span className={`or-dot or-${m.cls}`} aria-hidden>{m.dot}</span>
      <span className="or-label">{label}</span>
      <span className={`or-note or-${READY_META[noteState].cls}`}>{note}</span>
    </div>
  )
}

/** A plan PDF of the Objekt as the sheet lists it (workspace/useOfflinePrefetch): its URL, its
 *  name, and whether the last download got a 404 for it – then no retry helps, the station's
 *  Verwaltung has to put it back (mock pick kpf-07 C, 13.12.2026). */
export interface OfflinePlan { url: string; name: string; gone: boolean }

function fmtAgo(ms: number | null): string {
  const o = appConfig.copy.offline
  if (ms == null) return o.agoNever
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return o.agoJustNow
  const min = Math.round(s / 60)
  if (min < 60) return fillTemplate(o.agoMin, { n: min })
  const h = Math.round(min / 60)
  return fillTemplate(o.agoHour, { n: h })
}

/** How many of a set of URLs the device holds. */
type Coverage = { cached: number; total: number }
/** A row that is not whole: nothing, or only part (a partial set used to pass as «ok»). */
const short = (s: ReadyState): boolean => s === 'missing' || s === 'online'

export function OfflineReadiness({
  probeUrls, symbolsReady, objectLabel,
  weatherOk, weatherError, personnelCount, syncStatus, lastSyncedAt,
  onLoadAll, onCancel, loading, progress,
}: {
  /** URLs probed against the SW Cache for real offline presence. tiles = the incident-centre
   *  tile across all base subdomains (any hit = cached); references = every vector/raster layer. */
  probeUrls: { tiles: string[]; plans: OfflinePlan[]; references: string[] }
  symbolsReady: boolean
  objectLabel: string | null
  weatherOk: boolean
  weatherError: boolean
  personnelCount: number
  syncStatus: SyncStatus
  lastSyncedAt: number | null
  /** warm everything cacheable (tiles, plans, symbols, geojson) + refresh the roster; true when
   *  every fetchable part came back (workspace/useOfflinePrefetch · downloadOffline) */
  onLoadAll: () => Promise<boolean>
  /** abort a running download — what is already stored stays stored, the button returns */
  onCancel: () => void
  loading: boolean
  progress: { done: number; total: number } | null
}) {
  // A browser TAB is not an offline state worth diagnosing: iOS evicts caches after days
  // without use, and the tab has to still exist at the next Einsatz. Probing it and printing
  // «bereit» is exactly the stale reassurance this sheet exists to remove — so outside the
  // installed app it says what is missing and how to fix it, and nothing else.
  const browserOnly = !isStandalone()
  // A finished «Alles laden» used to just vanish: the bar hit 100 % and the button was back, with
  // nothing saying it worked. For a moment the bar's place speaks the sync-glyph vocabulary
  // instead — closed ring, tick, «bereit» — before the button returns. The rows above stay the
  // authority on WHAT is ready (a partial download also toasts its own warning); this only closes
  // the gesture, and only while the rows say everything is there (Sol r1 S1 on kp-front-9: a PDF
  // that answered 404 flashed «bereit»). Not persisted: reopening the sheet later shows the rows.
  // …and only after THIS sheet's «Alles laden» came back whole – not a cancel, not «Teilweise
  // geladen» over a tile the rows do not probe, not a later self-warm (Sol r2 S2, r3 S1 on
  // kp-front-9). Holds the time of that load; 0 = no tick.
  const [loadedAt, setLoadedAt] = useState(0)
  const justLoaded = loadedAt > 0
  const loadAll = () => { setLoadedAt(0); void onLoadAll().then((whole) => { if (whole) setLoadedAt(Date.now()) }, () => {}) }
  useEffect(() => {
    if (!loadedAt) return
    const t = setTimeout(() => setLoadedAt(0), 2500)
    return () => clearTimeout(t)
  }, [loadedAt])

  // Probe the Cache Storage for the runtime-cached resources (tiles/plans/geojson). undefined
  // while probing → 'unknown'; re-run after a load via the nonce so the rows update live.
  // `plan` per PDF URL: the sub-rows read each, the «Pläne» row their sum. By URL, not position –
  // a changed plan list must not borrow another PDF's hit until its own probe is back (Sol r1 S2)
  const [probe, setProbe] = useState<{ tile?: boolean; plan?: Record<string, boolean | undefined>; geo?: Coverage }>({})
  const referenceKey = probeUrls.references.join(',')
  const planKey = probeUrls.plans.map((p) => p.url).join(',')
  useEffect(() => {
    if (browserOnly) return // no readiness list is rendered there — don't probe for it
    let alive = true
    // ⚠️ Map and raster tiles live in the worker's IndexedDB tile store (public/sw-tile-store.js),
    // not in Cache Storage (hunt 24.11.2026, offline-sync F5 / karte F10: a downloaded map read
    // «nicht geladen»). The store first, Cache Storage (plans, Ebenen, legacy tile caches) after.
    // …and the store once more after a Cache Storage miss: the worker migrates legacy tiles out of
    // Cache Storage, and a tile in flight between the two is in neither for a moment
    const has = async (url: string | null): Promise<boolean | undefined> => {
      if (!url) return undefined
      if (await hasTile(url).catch(() => false)) return true
      if (typeof caches === 'undefined') return undefined
      try { if (await caches.match(url)) return true } catch { return undefined }
      return hasTile(url).catch(() => false)
    }
    void (async () => {
      const coverage = async (urls: string[]): Promise<Coverage | undefined> => {
        if (!urls.length) return undefined
        const hits = await Promise.all(urls.map((u) => has(u)))
        return { cached: hits.filter(Boolean).length, total: urls.length }
      }
      const [tileHits, planHits, geo] = await Promise.all([
        Promise.all(probeUrls.tiles.map((u) => has(u))),
        Promise.all(probeUrls.plans.map((p) => has(p.url))),
        coverage(probeUrls.references),
      ])
      const tile = probeUrls.tiles.length ? tileHits.some(Boolean) : undefined
      const plan = Object.fromEntries(probeUrls.plans.map((p, i) => [p.url, planHits[i]]))
      if (alive) setProbe({ tile, plan, geo })
    })()
    return () => { alive = false }
    // …and again when «Alles laden» resolves and when its tick ends: the worker writes a PDF to
    // Cache Storage after the fetch answered, so the probe at the end of the bar can miss the last one
  }, [probeUrls.tiles.join(','), planKey, referenceKey, loading, progress?.done, loadedAt])

  // The catalogue can contain large footprints. Probe it once per download, outside tile progress.
  const [addressNote, setAddressNote] = useState<string | null>()
  const [objectsHeld, setObjectsHeld] = useState<boolean>()
  useEffect(() => {
    if (browserOnly || loading) return
    let active = true
    void storedAddresses().then(register => {
      const copy = appConfig.copy.karte.device
      if (active) setAddressNote(register?.rows.length ? [
        fillTemplate(copy.addressCount, { n: register.rows.length }),
        fillTemplate(copy.catalogueStand, { d: fmtDay(register.generatedAt) }),
      ].join(' · ') : null)
    })
    void storedStationObjects().then(catalogue => { if (active) setObjectsHeld(!!catalogue?.objects.length) })
    return () => { active = false }
  }, [browserOnly, loading])

  // Free space is itself a readiness fact, and the one nothing used to report: a full device
  // caches NOTHING for offline no matter how green every other row is. Re-probed after a load so
  // the figure reflects what «Alles laden» just consumed.
  const [space, setSpace] = useState<{ free: number } | null | undefined>(undefined)
  useEffect(() => {
    if (browserOnly) return
    let alive = true
    void estimateStorage().then((b) => { if (alive) setSpace(b) })
    return () => { alive = false }
  }, [loading, progress?.done])
  // Subscribed, not read once at render: a write can be refused WHILE this sheet is open (the
  // «Alles laden» button is right here), and a readiness sheet that keeps claiming "bereit" after
  // storage gave out would be the very kind of stale reassurance this whole change removes.
  const [degraded, setDegraded] = useState(isStorageDegraded)
  useEffect(() => onStorageDegraded(setDegraded), [])

  const o = appConfig.copy.offline
  const probed = (v: boolean | undefined, readyNote: string): { s: ReadyState; n: string } =>
    v === undefined ? { s: 'unknown', n: o.checking } : v ? { s: 'ready', n: readyNote } : { s: 'missing', n: o.notLoaded }

  const objectSearch = probed(objectsHeld, o.objectSearchReady)
  const tile = probed(probe.tile, o.ready)
  /** all cached → bereit, some → "X/N geladen", none → nicht geladen */
  const covered = (c: Coverage | undefined): { s: ReadyState; n: string } =>
    c === undefined ? { s: 'unknown', n: o.checking }
      : c.cached === 0 ? { s: 'missing', n: o.notLoaded }
        : c.cached >= c.total ? { s: 'ready', n: fillTemplate(o.geoAllReady, { n: c.total }) }
          : { s: 'online', n: fillTemplate(o.geoSome, { cached: c.cached, total: c.total }) }
  // every plan PDF of the Objekt (Astra hunt kp-front-9: the first one stood for all of them)
  const planCount = probeUrls.plans.length
  // the hits of THIS list – none yet while a probe of the current URLs is out
  const probedPlans = probe.plan
  const planHits = probedPlans && probeUrls.plans.every((p) => p.url in probedPlans)
    ? probeUrls.plans.map((p) => probedPlans[p.url]) : undefined
  const plan = planCount === 0 ? { s: 'missing' as ReadyState, n: o.noObject }
    : covered(planHits && { cached: planHits.filter(Boolean).length, total: planCount })
  /** one plan PDF's line: «bereit», «nicht auf dem Server – Verwaltung melden» (a 404 – no retry
   *  fixes it), else «nicht geladen» */
  const planLine = (p: OfflinePlan, hit: boolean | undefined): { s: ReadyState; n: string; tone?: ReadyState } =>
    hit ? { s: 'ready', n: o.ready }
      // the server's 404 is known without the cache: a lookup that failed must not hide it
      : p.gone ? { s: 'missing', n: o.planGone, tone: 'online' }
        : hit === undefined ? { s: 'unknown', n: o.checking } : { s: 'missing', n: o.notLoaded }
  // every Leitungs/Hydranten layer
  const geo = probeUrls.references.length === 0 ? { s: 'missing' as ReadyState, n: o.noLayer } : covered(probe.geo)
  // the Einstellungen' summary (panels/deviceState): no map stored, or storage refusing writes =
  // nothing offline, the operator is needed; a browser tab, a plan or a layer missing is a hint
  const overall = browserOnly ? 'warn'
    : degraded || tile.s === 'missing' ? 'red'
      : tile.s === 'unknown' ? null
        : (planCount > 0 && short(plan.s)) || (probeUrls.references.length > 0 && short(geo.s)) ? 'warn' : 'ok'
  useReportOfflineState(overall)

  const syncMark = syncStatus === 'synced'
    ? <Icon id="check" />
    : syncStatus === 'error' || syncStatus === 'storage' ? <Icon id="warn" /> : <span className="ip-status-dot" />
  const syncText = syncStatus === 'synced'
    ? fillTemplate(o.syncedAgo, { ago: fmtAgo(lastSyncedAt) })
    : syncStatus === 'offline'
      ? o.offline
      : syncStatus === 'pending'
        ? o.pending
        : syncStatus === 'storage'
          ? o.storageFull // must NOT fall through to o.error: nothing failed to sync, the DEVICE is full
          : o.error

  // The sync line stays in BOTH states: it answers «sind meine Einträge weg?», which is a
  // live question in a browser tab too.
  // ⚠️ No «Jetzt synchronisieren» button here any more (dropped 05.09.): sync already runs on
  // its own — on reconnect and on every mutation — so the button never did anything the operator
  // could observe beyond what this line already reports, and a control with no felt effect is
  // worse than no control (3am tenet: recognition, not a lever that looks like it should do
  // something). If a real manual-resync need shows up, it is a fresh control, not this one back.
  const syncRow = (
    <div className={`or-stand or-sync-${syncStatus}`}>
      {syncMark}<span>{syncText}</span>
    </div>
  )

  if (browserOnly) {
    const canInstall = installOffered(getInstallPlatform())
    return (
      <div className="or-sheet">
        {syncRow}
        <div className="or-browser">
          <Icon id="info" />
          <div>
            <p className="or-browser-t">{o.browserTitle}</p>
            <p className="or-browser-b">{o.browserBody}</p>
            {!canInstall && <p className="or-browser-b">{o.browserNoInstall}</p>}
          </div>
        </div>
        {/* The steps stand here rather than behind a button into a second modal — this sheet
            is already the answer to "how do I get offline", and four lines do not deserve
            their own screen.
            «Alles für offline laden» is deliberately NOT offered: the card directly above
            says offline needs the installed app, and a download button under that sentence
            contradicts it. It still runs in the installed sheet, where the claim holds. */}
        {canInstall && <div className="or-install"><InstallSteps lead={false} /></div>}
      </div>
    )
  }

  return (
    <div className="or-sheet">
      {syncRow}

      <div className="or-list">
        <ReadyRow label={o.rowSymbols} state={symbolsReady ? 'ready' : 'unknown'} note={symbolsReady ? o.ready : o.loading} />
        <ReadyRow label={o.rowHazmat} state="ready" note={o.ready} />
        <ReadyRow label={`${o.rowMap}${probeUrls.tiles.length ? '' : ` (${o.noLayer})`}`} state={probeUrls.tiles.length ? tile.s : 'unknown'} note={tile.n} />
        <ReadyRow label={planCount > 0 ? `${o.rowPlans} · ${objectLabel ?? `${planCount}`}` : o.rowPlans} state={plan.s} note={plan.n} />
        {probeUrls.plans.map((p, i) => {
          const l = planLine(p, planHits?.[i])
          return <ReadyRow key={p.url} sub label={p.name} state={l.s} note={l.n} noteState={l.tone} />
        })}
        <ReadyRow label={o.rowLeitung} state={geo.s} note={geo.n} />
        <ReadyRow label={o.rowWeather} state={weatherError ? 'missing' : weatherOk ? 'online' : 'unknown'} note={weatherError ? o.weatherUnreachable : weatherOk ? o.onlineOnly : o.loading} />
        <ReadyRow label={o.rowPersonnel} state={personnelCount > 0 ? 'ready' : 'missing'} note={personnelCount > 0 ? fillTemplate(o.personnelCount, { n: personnelCount }) : o.notLoaded} />
        <ReadyRow label={o.rowObjectSearch} state={objectSearch.s} note={objectSearch.n} />
        <ReadyRow label={appConfig.copy.karte.device.address} state={addressNote ? 'ready' : addressNote === null ? 'online' : 'unknown'}
          note={addressNote ?? (addressNote === null ? o.onlineOnly : o.checking)} />
        {/* Device storage: 'missing' whenever a write has actually been refused — that outranks
            a healthy-looking free figure, since it's the observed fact rather than an estimate. */}
        <ReadyRow
          label={o.rowStorage}
          state={degraded ? 'missing' : space === undefined ? 'unknown' : space === null ? 'online' : 'ready'}
          note={degraded
            ? o.storageFullShort
            : space === undefined ? o.checking
              : space === null ? o.storageUnknown
                : fillTemplate(o.storageFree, { size: fmtFileSize(space.free) })}
        />
      </div>

      {loading ? (
        <div className="or-prog" role="progressbar"
          aria-valuemin={0} aria-valuemax={progress?.total ?? 0} aria-valuenow={progress?.done ?? 0}>
          <div className="or-prog-track">
            <div className="or-prog-fill" style={{ width: `${progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
          </div>
          <div className="or-prog-meta">
            <span><ShellLoader /> {o.loadingForOffline}</span>
            <span className="or-prog-end">
              <span className="or-prog-pct">{progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0} %</span>
              {/* the download had no way out until 02.09.: three workers on a dead WLAN ran until
                  their timeouts, and the button under them was gone for the duration */}
              <button type="button" className="ip-btn or-prog-cancel" onClick={onCancel}>{o.cancel}</button>
            </span>
          </div>
        </div>
      ) : justLoaded && overall === 'ok' ? (
        <div className="or-done" role="status">
          <SyncGlyph done label={o.ready} />
          <span>{o.ready}</span>
        </div>
      ) : (
        <button className="or-load" onClick={loadAll}>
          <Icon id="map" /> {o.loadAll}
        </button>
      )}
      <p className="or-foot">
        {o.foot}
      </p>
    </div>
  )
}
