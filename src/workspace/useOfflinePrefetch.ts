// The Offline-Vorbereitung of one Einsatz: the box around it, the download that warms the map,
// plans and Ebenen into the service-worker cache (by hand, and once by itself ~30 s after the
// open), and the URLs the Offline-Bereitschaft sheet probes. Split out of IncidentWorkspace
// (E1, 09.10.2026) unchanged; `online` rides along because the map's Ebenen read it with the box.

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { MapRef } from 'react-map-gl/maplibre'
import { appConfig } from '../config/appConfig'
import { offlineRadiusM as stationOfflineRadiusM } from '../lib/deploymentConfig'
import { LABEL_WARM_BYTES, labelTileUrls, labelWarmUrls } from '../lib/basemapLabels'
import { layerWarmUrl } from '../lib/compactReference'
import { fillTemplate, fmtFileSize } from '../lib/format'
import { isStorageDegraded } from '../lib/idb'
import { isNativeApp } from '../lib/nativePlatform'
import { isStandalone } from '../lib/installPrompt'
import { OFFLINE_RASTER_MAX_ZOOM, bulkFetchAllowed, offlineMaxZoom, fillTileTemplate, offlineBase, predownloadArea, tileRequestUrl, tilesForBounds } from '../lib/offlineTiles'
import { useNightTheme } from '../lib/useNightTheme'
import { WARM_BYTES, estimateStorage, fittedTileCap, prefetchFit, tileBytesFor } from '../lib/storageBudget'
import { confirmDialog, toast } from '../lib/ui'
import { useOnline } from '../lib/useOnline'
import { M_PER_DEG_EQUATOR, mPerDegLng } from '../lib/metresPerDegree'
import { moduleCatalogue } from '../lib/planOrder'
import type { OfflinePlan } from '../components/panels/OfflineReadiness'
import type { LayerDef, LngLat, PlanDocument } from '../types'
import type { IncidentPlanBinding } from '../lib/incidentPlanBindings'
import { referenceUrl } from '../lib/incidents'

export interface OfflinePrefetchInputs {
  incidentId: string
  center: LngLat
  mapRef: RefObject<MapRef | null>
  layers: LayerDef[]
  /** the rail's plan sheets as the Einsatz opens them – a bound sheet on its pinned `?v=` revision
   *  (lib/useObjectPlans · resolvedPlanDocs) */
  planDocs: PlanDocument[]
  /** the floor pack the Gebäude stack shows (lib/buildingPackBinding · stackPackBinding): its
   *  module can be hidden from the rail, or belong to an object picked before */
  packBinding: IncidentPlanBinding | null
}

/** The tiles the map draws for `base` right now – its dark variant at night, as MapLayers swaps
 *  it (hunt 24.11.2026, karte F8: the download warmed the daylight style at night). */
function activeBaseTiles(base: LayerDef | undefined, night: boolean): string[] | undefined {
  return night && base?.nightTiles?.length ? base.nightTiles : base?.tiles
}

/** The plan PDFs the Einsatz opens, each once, with the name the readiness sheet gives it: the
 *  URLs the rail and the Gebäude stack ask for, not the object catalogue's current ones (a plan
 *  replaced after the Einsatz pinned it would be warmed in the wrong revision). A sheet is named
 *  by itself («Modul 2/3 · Zugang & Objekt»), the floor pack by the station's module of its key
 *  (mock pick kpf-07 C). The download and the check (whose plan list the count reads) use this
 *  one list (Sol r1 S5 on kp-front-9). */
export function offlinePlans(docs: readonly PlanDocument[], pack: IncidentPlanBinding | null): { url: string; name: string }[] {
  const label = (code: string, title?: string | null) => (title && title !== code ? `${code} · ${title}` : code)
  const named = new Map<string, string>()
  for (const d of docs) if (d.imageUrl && !named.has(d.imageUrl)) named.set(d.imageUrl, label(d.code, d.title))
  if (pack) {
    const url = referenceUrl(pack.datasetId, pack.planVersion)
    const mod = moduleCatalogue().find((m) => m.id === pack.planId)
    if (!named.has(url)) named.set(url, mod?.code ? label(mod.code, mod.title) : pack.title || pack.planId)
  }
  return [...named].map(([url, name]) => ({ url, name }))
}

export function useOfflinePrefetch({ incidentId, center, mapRef, layers, planDocs, packBinding }: OfflinePrefetchInputs) {
  const night = useNightTheme()
  const namedPlans = useMemo(() => offlinePlans(planDocs, packBinding), [planDocs, packBinding])
  const plans = useMemo(() => namedPlans.map((p) => p.url), [namedPlans])
  // PWA: pre-download the current map area + plans/symbols/geodata so the base map and
  // reference data render offline at the scene (delivers the `offline`/`cachedTiles` promise).
  // One box around the incident (the STATION's radius, `map.offlineRadiusM`, default 1200 m –
  // a device setting until 13.11.2026, PLACE.7; a device's old stored radius is ignored) — caches the map AND crops the region-wide
  // Leitungskataster GeoJSON to the scene via a `bbox` query the backend honours. A FIXED box
  // (not unioned with the viewport) keeps the tile count predictable on a memory-tight iPad.
  const offlineRadiusM = stationOfflineRadiusM()
  const incidentBounds = useMemo(() => {
    const [clng, clat] = center
    const dLat = offlineRadiusM / M_PER_DEG_EQUATOR
    const dLng = offlineRadiusM / mPerDegLng(clat)
    return { west: clng - dLng, south: clat - dLat, east: clng + dLng, north: clat + dLat }
  }, [center, offlineRadiusM])
  const geoBbox = useMemo(
    () => `bbox=${incidentBounds.west.toFixed(5)},${incidentBounds.south.toFixed(5)},${incidentBounds.east.toFixed(5)},${incidentBounds.north.toFixed(5)}`,
    [incidentBounds],
  )
  // append the incident bbox to a reference/geo: URL so render + offline cache pull the SAME
  // cropped slice (non-geo URLs pass through unchanged).
  const withGeoBbox = useCallback(
    (url: string) => (!isNativeApp() && url.includes('/api/reference/geo:') ? `${url}${url.includes('?') ? '&' : '?'}${geoBbox}` : url),
    [geoBbox],
  )
  // Online: render the FULL region-wide geodata (e.g. all PV-Anlagen across town), not just the
  // incident box — an operator zooming out expects to see the whole town. Offline: fall back to
  // the cropped `bbox` slice, which is exactly what `downloadOffline` warmed into the SW cache.
  const online = useOnline()

  const [offlineProgress, setOfflineProgress] = useState<{ done: number; total: number } | null>(null)
  // the plan PDFs the last download found missing on the server (404) – the sheet names them
  // «nicht auf dem Server» (offlineTiles · gone); kept until the next download answers
  const [gonePlans, setGonePlans] = useState<ReadonlySet<string>>(() => new Set())
  // The running download's controller. Aborting stops the tile workers (offlineTiles · signal);
  // `cancelOffline` is what the sheet's «Abbrechen» will call, and the unmount effect below
  // calls it so an Einsatz switch does not leave three workers pulling tiles for a map nobody
  // is looking at.
  const offlineAbort = useRef<AbortController | null>(null)
  const cancelOffline = useCallback(() => { offlineAbort.current?.abort() }, [])
  useEffect(() => cancelOffline, [cancelOffline])
  // `quiet` = the automatic self-warm (Offline-Vorbereitung, see the effect below): no dialogs,
  // no toasts — the Offline-Bereitschaft sheet is where the resulting truth is read. A tight
  // storage budget silently takes the reduced download instead of asking; the manual button
  // remains the place where that trade is offered as a question.
  /** Resolves true when everything fetchable came back (no retryable failure), else false. */
  const downloadOffline = useCallback(async ({ quiet = false } = {}): Promise<boolean> => {
    const map = mapRef.current?.getMap()
    if (!map) return false
    const base = offlineBase(layers)
    const templates = activeBaseTiles(base, night)
    if (!templates?.length || !templates.every(bulkFetchAllowed)) return false
    // Keep the native tablet's other bases and night variant available after losing signal.
    // The web app warms its selected base and station overlays within the incident budget.
    const native = isNativeApp()
    const extras = native
      ? layers.filter(l => l.base).flatMap(l => [l.tiles, l.nightTiles])
      : layers.filter(l => !l.base).map(l => l.tiles)
    const rasterOverlays = extras.filter((group): group is string[] =>
      !!group?.length && (!native || (group !== templates && group.every(bulkFetchAllowed))))
    const bounds = incidentBounds
    // warm: the Einsatz's plan PDFs (pinned revisions) and the geojson overlays cropped to the
    // box. NOT the symbol library — it is a bundled asset (Workbox precaches every .json in the
    // build) and the app stopped reading the backend's copy of it entirely (lib/useSymbols · 01.09.).
    // A layer this device already holds whole is asked for whole: nothing comes while it is unchanged.
    // …and the street names over an unlabelled base: a handful of z14 vector tiles + the glyphs
    const labels = base?.labels || (native && layers.some(l => l.base && l.labels))
    const labelUrls = labels ? labelWarmUrls(bounds) : []
    const warmUrls = [
      ...plans,
      ...await Promise.all(layers.flatMap((l) => (l.geojson ? [layerWarmUrl(l.geojson, withGeoBbox(l.geojson))] : []))),
      ...labelUrls,
    ]
    // Pre-flight: everything cached for offline shares ONE origin quota, so a download into a
    // nearly-full bucket used to succeed at the expense of whatever wrote next — the incident
    // record. Predict the cost and, when it won't fit, offer the reduced download instead of
    // silently starting a doomed one. An unknown budget is never treated as a full one.
    const HARD_CAP = 1200
    const coverageTileCount = Math.min(tilesForBounds(bounds, 14, OFFLINE_RASTER_MAX_ZOOM).length, HARD_CAP)
    // a vector base (the phone apps) is a handful of z14 tiles beside the pictures: not counted
    const pictures = [templates, ...rasterOverlays].filter((t) => offlineMaxZoom(t) === OFFLINE_RASTER_MAX_ZOOM)
    const rasterSourceCount = pictures.length || 1
    const tileCount = coverageTileCount * rasterSourceCount
    // a retina base costs ~3× per tile (lib/storageBudget · tileBytesFor): the mean over the stack
    // priced as fetched: a `{ratio}` template is the @2x tile on a retina screen (offlineTiles)
    const asFetched = (t: string[]) => t.map((u) => fillTileTemplate(u, 0, 0, 0, window.devicePixelRatio))
    const bytesPerTile = pictures.reduce((sum, t) => sum + tileBytesFor(asFetched(t)), 0) / rasterSourceCount
    const extraBytes = (warmUrls.length - labelUrls.length) * WARM_BYTES + labelUrls.length * LABEL_WARM_BYTES
    const budget = await estimateStorage()
    const fit = prefetchFit(budget, tileCount, extraBytes, bytesPerTile)
    let cap = HARD_CAP
    if (!fit.fits && budget) {
      const co = appConfig.copy.offline
      const reducedTotal = fittedTileCap(budget, HARD_CAP * rasterSourceCount, extraBytes, bytesPerTile)
      const reduced = Math.floor(reducedTotal / rasterSourceCount)
      if (reduced === 0) {
        // not even the plans fit — nothing useful to offer but the honest refusal
        if (!quiet) toast(fillTemplate(co.dlNoSpace, { free: fmtFileSize(budget.free) }), { icon: 'map', tone: 'fail' })
        return false
      }
      if (!quiet) {
        const ok = await confirmDialog({
          title: co.dlTightTitle,
          message: fillTemplate(co.dlTightMsg, {
            need: fmtFileSize(fit.needBytes), free: fmtFileSize(budget.free), pct: String(Math.round((reduced / coverageTileCount) * 100)),
          }),
          confirmLabel: co.dlTightConfirm,
          cancelLabel: appConfig.copy.cancel,
        })
        if (!ok) return false
      }
      cap = reduced
    }
    setOfflineProgress({ done: 0, total: 1 })
    // one run at a time: a new one (the night style coming on mid-download) replaces the old
    offlineAbort.current?.abort()
    const ctrl = new AbortController()
    offlineAbort.current = ctrl
    // throttle progress to whole-percent changes so we don't re-render this (huge) component
    // ~750× during the download — a real contributor to memory/CPU pressure on the device.
    let lastPct = -1
    try {
      const res = await predownloadArea({
        templates,
        overlayTemplates: rasterOverlays,
        bounds,
        minZoom: 14,
        // z17 (building-level), not 18: z18 ~4× the tiles and OOMs an iPad mid-download
        maxZoom: OFFLINE_RASTER_MAX_ZOOM,
        cap,
        warmUrls,
        edgeUrls: labels ? labelTileUrls(bounds) : [],
        signal: ctrl.signal,
        onProgress: (done, total) => {
          const pct = total ? Math.floor((done / total) * 100) : 0
          if (pct !== lastPct && offlineAbort.current === ctrl) { lastPct = pct; setOfflineProgress({ done, total }) }
        },
      })
      // ⚠️ FOUR OUTCOMES, FOUR MESSAGES — not one message with different numbers. The bar
      // reaches 100 % whatever happens (it counts attempts finished, and it has to, or a dead
      // host would hang it for ever), so «fertig» said nothing about «geklappt»: tapped in the
      // Magazin on dead WLAN this toasted a green «Karte offline verfügbar (0 Kacheln)», and the
      // one figure that contradicted it stood in a bracket nobody reads at 03:10. Green is now
      // earned: it needs every FETCHABLE tile AND every plan/Ebene to have come back — a tile's
      // 404 is not a miss (the tile does not exist at a layer's edge; «Weiterladen» could never
      // fill it, so counting it kept «Teilweise geladen» on screen for ever). Network/5xx
      // failures and a plan or Ebene that answers 404 make the download partial. And all-404 with zero hits is its own
      // sentence: the source has no coverage here (or the Kachel-URL is wrong) — «kein Netz»
      // would mis-describe a host that answered every single request.
      setGonePlans(new Set(res.gone))
      const co = appConfig.copy.offline
      const got = res.fetched + res.warmFetched
      const retry = { label: co.dlRetry, onClick: () => { void downloadOfflineRef.current() } }
      const complete = res.failed === 0
      if (quiet) return complete // self-warm: the Offline-Bereitschaft sheet reports the resulting truth
      // a 404 first: a host that answered is no «kein Netz», even when a plan PDF 404'd as well
      // (CodeRabbit on #999) – without a network nothing answers at all
      if (got === 0 && res.notFound > 0) {
        // no retry offer: every request was answered, retrying returns the same 404s
        toast(co.dlNoCoverage, { icon: 'map', tone: 'fail' })
      } else if (got === 0 && res.failed > 0) {
        toast(co.dlNone, { icon: 'map', tone: 'fail', action: retry })
      } else if (res.failed > 0) {
        // capped AND partial: keep saying «Ausschnitt begrenzt», or «Weiterladen» promises
        // tiles the cap will exclude again
        toast(fillTemplate(res.capped ? co.dlPartialCapped : co.dlPartial, { n: got, total: got + res.failed }), { icon: 'map', tone: 'warn', action: { ...retry, label: co.dlContinue } })
      }
      // a full load says nothing here: the sheet's own ✓ «bereit» shows it (panels/OfflineReadiness)
      return complete
    } catch {
      // a cancel is not a failure: the operator (or the unmount) asked for it, nothing to report
      if (!quiet && !ctrl.signal.aborted) toast(appConfig.copy.offline.dlFailed, { icon: 'map', tone: 'fail' })
      return false
    } finally {
      if (offlineAbort.current === ctrl) {
        offlineAbort.current = null
        setOfflineProgress(null)
      }
    }
  }, [layers, plans, incidentBounds, withGeoBbox, mapRef, night])
  // «Weiterladen» / «Nochmals» re-runs the same download. Through a ref because the action rides
  // on a toast that outlives the render it was made in, and the callback cannot name itself.
  const downloadOfflineRef = useRef(downloadOffline)
  useEffect(() => { downloadOfflineRef.current = downloadOffline }, [downloadOffline])
  // ── Offline-Vorbereitung: the device prepares ITSELF (28.08. field feedback) ──
  // The button relied on someone remembering it before losing coverage. Now, ~30 s after an
  // Einsatz is open (long enough for the map, plans and layer list to have settled), the same
  // download runs quietly — installed app only, exactly like the sheet's own reasoning: a
  // browser tab's cache is evicted too readily to call it «bereit». Re-armed when what there is
  // to warm changes (another Objekt's plans or revision, a new Leitungs-Ebene), so a plan
  // attached mid-incident still gets pulled; the signature keeps one warm per state, not one per minute.
  // Always on in the installed app since 13.11.2026 (the «Offline-Vorbereitung» switch went,
  // owner pick PLACE.7); the button in the Offline-Bereitschaft sheet stays.
  // …and re-armed when the station changes the offline radius (29.08.): the readiness probe
  // measures against the CURRENT bbox, so a warm run for the old radius would keep reporting
  // «nicht geladen» forever. Centre and raster-reference ids are explicit too: a corrected
  // Einsatz location or newly configured WMS/WMTS layer owes the device another warm pass.
  // …and the tiles the map shows (its dark variant at night): only a style that asks for other
  // tiles owes another pass
  const warmBase = activeBaseTiles(offlineBase(layers), night)?.join(' ') ?? ''
  const offlineWarmSig = `${incidentId}|${warmBase}|${center.join(',')}|${offlineRadiusM}|${[...plans].sort().join(',')}|${layers.filter((l) => l.geojson || (!l.base && l.tiles?.length)).map((l) => l.id).join(',')}`
  const offlineWarmed = useRef('')
  useEffect(() => {
    if (!isStandalone()) return
    if (offlineWarmed.current === offlineWarmSig) return
    const t = setTimeout(() => {
      if (!navigator.onLine || isStorageDegraded()) return // this round stays owed — the ref is only stamped on a start
      offlineWarmed.current = offlineWarmSig
      // a pass cut short (the link dropped mid-way) stays owed: the next reconnect re-arms it
      void downloadOfflineRef.current({ quiet: true }).then((complete) => {
        if (!complete && offlineWarmed.current === offlineWarmSig) offlineWarmed.current = ''
      })
    }, 30_000)
    return () => clearTimeout(t)
  }, [offlineWarmSig, online]) // a warm owed while offline re-arms when the link is back
  // Offline-readiness: the representative URLs the readiness sheet probes against the SW
  // Cache to report REAL offline presence (not a guess) for the runtime-cached resources.
  const offlineProbeUrls = useMemo(() => {
    const base = offlineBase(layers)
    const tpls = activeBaseTiles(base, night) ?? []
    // The incident-centre tile under the URL MapLibre requests (offlineTiles · tileRequestUrl) –
    // the only one the worker serves; a copy under another host is no offline map.
    let tiles: string[] = []
    if (tpls.length) {
      const z = Math.min(16, offlineMaxZoom(tpls))
      const [lng, lat] = center
      const x = Math.floor(((lng + 180) / 360) * 2 ** z)
      const r = (lat * Math.PI) / 180
      const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z)
      tiles = [tileRequestUrl(tpls, z, x, y)]
    }
    const z = 16
    const [lng, lat] = center
    const x = Math.floor(((lng + 180) / 360) * 2 ** z)
    const r = (lat * Math.PI) / 180
    const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z)
    return {
      tiles,
      // EVERY plan PDF the download warms, not a sample (Astra hunt kp-front-9): one list for
      // the download and the check, so a missing second module cannot read «bereit». Each with
      // its name and whether the server lacks it (mock pick kpf-07 C, 13.12.2026)
      plans: namedPlans.map((p): OfflinePlan => ({ ...p, gone: gonePlans.has(p.url) })),
      // Every vector and raster reference layer. Raster layers use one representative centre
      // tile; vector layers use the incident crop, for which the whole layer stands in (compactReference · heldLayerFile).
      references: [
        ...layers.filter((l) => l.geojson).map((l) => withGeoBbox(l.geojson as string)),
        ...layers.filter((l) => !isNativeApp() && !l.base && l.tiles?.length).map((l) => {
          const templates = l.tiles as string[]
          return tileRequestUrl(templates, z, x, y)
        }),
      ],
    }
  }, [layers, center, namedPlans, gonePlans, withGeoBbox, night])
  return { incidentBounds, withGeoBbox, online, offlineProgress, cancelOffline, downloadOffline, offlineProbeUrls }
}
