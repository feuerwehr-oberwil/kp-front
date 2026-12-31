import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { planDocuments } from '../data/demoIncident'
import { objectsNearIncidentResilient, storedObjectsNear, storedObject, keepObject, getObjectResilient, referenceUrl, type IncidentMeta, type ObjectWithPlans, type ReferenceDataset } from './incidents'
import { buildingWhere } from './api/building'
import { onReachable } from './connectivity'
import { stackPackBinding } from './buildingPackBinding'
import { isOtherBuildingSheet, objectPlanGeorefKey, sheetSlot, type ShownBuilding } from './sheetHome'
import { fillTemplate } from './format'
import { getApprovedPlanAlignments } from './api/reference'
import { addPlanBindings, fillBindingFloors, floorsOf, incidentGeorefKey, inheritPlanBinding, type IncidentPlanBinding } from './incidentPlanBindings'
import { georefForPlan, loadStationPlanScales, stationPlanScalesLoaded, subscribeStationPlanScales } from './stationPlanScale'
import { appConfig } from '../config/appConfig'
import { modulesFromConfig, moduleViewer, moduleHiddenWithGebaeude, nearbyObjectWarnM } from './deploymentConfig'
import { comparePlanModules, moduleCatalogue, sortPlanModuleIds } from './planOrder'
import { namedSurface, planLabel } from './navRail'
import { recordKey } from './undoKeys'
import { georefDispatch } from './georefMode'
import type { UndoTimeline } from './undoTimeline'
import type { BuildingDoc, LngLat, PlanDocument } from '../types'

/**
 * Is this plan surface a SELECTION surface rather than a drawing surface?
 *
 * «Umrisse» (the live OSM outline sheet) exists for exactly one act: pick the building that
 * becomes the Gebäude floor-stack. Everything drawn there would be an annotation on a backdrop
 * nobody works on, so the surface carries no drawing apparatus at all — no tool rail, no armable
 * tool, no dock (Whiteboard · selectOnly).
 *
 * Keyed on `osm`, the catalog property that says what the surface IS. A check on the tile's
 * name or id would rot the first time a station renames it.
 */
export const isSelectOnlySurface = (p: Pick<PlanDocument, 'osm'> | undefined) => !!p?.osm

/** the plan id of the live OSM outline picker — one of the two faces of the Gebäude rail tile */
export const BUILDING_PICK_ID = 'osm'

/**
 * The RAIL's version of the plan list: the OSM outline picker and the Gebäude floor-stack are ONE
 * tile that morphs, so the rail lists one entry where the catalog holds two documents.
 *
 * ⚠️ Only the rail collapses — never the catalog. `planId` is a foreign key: Verlauf rows,
 * `Trupp.planId`, `planScale`, the `board` keys and the audit trail all name it, so a row that
 * says `osm` has to keep resolving to a document (and to a name on paper) long after a Gebäude
 * exists. Hand the FULL list to everything that looks a plan up by id, and this one to the rail.
 *
 * The tile always reads «Gebäude» — the word names the goal; the GLYPH states which face it wears:
 *   • no floor-stack yet → the footprint glyph — tapping opens the picker;
 *   • a floor-stack exists → the storey glyph.
 * (It used to read «Kein Gebäude» on the picker face; dropped 25.08. — the negation read odd on a
 * rail of nouns, and the glyph already carries the state for whoever is handed the tablet.)
 *
 * Which DOCUMENT the tile addresses follows the active plan, so the rail highlights it either way:
 * the stack, unless there is none yet or the operator deliberately stepped back onto the picker
 * (the «Anderes Gebäude wählen» chip, or an older Verlauf row jumping to `osm`).
 *
 * A Tafel photo page's sheet (lib/tafelPhoto, `photo` set) is never a tile: it is a page of the
 * Tafel, reached through the Tafel's tile and its page strip.
 */
export function railPlanTiles(all: PlanDocument[], activePlanId: string): PlanDocument[] {
  const elsewhere = (p: PlanDocument) => !!p.photo || isOtherBuildingSheet(p.id)
  const docs = all.some(elsewhere) ? all.filter((p) => !elsewhere(p)) : all
  const pick = docs.find((p) => p.id === BUILDING_PICK_ID)
  const stack = docs.find((p) => p.floorStack)
  const base = stack && !(pick && activePlanId === BUILDING_PICK_ID) ? stack : pick
  if (!base) return docs
  const wb = appConfig.copy.whiteboard
  const tile: PlanDocument = {
    ...base,
    code: wb.railBuilding,
    icon: (stack ? stack.icon : pick?.icon) ?? base.icon,
  }
  // the merged tile keeps the picker's slot — the floor-stack was always inserted right after it
  const out: PlanDocument[] = []
  let placed = false
  for (const d of docs) {
    if (d.id !== BUILDING_PICK_ID && !d.floorStack) { out.push(d); continue }
    if (!placed) { out.push(tile); placed = true }
  }
  return out
}

// The station's plan catalog, split so ordering stays MAP → modules → Umrisse/Tafel:
//  - `modules` = configured module tiles (types/labels/order from deployment config) when present,
//    else the bundled module entries;
//  - `surfaces` = the non-module surfaces (OSM «Umrisse», blank «Tafel») from the bundled catalog,
//    which aren't "modules" and always come AFTER the modules.
function planCatalog(): { modules: PlanDocument[]; surfaces: PlanDocument[] } {
  const isModule = (p: PlanDocument) => /^modul/.test(p.id)
  const cfg = modulesFromConfig()
  return {
    modules: cfg.length ? cfg : planDocuments.filter(isModule),
    surfaces: planDocuments.filter((p) => !isModule(p)).map(namedSurface),
  }
}

/**
 * Backend object → plan surfacing, lifted out of App's god-component.
 *
 * Per-object module plans from the backend (modul1/2/3/6, plus Modul 4 / Modul-5 sub-slots like
 * modul5-wasser/modul5-pv) fill the module tiles when an Einsatzobjekt is near this incident;
 * without one, only the non-module surfaces (Umrisse, Tafel) show — no PDFs ship in the repo.
 *  - `autoInfo` (internal) = the nearest/address-matched object, surfaced automatically.
 *  - `manualObject` = a deliberate pick via the PlanPicker that overrides the auto-surface until reset.
 * `backendPlans` (manual ?? auto) is the effective module→URL map (and `backendTitles` the parallel
 * module→label map); `resolvedPlanDocs` is the plan-doc list with module PDFs swapped in, the OSM
 * "Umgebung" outline re-centred, and data-labelled tiles for any Modul 4/5 sub-sheets.
 *
 * `onActivePlan` lets `pickObject` jump to the chosen object's first module without coupling the
 * hook to App's navigation state.
 */
// Normalise whatever module key the backend tags a plan PDF with into the canonical id the
// frontend catalog uses: "Modul 2" / "2" / "modul2" → "modul2"; a combined sheet
// "Modul 2-3.pdf" tagged "modul2-3" / "2-3" / "Modul 2/3" / "modul2_3" → "modul2-3"; a named
// Modul-5 sub-slot "Modul 5 - Wasser" tagged "modul5-wasser" → "modul5-wasser" (kept distinct
// so Wasser/PV/RWA don't collapse onto a single modul5 tile).
// The trailing number of a sub-slot is part of the key, never noise: an object with «Wasser 1»
// AND «Wasser 2» has TWO waterplans (modul5-wasser1 / modul5-wasser2), and folding them onto one
// key made the second one disappear from the rail.
// ⚠️ Parsed from the «modul» word onward when there is one. The SharePoint pull titles a sheet
// «<object name> – modul2-3», and an object name like «Im Wasen 1-8» carries a range of its own
// that used to win – the sheet keyed as `modul1-8` and the rail grew a «1/8» tile labelled «8».
function normModule(m: string): string {
  const s0 = m.toLowerCase().replace(/\s+/g, '')
  const s = s0.slice(Math.max(0, s0.indexOf('modul')))
  const range = /(?:modul)?(\d+)[-_/](\d+)/.exec(s)
  if (range) return `modul${range[1]}-${range[2]}`
  const named = /(?:modul)?(\d+)-([a-z]{2,}\d*)/.exec(s) // modul5-wasser2 → keep the numbered sub-slot
  if (named) return `modul${named[1]}-${named[2]}`
  const single = /(?:modul)?(\d+)/.exec(s)
  if (single) return `modul${single[1]}`
  return s.startsWith('modul') ? s : `modul${s}`
}

// Modul 4 and the Modul-5 sub-sheets (Wasser/PV/RWA/…, including the numbered siblings Wasser 1
// and Wasser 2) have no fixed tile in `planDocuments` and vary per station — so we DON'T hardcode
// them. We synthesize a tile from the backend module key: its name is the key's (`planLabel`, the
// one rule every plan list says), the source filename stays its title.
export function extraModuleDoc(id: string, url: string, title?: string): PlanDocument {
  const label = (title || '').trim()
  const code = planLabel(id)
  return { id, code, title: label || code, subtitle: '', imageUrl: url, orientation: 'landscape' }
}

/** The sheet of a building that is NOT shown any more but still carries marks (lib/sheetHome): the
 *  revision this Einsatz opened, so the lists can name and open it and the Rapport prints it. It is
 *  not in the rail (`railPlanTiles`) – there only the shown building's plans stand. */
export function otherBuildingDoc(planId: string, bindings: readonly IncidentPlanBinding[], incidentId: string): PlanDocument {
  const slot = sheetSlot(planId)
  const binding = bindings.find((b) => b.id === planId)
  const doc = extraModuleDoc(slot, binding ? referenceUrl(binding.datasetId, binding.planVersion) : '', binding?.buildingName || binding?.title)
  return {
    ...doc, id: planId, code: fillTemplate(appConfig.copy.whiteboard.otherBuildingPlan, { plan: doc.code }), viewer: moduleViewer(slot),
    // ⚠️ Tied to the ground only with the shape its binding froze. A guessed one (`planAspect` falls
    // back to the slot's calibration, then to the orientation) would move its marks on the Karte;
    // without a fit they stay where they are.
    ...(binding?.aspect ? { georefKey: incidentGeorefKey(incidentId, planId), georefAspect: binding.aspect } : {}),
  }
}

// The canonical plan-doc id for a backend PDF dataset, or null if it isn't a module plan.
// Prefers the explicit `module` tag; falls back to a module-shaped `title` (e.g. "Modul 2-3")
// so a combined sheet still maps even if the backend didn't tag its module field.
function planKey(pl: ReferenceDataset): string | null {
  if (pl.kind !== 'pdf') return null
  // A RANGE in the title ("Modul 2-3" / "Modul 2/3") wins over a single module tag.
  if (pl.title && /modul\s*\d+\s*[-_/]\s*\d+/i.test(pl.title)) return normModule(pl.title)
  const raw = pl.module || (pl.title && /modul/i.test(pl.title) ? pl.title : null)
  return raw ? normModule(raw) : null
}

/** The dataset identity behind one module key — what an incident's plan binding pins. */
export interface PlanDatasetRef {
  id: string
  version: number
}

// Build the module→reference-URL map for an object's plans, collapsing a combined "Modul 2-3.pdf".
// The corps' Einsatzpläne ingest a combined sheet as TWO datasets (modul2 + modul3) with DIFFERENT
// storage keys but IDENTICAL content — so they share `size_bytes` (verified in the live DB: 112
// objects match, the 6 genuinely-separate ones differ). Equal size ⇒ synthesize a `modul2-3` key so
// the rail shows ONE 2/3 tile; unequal size ⇒ leave Modul 2 and Modul 3 as separate tiles.
// `datasets` carries the (dataset id, current version) behind each key — the identity a plan
// binding freezes, which the URL string alone cannot provide.
export function buildPlanInfo(plans: ReferenceDataset[]): {
  plans: Record<string, string>
  titles: Record<string, string>
  datasets: Record<string, PlanDatasetRef>
} {
  const map: Record<string, string> = {}
  const titles: Record<string, string> = {} // module → label from the source filename (data-driven tiles)
  const datasets: Record<string, PlanDatasetRef> = {}
  for (const pl of plans) {
    const k = planKey(pl)
    if (!k) continue
    // One key, one plan: a second dataset that normalises onto a taken key (an older deployment
    // that tagged BOTH «Wasser 1» and «Wasser 2» as plain `modul5-wasser`) gets the next free
    // numbered variant instead of overwriting its sibling. Losing a waterplan is the one outcome
    // this map must never produce.
    let key = k
    for (let n = 2; map[key]; n += 1) key = `${k}${n}`
    map[key] = referenceUrl(pl.id, pl.current_version)
    datasets[key] = { id: pl.id, version: pl.current_version }
    if (pl.title) titles[key] = pl.title
  }
  if (!map['modul2-3']) {
    const m2 = plans.find((p) => planKey(p) === 'modul2')
    const m3 = plans.find((p) => planKey(p) === 'modul3')
    if (m2 && m3 && m2.size_bytes != null && m2.size_bytes === m3.size_bytes) {
      map['modul2-3'] = referenceUrl(m2.id, m2.current_version) // identical content → the combined sheet
      datasets['modul2-3'] = { id: m2.id, version: m2.current_version }
    }
  }
  return { plans: map, titles, datasets }
}

/** How the hook takes part in the incident's frozen sheet bindings (lib/incidentPlanBindings). */
/** What the Plan surface must warn about: the auto-surfaced object is NOT the incident's own
 *  address, only the nearest one with plans (`address_match === false`), AND it lies farther than
 *  `warnM` from it – an Einsatz addressed by the object's name («Mühlemattcenter») does not match
 *  the address text, but at «0 m entfernt» the warning is wrong (sweep E.6, 23.10.2026). Null when
 *  the address matched, when the distance is unknown or within `warnM`, or on a payload cached
 *  before the field existed – an old listing must not turn every object amber. */
export function objectNearbyOnly(
  o: Pick<ObjectWithPlans, 'address_match' | 'distance_m'>,
  warnM: number,
): { distanceM: number } | null {
  if (o.address_match !== false || o.distance_m == null || o.distance_m <= warnM) return null
  return { distanceM: o.distance_m }
}

export interface PlanBindingOptions {
  /** the synced bindings slice of the workspace blob */
  bindings: IncidentPlanBinding[]
  /** persist newly proposed bindings (parent merges via addPlanBindings — first binding wins) */
  onBind: (proposed: IncidentPlanBinding[]) => void
  /** plan ids whose sheets already carry operator ink — a legacy station fit under annotations
   *  is preserved rather than replaced by a server approval */
  legacyPlanIds: Set<string>
  /** the workspace predates bindings and has content: treat EVERY sheet as annotated */
  preserveLegacy?: boolean
  /** the Einsatz's Gebäude stack, if it has one – whose storeys it shows decides which sheets it
   *  stands in for (`hideWhenGebaeude`) */
  building?: BuildingDoc | null
}

/** An Einsatzobjekt picked by hand, with its module plans resolved (buildPlanInfo). */
type ManualObject = { id: string; name: string; address?: string | null } & ReturnType<typeof buildPlanInfo>
/** What an object switch shows: a loaded pick, the bare id of a saved pick not loaded here yet, or
 *  null for the auto-surfaced nearest object. */
type ShownObject = ManualObject | string | null
/** How long the server has for the plans of the Einsatzort before the device's own listing shows. */
const PLANS_STORED_WAIT_MS = 1_500

const shownId = (o: ShownObject) => (typeof o === 'string' ? o : o?.id) ?? null

export function useObjectPlans(
  incident: Pick<IncidentMeta, 'id' | 'address' | 'lat' | 'lng'>,
  center: LngLat,
  onActivePlan: (planId: string) => void,
  /** the synced picked-object id from the workspace blob (undefined → auto-surface). */
  pickedObjectId: string | undefined,
  /** persist a new pick (or undefined to reset) into the synced workspace blob. */
  onPick: (objectId: string | undefined) => void,
  /** when given, module sheets bind to their exact dataset revision + approved fit */
  bindingOpts?: PlanBindingOptions,
  /** the Einsatz's ↶ timeline: a pick and «Automatisch: nächstes Objekt» are one step each */
  history?: UndoTimeline,
) {
  const incidentId = incident.id
  const where = buildingWhere(incident.address, incident.lat, incident.lng)
  const [autoInfo, setAutoInfo] = useState<{ id?: string; plans: Record<string, string>; titles: Record<string, string>; datasets: Record<string, PlanDatasetRef>; name?: string; address?: string | null; nearby?: { distanceM: number } | null; /** the server said there is no building here */ none?: boolean }>({ plans: {}, titles: {}, datasets: {} })
  const [manualObject, setManualObject] = useState<ManualObject | null>(null)
  const backendPlans = manualObject?.plans ?? autoInfo.plans
  const backendTitles = manualObject?.titles ?? autoInfo.titles
  const backendDatasets = manualObject?.datasets ?? autoInfo.datasets
  const activeObjectId = manualObject?.id ?? autoInfo.id
  const { address, name } = manualObject ?? autoInfo
  const buildingName = address?.trim() || name

  // Bindings proposed by THIS hook instance, effective immediately: the parent's synced slice
  // follows through onBind, but a slow round-trip must not leave the sheet unpinned meanwhile.
  const [proposed, setProposed] = useState<IncidentPlanBinding[]>([])
  // the Einsatzort the object answers have come back for (or failed): until the first one the rail
  // does not yet know its plan tiles, and the Einsatz's opening cover waits for them (lib/bootCover)
  const [answeredFor, setAnsweredFor] = useState<string>()
  /** what shows is the device's copy and the server may still name newer sheets: nothing binds to it */
  const [autoProvisional, setAutoProvisional] = useState(false)
  const [manualProvisional, setManualProvisional] = useState(false)
  const provisional = manualObject ? manualProvisional : autoProvisional
  const [manualSettledFor, setManualSettledFor] = useState<string | null>(null)
  const effectiveBindings = useMemo(
    () => fillBindingFloors(addPlanBindings(bindingOpts?.bindings ?? [], proposed), proposed),
    [bindingOpts?.bindings, proposed],
  )
  /** the object whose floor pack the Gebäude stack shows, or – no stack yet – comes up from. None for
   *  a footprint picked by hand: that one may be another building's, or have fewer storeys */
  const building = bindingOpts?.building
  const stackObjectId = building && !building.pack ? undefined : stackPackBinding(building, effectiveBindings, activeObjectId)?.objectId
  // Stable refs for the callback/set options, so the binding effect keys on data, not identity.
  const bindingRef = useRef(bindingOpts)
  bindingRef.current = bindingOpts

  // Plan docs for THIS incident:
  //  - module PDFs (modul1/2/3/6) only appear when a near Einsatzobjekt actually provides them — so a
  //    far incident no longer shows the Wehrlin plans everywhere;
  //  - the OSM "Umgebung" outline centers on the incident location, not a fixed point.
  const resolvedPlanDocs = useMemo(
    () => {
      // a combined "Modul 2/3" sheet (id "modul2-3") collapses the two: when present, the
      // separate Modul 2 + Modul 3 tiles are hidden so the rail shows one "2/3" tile.
      const { modules: catalogModules, surfaces } = planCatalog()
      // a combined "Modul 2/3" sheet (id "modul2-3") collapses the separate 2 + 3 tiles
      const combined = new Set(
        catalogModules
          .filter((p) => /^modul(\d+)[-_/]\d+/.test(p.id) && !!backendPlans[p.id])
          .flatMap((p) => Array.from(p.id.matchAll(/\d+/g), (n) => `modul${n[0]}`)),
      )
      // A bound sheet is pinned: the incident keeps ITS revision's bytes, fit and shape, whatever
      // the station has published since. `georefKey` then routes to the binding rather than the
      // station document (stationPlanScale · georefForPlan branches on the `incident:` prefix).
      const bound = new Map(effectiveBindings.map((b) => [b.id, b]))
      const pin = (p: PlanDocument): PlanDocument => {
        if (!activeObjectId) return { ...p, georefKey: p.id }
        const sheetKey = objectPlanGeorefKey(activeObjectId, p.id)
        const binding = bound.get(sheetKey)
        if (!binding) return { ...p, georefKey: sheetKey }
        return {
          ...p,
          imageUrl: referenceUrl(binding.datasetId, binding.planVersion),
          georefKey: incidentGeorefKey(incidentId, binding.id),
          ...(binding.aspect ? { georefAspect: binding.aspect } : {}),
        }
      }
      // …and, once the Gebäude stack shows THIS object's floor pack, not the modules the catalogue
      // hides behind it (`modules[].hideWhenGebaeude`) – for FWO the Modul-6 sheet, whose pages the
      // stack shows. A stack that came up from another object's pack keeps it (buildingPackBinding):
      // then the sheet is the only way to this object's storeys, and it stays.
      const packShown = !!activeObjectId && stackObjectId === activeObjectId
      const hidden = (id: string) => packShown && moduleHiddenWithGebaeude(id)
      // module tiles: only those the near Einsatzobjekt actually provides
      const moduleDocs = catalogModules
        .filter((p) => !!backendPlans[p.id] && !combined.has(p.id) && !hidden(p.id))
        // the tile's name is the module key's (`planLabel`), whatever code the catalogue gives it
        // («M4», «W»): one name in the rail, the chooser, the Karte and on a visit (owner, 27.10.2026)
        .map((p) => pin({ ...p, code: planLabel(p.id, p.code), imageUrl: backendPlans[p.id], viewer: moduleViewer(p.id) }))
      // Modul 4 / Modul-5 sub-slots the backend provides but the catalog has no tile for
      const known = new Set(catalogModules.map((p) => p.id))
      const extras = Object.keys(backendPlans)
        .filter((id) => !known.has(id) && /^modul\d/.test(id) && !combined.has(id) && !hidden(id))
        .map((id) => pin({ ...extraModuleDoc(id, backendPlans[id], backendTitles[id]), viewer: moduleViewer(id) }))
      // ⚠️ ONE order for the module tiles, the SAME the Verwaltung lists them in (lib/planOrder):
      // the number on the paper plan leads, so «M4» sits before «M5»/«ZUS»/«M6» whatever the
      // station document's `order` field says. Sorting the catalogue tiles and the synthesized
      // sub-slot tiles TOGETHER is the point — appended after the catalogue, a Modul 4 the
      // catalogue has no tile for landed behind every other module on the rail.
      const byModule = comparePlanModules(moduleCatalogue())
      const moduleTiles = [...moduleDocs, ...extras].sort((a, b) => byModule(a.id, b.id))
      // non-module surfaces (OSM «Umrisse», «Tafel») ALWAYS after the modules, in catalog order
      const surfaceDocs = surfaces.map((p) => (p.osm ? { ...p, osm: { ...p.osm, center } } : p))
      return [...moduleTiles, ...surfaceDocs]
    },
    [backendPlans, backendTitles, center, activeObjectId, effectiveBindings, incidentId, stackObjectId],
  )

  // the saved pick and what is shown, for callbacks that run later (the lookup, a ↶ step)
  const pickedRef = useRef(pickedObjectId)
  const manualRef = useRef(manualObject)
  const manualProvisionalRef = useRef(manualProvisional)
  useEffect(() => { pickedRef.current = pickedObjectId; manualRef.current = manualObject; manualProvisionalRef.current = manualProvisional })

  // surface the nearest Einsatzobjekt's module plans (served from the backend) onto the
  // Plan tab; on failure or no object, only Umrisse + Tafel remain (no bundled plans).
  // Asked again when the Einsatzort changes, as the Gebäude card is (useBuildingInfo): until
  // 23.12.2026 a corrected address kept the old building's plans until the Einsatz was reopened.
  // …and again once the server is back, when the last answer was only the cache's.
  const shown = useRef<{ id?: string; where: string; none: boolean }>(undefined)
  // ('back' = it came back while the lookup was still reading the cache)
  const lookup = useRef<'asking' | 'back' | 'answered' | 'unanswered'>('asking')
  const [reached, setReached] = useState(0)
  useEffect(() => onReachable(() => {
    if (lookup.current === 'unanswered') setReached((n) => n + 1)
    else if (lookup.current === 'asking') lookup.current = 'back'
  }), [])
  useEffect(() => {
    let alive = true
    lookup.current = 'asking'
    const show = (nearest: ObjectWithPlans | undefined, answered: boolean) => {
      // «no building here» is an answer; after a correction so is «not the old one»
      // – also when it is asked again and there is still no answer
      const none = !nearest && (answered || (!!shown.current && (shown.current.where !== where || shown.current.none)))
      // another building's sheets now: a «Karte verknüpfen» pairing of the old ones ends (showObject)
      if (shown.current?.id && shown.current.id !== nearest?.id && !manualRef.current) georefDispatch({ type: 'dismiss' })
      shown.current = { id: nearest?.id, where, none }
      setAutoInfo(nearest
        ? {
          id: nearest.id,
          ...buildPlanInfo(nearest.plans),
          name: nearest.name,
          address: nearest.address,
          nearby: objectNearbyOnly(nearest, nearbyObjectWarnM()),
        }
        : { plans: {}, titles: {}, datasets: {}, none })
    }
    // a slow server: the device's own listing first, or the plan tiles come late and push the rail's along
    let answered = false
    let held = false
    const slow = setTimeout(() => {
      void storedObjectsNear(incidentId, where).then((objects) => {
        if (!alive || answered || !objects) return
        held = true
        show(objects[0], false)
        setAutoProvisional(true)
        setAnsweredFor(where)
      })
    }, PLANS_STORED_WAIT_MS)
    objectsNearIncidentResilient(incidentId, where) // offline → falls back to the IDB-cached listing
      .then(({ objects, fresh }) => {
        if (!alive) return
        answered = true
        if (!fresh && lookup.current === 'back') setReached((n) => n + 1)
        lookup.current = fresh ? 'answered' : 'unanswered'
        show(objects[0], fresh)
      })
      // refused (not silence, which the cache answers): no object → Umrisse + Tafel only. What this
      // Einsatzort already shows stays; another one's plans do not, nor the copy that stood in for this answer
      .catch(() => {
        if (!alive) return
        lookup.current = 'unanswered'
        if (held || (shown.current && shown.current.where !== where)) show(undefined, false)
      })
      .finally(() => { answered = true; clearTimeout(slow); if (alive) { setAutoProvisional(false); setAnsweredFor(where) } })
    return () => { alive = false; clearTimeout(slow) }
  }, [incidentId, where, reached])

  // Bind the active object's module sheets, once each: the FIRST answer freezes which dataset
  // revision and which fit this incident works on (addPlanBindings never replaces a binding).
  // A sheet whose legacy station fit sits under existing ink keeps that fit without asking the
  // server; everything else asks for the station-approved alignment of its exact revision.
  // «Unknown» is not «none»: when the answer is unreachable and uncached, the sheet stays
  // unbound this round and is asked again rather than frozen without its approval.
  const boundIdsKey = effectiveBindings.map((b) => b.id).join('|')
  /** the bindings whose sheet this session has had an answer for, floors or none */
  const [floorsKnown, setFloorsKnown] = useState<ReadonlySet<string>>(() => new Set())
  // The retry for a binding pass that found the station document unknown: only a DEFERRED pass
  // asks to be woken, so an ordinary change of the document never re-runs the binding.
  const [stationRev, setStationRev] = useState(0)
  const bindDeferred = useRef(false)
  useEffect(() => subscribeStationPlanScales(() => {
    if (bindDeferred.current) { bindDeferred.current = false; setStationRev((n) => n + 1) }
  }), [])
  useEffect(() => {
    const opts = bindingRef.current
    if (!opts || !activeObjectId || provisional) return
    const bound = new Set(boundIdsKey ? boundIdsKey.split('|') : [])
    const targets = Object.entries(backendDatasets)
      .filter(([planId]) => !bound.has(objectPlanGeorefKey(activeObjectId, planId)))
    if (!targets.length) return
    let alive = true
    void (async () => {
      // A binding freezes the station fit it reads (`georefForPlan` below), and that document is
      // a module singleton – empty until the boot load lands. Freezing out of the empty one made
      // a sheet's binding permanently fit-less on a cold start (the demo's Modul 1, 19.11.2026).
      // So read it first (the load never throws; offline the cache is the honest answer), and
      // while nothing at all is known stay unbound – an unbound sheet still reads the live
      // station fit – until a load lands and `stationRev` runs this again.
      if (!stationPlanScalesLoaded()) await loadStationPlanScales()
      if (!alive) return
      if (!stationPlanScalesLoaded()) { bindDeferred.current = true; return }
      // ⚠️ Each sheet's binding is decided when they all bind, below, not when its answer lands:
      // a slow answer for one sheet leaves time to mark another, and that ink keeps its legacy fit
      const out: (() => IncidentPlanBinding)[] = []
      const answered: string[] = []
      const inked = (planId: string) => {
        const now = bindingRef.current ?? opts
        return now.legacyPlanIds.has(planId) || !!now.preserveLegacy
      }
      for (const [planId, ds] of targets) {
        if (!alive) return // superseded by a newer pass – it asks for whatever is still unbound
        const sheet = {
          id: objectPlanGeorefKey(activeObjectId, planId),
          objectId: activeObjectId,
          planId,
          datasetId: ds.id,
          planVersion: ds.version,
          title: backendTitles[planId] ?? planId,
          ...(buildingName ? { buildingName } : {}),
        }
        const legacy = georefForPlan(sheet.id)
        const annotated = opts.legacyPlanIds.has(planId) || !!opts.preserveLegacy
        if (legacy?.pairs.length && annotated) {
          out.push(() => inheritPlanBinding(sheet, undefined, legacy, true))
          continue
        }
        try {
          const metadata = await getApprovedPlanAlignments(ds.id, ds.version)
          // a floor pack's ONE fit may sit on any of its floor pages (the EG page by default)
          const floors = floorsOf(planId, metadata)
          answered.push(sheet.id)
          const approved = metadata.alignments.find((a) => a.page === 0 && a.aspect > 0)
            ?? (floors ? metadata.alignments.find((a) => a.aspect > 0) : undefined)
          out.push(() => inheritPlanBinding(sheet, approved ?? undefined, georefForPlan(sheet.id), inked(planId), floors, metadata.page_count))
        } catch { /* offline and uncached — retry on the next resolve instead of freezing 'none' */ }
      }
      if (alive && out.length) {
        const bindings = out.map((bind) => bind())
        setProposed((prev) => addPlanBindings(prev, bindings))
        setFloorsKnown((prev) => new Set([...prev, ...answered]))
        bindingRef.current?.onBind(bindings)
      }
    })()
    return () => { alive = false }
  }, [activeObjectId, backendDatasets, backendTitles, boundIdsKey, buildingName, stationRev, provisional])

  // …and a sheet bound WITHOUT floors asks once per session whether its revision has them by now
  // (lib/incidentPlanBindings · fillBindingFloors): bound before the station published the pack,
  // or by a device holding an older answer. Only the revision it froze – a newer one is not its.
  // Modul 1 never has any (floorsOf).
  const floorless = effectiveBindings.filter((b) => b.objectId === activeObjectId && b.planId !== 'modul1'
    && !b.floors?.length && b.source !== 'legacy' && !floorsKnown.has(b.id)
    && backendDatasets[b.planId]?.id === b.datasetId && backendDatasets[b.planId]?.version === b.planVersion)
  const floorlessKey = floorless.map((b) => b.id).join('|')
  useEffect(() => {
    if (!bindingRef.current || !floorless.length) return
    let alive = true
    void (async () => {
      const out: IncidentPlanBinding[] = []
      const answered: string[] = []
      for (const b of floorless) {
        if (!alive) return
        try {
          const metadata = await getApprovedPlanAlignments(b.datasetId, b.planVersion)
          const floors = floorsOf(b.planId, metadata)
          answered.push(b.id)
          if (floors) out.push({ ...b, floors })
        } catch { /* unreachable and uncached – ask again next time */ }
      }
      if (alive && answered.length) setFloorsKnown((prev) => new Set([...prev, ...answered]))
      if (alive && out.length) {
        setProposed((prev) => fillBindingFloors(addPlanBindings(prev, out), out))
        bindingRef.current?.onBind(out)
      }
    })()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [floorlessKey, backendDatasets])

  // reflect the synced picked-object id (workspace blob): when set — this device's pick, a reload,
  // or ANOTHER device's pick arriving via the live-follow poll — fetch the object's plans; when
  // cleared, drop back to the auto-surfaced nearest object. Skip the fetch when we already hold this
  // object (we just picked it locally). Object gone or unreachable → silently drop back to the
  // auto-surface too: the object held so far is not the one the Einsatz points at any more.
  useEffect(() => {
    setManualProvisional(false)
    if (!pickedObjectId) { setManualObject(null); return }
    if (manualObject?.id === pickedObjectId) return
    let alive = true
    let answered = false
    const take = (obj: ObjectWithPlans): ManualObject => ({ id: obj.id, name: obj.name, address: obj.address, ...buildPlanInfo(obj.plans) })
    // a slow server: the device's own copy first, as for the Einsatzort's plans above
    let stand: ManualObject | null = null
    const slow = setTimeout(() => {
      void storedObject(pickedObjectId).then((obj) => {
        if (!alive || answered || !obj) return
        const mine = stand = take(obj)
        setManualProvisional(true)
        setManualObject((held) => (held?.id === pickedObjectId ? held : mine))
        setManualSettledFor(pickedObjectId)
      })
    }, PLANS_STORED_WAIT_MS)
    getObjectResilient(pickedObjectId) // offline → falls back to the IDB-cached object
      // …but plans the picker handed over for this very object meanwhile stay (switchObject): the
      // load may answer from an older cache, or fail
      .then((obj) => { if (alive) setManualObject((held) => (held?.id === pickedObjectId && held !== stand ? held : take(obj))) })
      .catch(() => { if (alive) setManualObject((held) => (held?.id === pickedObjectId && held !== stand ? held : null)) })
      .finally(() => { answered = true; clearTimeout(slow); if (alive) { setManualProvisional(false); setManualSettledFor(pickedObjectId) } })
    return () => { alive = false; clearTimeout(slow) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedObjectId, incidentId])

  // An object switch swaps the plans of every module at once, so it is ONE ↶ step (UX sweep
  // 29.11.2026, commit.4 – act, then ↶, as «Gebäude ersetzt»; the picker no longer asks). Guarded:
  // the inverse writes only while the pick is still the one this step made – another device's pick
  // in between drops the step on the merge (`pickedObjectId` record), and the step refuses too.
  // Show a manual pick — or, with null, the auto-surfaced nearest object — and persist it into the
  // synced blob, so it survives switching + reload. A pick jumps to the object's FIRST module in
  // the rail's own order (Modul 1 where it has one), so its PDF is visible at once; going back to
  // the auto-surface leaves the sheet where it is. No toast: the Objekt chip and the rail show it.
  // A bare id is a saved pick this device had not loaded yet: it is persisted, and the effect above
  // loads it as it loads any pick from the blob (the auto-surfaced plans show meanwhile).
  const jumpToFirstModule = useCallback((obj: ManualObject) => {
    const firstModule = sortPlanModuleIds(moduleCatalogue(), Object.keys(obj.plans))[0]
    if (firstModule) onActivePlan(firstModule)
  }, [onActivePlan])
  const showObject = useCallback((target: ShownObject) => {
    // every Modul sheet is another building's now: a «Karte verknüpfen» pairing running for one of
    // the old sheets ends here, whichever surface is up (on a phone the Plan may be unmounted) –
    // its «Punkt entfernen» would write the old sheet's key (Sol re-check of #893)
    georefDispatch({ type: 'dismiss' })
    // a bare id clears what is shown: the object just taken back must not stay up while it loads
    setManualObject(typeof target === 'string' ? null : target)
    const id = shownId(target) ?? undefined
    onPick(id)
    pickedRef.current = id
    if (target && typeof target !== 'string') jumpToFirstModule(target)
  }, [jumpToFirstModule, onPick])
  const switchObject = useCallback((next: ManualObject | null) => {
    // what the step goes back to is the SAVED pick, not what this device shows: another device's
    // pick can be in the blob while its plans still load here (Sol review r1)
    const savedId = pickedRef.current ?? null
    if (savedId === (next?.id ?? null)) {
      // the saved pick again: no synced write and no step – but the picker's fresh plans and the
      // jump to the first module, as every explicit pick
      if (next) { setManualObject(next); jumpToFirstModule(next) }
      return
    }
    // …and only its id while the device's copy stands in for the server's answer: the step may not
    // bring that copy back as a confirmed one
    const before: ShownObject = savedId && (manualRef.current?.id !== savedId || manualProvisionalRef.current) ? savedId : manualRef.current
    showObject(next)
    const step = (from: ShownObject, to: ShownObject) => () => {
      if ((pickedRef.current ?? null) !== shownId(from)) return false
      showObject(to)
      return true
    }
    history?.push({
      domain: 'plan',
      label: appConfig.copy.whiteboard.objectSwitched,
      touches: () => [recordKey('pickedObjectId')],
      undo: step(next, before),
      redo: step(before, next),
    })
  }, [history, jumpToFirstModule, showObject])
  // manually surface another object's module plans (overrides the auto-surface) — the same
  // modulN → referenceUrl map the auto path builds
  const pickObject = useCallback((obj: ObjectWithPlans) => {
    keepObject(obj) // the next opening on a slow link shows it from the device
    switchObject({ id: obj.id, name: obj.name, address: obj.address, ...buildPlanInfo(obj.plans) })
  }, [switchObject])
  // back to the auto-surfaced nearest object (and forget the synced pick for this incident)
  const resetObject = useCallback(() => switchObject(null), [switchObject])

  // the name shown in the incident dropdown's «Objekt: …» row — manual pick wins, else the
  // auto-surfaced nearest object, else null (row falls back to «Anderes Objekt»)
  const activeObjectName = manualObject?.name ?? autoInfo.name ?? null
  // The chip over the plans reads the ADDRESS, not the name: «Mühlemattstrasse 8» is both
  // shorter than «Schloss Bottmingen» and the thing an Einsatz is actually called by. The name
  // stays the label everywhere the object is CHOSEN (the picker, the toast), where it is what
  // you search for. Falls back to the name when an object carries no address.
  const activeObjectAddress = manualObject?.address ?? autoInfo.address ?? null
  // the warning the object chip carries when the AUTO-surfaced object is merely the nearest one
  // and not the Einsatzadresse. A manual pick is the operator's own choice – no warning.
  // …with the object's id, so the plan surface can remember its banner per Einsatz and object
  const activeObjectNearby = manualObject || !autoInfo.nearby ? null : { ...autoInfo.nearby, objectId: autoInfo.id ?? '' }
  const plansSettled = answeredFor !== undefined && (!pickedObjectId || manualObject?.id === pickedObjectId || manualSettledFor === pickedObjectId)
  const shownBuilding: ShownBuilding = activeObjectId ?? (plansSettled && autoInfo.none ? null : undefined)
  /** nobody knows yet whether this building has storeys: the Einsatzort is still being looked up, or
   *  not every sheet is bound (a binding carries its floors), or a sheet bound without is asked again */
  const storeysUnknown = !plansSettled || (!manualObject && answeredFor !== where) || !!floorless.length || (!!activeObjectId && Object.keys(backendDatasets)
    .some((planId) => planId !== 'modul1' && !effectiveBindings.some((b) => b.id === objectPlanGeorefKey(activeObjectId, planId))))
  /** what the plans are looked up for: the building picked by hand, or else the Einsatzort */
  const lookedUp = pickedObjectId ?? where
  return { plansSettled, storeysUnknown, lookedUp, shownBuilding, backendPlans, resolvedPlanDocs, effectiveBindings, manualObject, activeObjectId, activeObjectName, activeObjectAddress, activeObjectNearby, pickObject, resetObject }
}
