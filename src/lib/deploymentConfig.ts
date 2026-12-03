// Deployment-config resolution layer.
//
// A single kp-front build serves many fire-brigade deployments. The static `appConfig`
// (src/config/appConfig.ts) carries the sensible defaults; each deployment can OVERRIDE
// a curated subset of them at runtime via the backend's `GET /api/config` endpoint. This module
// fetches that override blob once at boot, caches it for offline, and exposes a synchronous
// accessor that read sites consult BEFORE falling back to appConfig.
//
// ⚠️ The endpoint answers a caller WITHOUT a session with the public parts only (branding and
// two switches — backend api/config · PUBLIC_PARTS) and marks that answer `partial`. The boot
// read is such a caller on a new device and whenever the access cookie has expired. A partial
// answer is merged over the copy this device holds (`mergePartial`), never stored in its place,
// and lib/auth reads again once a session is known (`ensureSessionConfig`).
//
// Contract: every section is the SERVER's type (backend schemas, generated into api/schema.d.ts via
// docs/openapi.json), read as a request model – every field optional, because a fresh deployment
// returns mostly-empty objects and a partial answer or an old cached copy lacks whole parts. Where
// the client deliberately differs, the alias says so next to the reason: `LegacyNull` adds back a
// `null` a cached config of an older build can hold. Field docs not on the backend models are kept
// on the alias.

import type { ObjectCategoryRule } from './karte/categories'
import type { In } from './api/wire'
import { isOpenableUrl, type ReportLink } from './reportLinks'

/** `T` with the fields `K` also allowed to be `null`: what a cached config of an older build can
 *  hold there. */
type LegacyNull<T, K extends keyof T> = Omit<T, K> & { [P in K]?: T[P] | null }

/** The five branding slots (backend `IdentityAssets`). `reportLogo` is the letterhead on the
 *  printed Einsatzrapport; it falls back to `logo` when unset. */
export type DeploymentAssets = In<'IdentityAssets'>

/** The station's name and look (backend `IdentityConfig`).
 *  - `shortName`: the Karte's menu button label (≤ 8, schemas · SHORT_NAME_MAX); unset → the menu symbol
 *  - `kommandant`: pre-fills the rapport's Kommandant signature line */
export type DeploymentIdentity = LegacyNull<In<'IdentityConfig'>, 'assets'>

/** Where the map opens (backend `MapDefaultView`): `center` is `[lon, lat]` WGS84, `centerLv95`
 *  is `[E, N]` LV95 – at most one of the two. ⚠️ The server takes any list of numbers there (it
 *  checks only that one CRS is set), so a reader takes the pair out itself. */
export type DeploymentDefaultView = In<'MapDefaultView'>

/** The address search's defaults (backend `MapGeocoder`). */
export type DeploymentGeocoder = In<'MapGeocoder'>

/** The map section (backend `MapConfig`).
 *  - `objectCategories`: «Karte & Objekte»: the station's object colours — ordered rules, first
 *    match wins (lib/karte/categories). Unset = every object red, a key box its FKS glyph.
 *  - `offlineRadiusM`: half-width (m) of the box «Alles für offline laden» caches around an Einsatz */
export type DeploymentMap = LegacyNull<Omit<In<'MapConfig'>, 'objectCategories'>, 'defaultView' | 'geocoder'> & {
  objectCategories?: ObjectCategoryRule[] | null
}

/** One station reference layer (backend `ReferenceLayerConfig`). `autoActivate` lists the
 *  Einsatz categories (German labels, see `incidentCategories`) that auto-show this layer when an
 *  incident of that category is created / re-categorized. */
export type DeploymentReferenceLayer = In<'ReferenceLayerConfig'>

/** The legacy partner lists (backend `FleetPartner`). */
export type DeploymentPartner = In<'FleetPartner'>

/** One data-driven suggestion list: the options offered for a given symbol's field
 *  (combobox prefill — free typing always stays possible). `field === 'title'` targets
 *  the symbol's TITLE input; any other key targets that detail row. This replaces the old
 *  fixed vehicleTypes/luefterTypes/… fields so a deployment can attach a list to ANY
 *  symbol field, not just the six the app once hardcoded (backend `FleetAttributeList`). */
export type FleetAttributeList = In<'FleetAttributeList'>

/** One station vehicle for the Alarmierungs-/Ausrückzeiten grid (rapport form, paper
 *  Erfassungsblatt, milestone matching). `id` = the sender's device name (Traccar). */
export type FleetVehicle = In<'FleetVehicle'>

/** The fleet section (backend `FleetConfig`).
 *  - `vehicles`: station vehicles for the Zeiten grid — empty/absent hides every vehicle-times surface
 *  - `attributeLists`: data-driven per-symbol suggestion lists (the editable surface going forward)
 *  - `origins`: the «Herkunft» list – where a vehicle that is not the own Feuerwehr comes from
 *    (Stützpunkt, Zivilschutz, Wache Nord …). ONE list for every vehicle symbol and every live
 *    GPS vehicle (lib/symbols · symbolFieldOptions); free typing stays possible. Absent or empty
 *    = no suggestions.
 *  - `vehicleTypes`, `luefterTypes`, `kleinloeschTypes`, `partner`: legacy fixed lists
 *    (pre-attributeLists) — still read as a fallback so existing stored configs keep working; the
 *    admin editor migrates them into attributeLists on first edit. Don't add new code paths
 *    against these. */
export type DeploymentFleet = LegacyNull<In<'FleetConfig'>, 'partner'>

/** Map a legacy fixed-field fleet config onto the data-driven attributeLists shape, so the
 *  admin editor and the symbol resolver see one uniform representation. Empty lists are
 *  dropped. Returns [] for an absent/empty fleet. */
export function legacyFleetToAttributeLists(fleet: DeploymentFleet | null | undefined): FleetAttributeList[] {
  if (!fleet) return []
  const out: FleetAttributeList[] = []
  const push = (symbol: string, field: string, options: string[] | undefined) => {
    if (options && options.length) out.push({ symbol, field, options })
  }
  push('VKF Fahrzeug', 'title', fleet.vehicleTypes)
  push('VKF Luefter mobil', 'Typ', fleet.luefterTypes)
  push('FW Kleinloeschgeraet', 'Typ', fleet.kleinloeschTypes)
  push('VKF Bereich Feuerwehr', 'Einheit', fleet.partner?.feuerwehr)
  push('VKF Bereich Sanitaet', 'Einheit', fleet.partner?.sanitaet)
  push('VKF Bereich Polizei', 'Einheit', fleet.partner?.polizei)
  return out
}

/** The station's Atemschutz / Funk doctrine (backend `DoctrineConfig`). */
export type DeploymentDoctrine = LegacyNull<In<'DoctrineConfig'>, 'nearbyObjectWarnM'>

/** One Dienstgrad in the station's ordered rank list (backend `RankConfig`). Position in
 *  `DeploymentRoster.ranks` is the seniority order (most senior first). */
export type RankConfig = In<'RankConfig'>

/** Where the people come from and how their names read (backend `RosterConfig`). */
export type DeploymentRoster = LegacyNull<
  In<'RosterConfig'>,
  'nameOrder' | 'autoSync' | 'snapshotIntervalMin' | 'snapshotMaxDeactivatePct'
>

/** One SharePoint folder this deployment pulls one area's station data from (backend
 *  `SharePointSource`). Addressing only — ⚠️ no credential lives in the config document (they are
 *  in the encrypted credential store). Read-only in this app.
 *  - `siteUrl`: the site's address out of the browser's URL bar
 *  - `driveId`: …or the document library's id, when a tenant admin handed it over directly
 *  - `library`: display name of a non-default document library
 *  - `path`: folder INSIDE that library; empty = its root
 *  - `ignore`: sub-folder names the pull walks past («Grosspläne», «Archiv») */
export type DeploymentSharePointSource = LegacyNull<In<'SharePointSource'>, 'path' | 'ignore'>

/** Where `qty` of a Mittel entry are normally carried (backend `MittelStockEntry`); `source`
 *  matches a DeploymentMittelSource.id. */
export type DeploymentMittelStock = In<'MittelStockEntry'>

/**
 * One entry of the station-wide Mittel (material) catalogue (backend `MittelItem`): a material
 * that crews routinely use up and want billed/reported (`Stk` Lüfter, `l` Schaummittel, `Sack`
 * Bindemittel …).
 *
 * - `unit`: the default unit the entry seeds with (still editable per incident)
 * - `category`: grouping bucket for the picker + Bestand view (e.g. "Ölwehr", "Geräte"); free string
 * - `stock`: standard load-out per source (the station's nominal stock + where it lives). Drives the
 *   used/available readout and the Bestand overview. Sources omitted ⇒ none there.
 * - `symbol`: tactical-symbol pack name this material corresponds to (e.g. "VKF Luefter mobil") —
 *   placing that symbol on Lage/Plan offers logging the material. Without it, a loose
 *   label↔symbol-name token match still applies (see lib/mittel · materialForSymbol).
 * - `when`: …and WHICH of that symbol's variants this material is, keyed on the symbol's own fields.
 *   ⚠️ One symbol is routinely several materials. A station has «Lüfter», «Hochleistungslüfter»
 *   and «Exhauster» in its catalogue and exactly ONE «VKF Luefter mobil» to place, told apart by
 *   the `Typ` field it already configures in `fleet.attributeLists`. Matching on the symbol name
 *   alone can only ever offer the first of the three, so it offered the wrong one — and an
 *   Exhauster was simply never findable.
 *   Every entry in a clause must hold — `{ Typ: 'Exhauster' }` matches a Lüfter whose Typ says
 *   Exhauster. A LIST of clauses is an OR: any one of them matching is enough. That is not a
 *   theoretical nicety — a Lüfter set to **saugen** IS an Exhauster whatever its Typ says, so the
 *   honest rule is «Typ = Exhauster ODER Luftrichtung = saugen», and an AND-only schema could
 *   express neither half without losing the other.
 *   The pseudo-field `Luftrichtung` reads the symbol's airflow (`saugen` / `blasen`). Matching is
 *   case- and umlaut-insensitive, like every other name match here. A material carrying `when`
 *   outranks a bare `symbol` match, so the general «Lüfter» stays the fallback for a symbol that
 *   names no variant.
 * - `perAtemschutz`: counted off the Atemschutz-Tafel instead of a symbol (lib/mittel ·
 *   truppPlacedCount): 'person' = one per crew member of every live AS-Trupp (Atemschutzgerät),
 *   'trupp' = one per live AS-Trupp. File/CLI only, like `when` – the Arbeitsmappe preserves it on
 *   an id match.
 * - `equipment`: an Ausrüstung id (Trupp.equipment · retthaube/wbk/multiwarn …): one per live Trupp
 *   of any kind that carries it in. File/CLI only, like `when`.
 * - `verbrauchbar`: true = consumable (used up → Nachschub list); false/absent = equipment that must
 *   come back (gets the per-line Retablierung status: zurück / vor Ort / defekt).
 */
export type DeploymentMittelItem = In<'MittelItem'>

/** One configured source a material can be drawn from (vehicle / depot / …), backend
 *  `MittelSource`. Optional on every Mittel entry; the picker offers exactly this list. */
export type DeploymentMittelSource = In<'MittelSource'>

/** The Mittel section (backend `MittelConfig`).
 *  - `catalogue`: station catalogue offered first in the `+ Mittel` picker
 *  - `sources`: sources (vehicles/depot/…) offered when attributing a material to where it came from
 *  - `units`: common unit suggestions for custom («Anderes Mittel») entries; free text always allowed */
export type DeploymentMittel = In<'MittelConfig'>

/** What the server derives from its environment (backend `ConfigIntegrations`), response-only.
 *  The flags are named *Configured (NOT *Enabled).
 *  - `sttConfigured`: STT engine reachable (env stt_base_url) — gates the player's Transkribieren button
 *  - `cartoBasemapKey`: CARTO Basemaps browser key; public by design and restricted to deployment domains
 *  - `microsoftLoginConfigured`: «Mit Microsoft anmelden» is set up (backend auth/microsoft) — gates
 *    the login screen's button */
export type DeploymentIntegrations = In<'ConfigIntegrations'>

/** The provider behind one domain (personnel / alarms / vehicles), backend `ProviderCapability`. */
export type ProviderCapability = In<'ProviderCapability'>

/** One registered provider (backend `ProviderRegistration`). */
export type ProviderRegistration = In<'ProviderRegistration'>

/**
 * The name to put in front of a user when a sentence has to NAME the source — «übernimm einen
 * Divera-Alarm», «Nicht mehr in Divera». `null` when this station has no such provider.
 *
 * ⚠️ Copy must never hard-code «Divera». It is one alarm source among several (the app went
 * provider-neutral for exactly this reason), and a station running on something else — or on
 * nothing, entering every Einsatz by hand — was being told to take an alarm from a product it
 * does not have. The neutral sentence is the DEFAULT and the provider variant is the exception,
 * so a new provider costs nothing and an unconfigured station is never sent looking.
 *
 * ⚠️ Gated on the `pool` CAPABILITY, not on `configured` alone. The sentence this feeds says
 * «übernimm einen X-Alarm», and only a source with a pool HAS an alarm to take: a station on
 * the generic webhook (`generic-webhook · auto-open · lifecycle`) never sees one, because its
 * Einsätze open by themselves. Naming that source pointed the operator at an affordance the
 * app does not render — the same mistake as the hard-coded «Divera», one level down.
 * `admin/DataView` gates its Alarmquelle panel on the identical capability.
 */
export function alarmProviderName(): string | null {
  const i = getDeploymentConfig().integrations
  const p = i?.alarms
  if (p?.configured && p.provider && p.capabilities?.includes('pool')) return providerLabel(p.provider)
  // legacy flag, still served by older backends that predate the provider registry
  return !p?.provider && i?.diveraConfigured ? providerLabel('divera') : null
}

/** …the same for the roster's source — «Mit X abgleichen», «Nicht mehr in X». */
export function personnelProviderName(): string | null {
  const i = getDeploymentConfig().integrations
  const p = i?.personnel
  if (p?.configured && p.provider) return providerLabel(p.provider)
  return i?.diveraConfigured ? providerLabel('divera') : null
}

/** Display label for a provider slug ('divera' → 'Divera'); the slug stays the wire format. */
export const providerLabel = (slug: string): string =>
  slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : slug

/** One Objektplan module of the catalogue (backend `ModuleConfig`): its tile display + the
 *  importer's parsing rule. The frontend uses only the display fields. */
export type DeploymentModule = In<'ModuleConfig'>

export type ModuleAlignment = NonNullable<DeploymentModule['alignment']>

/** The station's choice for a sheet: `auto` = the server proposes a fit (admin approves it,
 *  the field may ask for one), `manual` = reference points by hand only, `none` = never on the
 *  map. Unset means auto for Modul 1/2/2-3 and none otherwise; a family sub-slot
 *  (`modul5-wasser1`) inherits its family's entry. Mirrors `module_alignment` in the backend —
 *  keep the two in step, the worker and the field chip must agree. */
export function moduleAlignment(modules: DeploymentModule[] | null | undefined, planId: string): ModuleAlignment {
  const list = modules && modules.length ? modules : DEFAULT_MODULES
  const entry = list.find((m) => m.id === planId) ?? list.find((m) => m.family && planId.startsWith(`${m.id}-`))
  if (entry?.alignment) return entry.alignment
  return planId === 'modul1' || planId === 'modul2' || planId === 'modul2-3' ? 'auto' : 'none'
}

/** The national default Objektplan module catalogue — mirrors the backend's
 *  `EXAMPLE_CONFIG['modules']` in `app/admin_config.py`. A deployment that doesn't override
 *  `modules` runs on exactly these, so the admin viewer shows them as the in-force catalogue
 *  ("die mitgelieferten Standard-Module") rather than an empty "nothing configured" state.
 *  Keep in sync with the backend list. */
export const DEFAULT_MODULES: DeploymentModule[] = [
  { id: 'modul1', code: 'M1', title: 'Übersicht', order: 1, orientation: 'portrait', match: String.raw`modul\s*1(?!\s*[-–/]\s*\d)`, alignment: 'auto' },
  { id: 'modul2', code: 'M2', title: 'Umgebung', order: 2, match: String.raw`modul\s*2(?!\s*[-–/]\s*\d)`, alignment: 'auto' },
  { id: 'modul3', code: 'M3', title: 'Objektplan', order: 3, match: String.raw`modul\s*3(?!\s*[-–/]\s*\d)` },
  { id: 'modul2-3', code: '2/3', title: 'Umgebung & Objekt', order: 4, match: String.raw`modul\s*2\s*[-–/]\s*3`, combinedWith: ['modul2', 'modul3'], alignment: 'auto' },
  // Modul 6 = Geschosspläne: a reference PDF you SCROLL, not annotate (building annotation lives on
  // the interactive Gebäude floor-stack) — so it opens in the plain multi-page viewer by default.
  { id: 'modul6', code: 'M6', title: 'Gebäudepläne', order: 6, orientation: 'portrait', viewer: true, match: String.raw`modul\s*6` },
  // The sub-slot capture takes a trailing number, so «Modul 5 - Wasser 1» and
  // «Modul 5 - Wasser 2» are two plans rather than one overwriting the other. Must stay
  // identical to MODULE_RULES in fwo-schlühü's backend/tools/hub_client.py — the two
  // decide what a plan is CALLED, and a divergence puts the same sheet under two ids
  // with no error anywhere.
  { id: 'modul5', code: 'M5', title: 'Spezialpläne', order: 5, family: true, match: String.raw`modul\s*5(?:\s*[-–—]\s*([0-9A-Za-zÄÖÜäöü]+(?:\s+\d+)?))?` },
  // «Modul 5 – Zusatz» is supplementary documentation (evacuation notes, tenant lists): read,
  // never marked up – so it opens in the plain scrolling viewer like Modul 6 (Bastian, 14.09.2026).
  // The other sub-slots (Wasser, PV) stay the station's call through its own catalogue.
  { id: 'modul5-zusatz', code: 'ZUS', title: 'Zusatz', order: 5, viewer: true, match: String.raw`modul\s*5\s*[-–—/]\s*zusatz` },
  { id: 'modul4', code: 'M4', title: 'Spezialplan', order: 7, match: String.raw`modul\s*4` },
]

/** The sections whose client type differs from the server's (see the aliases above). */
type RetypedSections =
  | 'identity' | 'map' | 'fleet' | 'doctrine' | 'roster' | 'journal' | 'alarms' | 'report' | 'setup'
  | 'sharepoint' | 'objectVisits' | 'access'

/** The whole config document as `GET /api/config` answers it (backend `DeploymentConfigOut`). */
export interface DeploymentConfig extends Omit<In<'DeploymentConfigOut'>, RetypedSections> {
  identity?: DeploymentIdentity
  map?: DeploymentMap
  fleet?: DeploymentFleet
  doctrine?: DeploymentDoctrine
  roster?: DeploymentRoster
  /** journal composer: station Textbausteine (quick phrases); empty → app defaults */
  journal?: LegacyNull<In<'JournalConfig'>, 'quickPhrases'>
  /** station alarm groups for the Alarmierungs-/Ausrückzeiten grid — empty hides it */
  alarms?: LegacyNull<In<'AlarmsConfig'>, 'groups'>
  /** Einsatzrapport form presets (backend `ReportConfig`).
   *  - `partnerOrgs`: the Partnerorganisationen checkbox row
   *  - `hoursRounding`: how the bracketed Einsatzstunden figure rounds — see
   *    lib/attendanceHours · roundedMinutes
   *  - `attendanceMergeGapMin`: how short a break still counts as ONE stretch on the
   *    Personalblatt — see lib/attendanceIntervals · mergeCloseBlocks. 0 switches merging off entirely.
   *  - `links`: the station's own paperwork as links on the Rapport — see lib/reportLinks. Empty or
   *    absent = the section does not exist on this deployment's Rapport at all. */
  report?: LegacyNull<Omit<In<'ReportConfig'>, 'hoursRounding'>, 'partnerOrgs' | 'attendanceMergeGapMin' | 'links'> & {
    hoursRounding?: LegacyNull<In<'HoursRoundingConfig'>, 'stepMin' | 'graceMin'> | null
  }
  /** Rows of the «Einrichtung» card this station ticked off by hand. Some rows can never
   *  become true on derived facts alone — a station happy with the built-in vehicles never
   *  writes `fleet.vehicles` — so a tick is the escape hatch, and it lives in the synced
   *  document rather than on the device (backend · schemas.SetupConfig). */
  setup?: LegacyNull<In<'SetupConfig'>, 'acknowledged'>
  /** Which SharePoint folders this deployment pulls, and how often. Written as config-as-code,
   *  read here — /admin shows it and never edits it. */
  sharepoint?: LegacyNull<Omit<In<'SharePointConfig'>, 'sources'>, 'intervalMinutes'> & {
    sources?: DeploymentSharePointSource[] | null
  }
  /** Objektbesuche (docs/object-visits.md · «Deployment config»). Off unless `enabled`. */
  objectVisits?: DeploymentObjectVisits | null
  /** how far back a `viewer` account reads (CONFIGURATION.md §1f) – the SERVER enforces it; the
   *  app only says it, under «Alle Einsätze» (HistoryPanel · windowDays) */
  access?: LegacyNull<In<'AccessConfig'>, 'viewerHistoryDays'>
  /** The Einsatz Kategorien, category key → the German label stored on the incident, in picker
   *  order. Response-only and derived (backend · divera.CATEGORY_LABELS): the one copy. */
  categoryLabels?: Record<string, string>
  /** Opaque version token of the document the SERVER holds, off GET/PUT. Sent back as
   *  `If-Match` on the next save, so a tab holding an hour-old draft is refused instead of
   *  silently reverting whatever anybody changed since (backend · api/config · put_config).
   *  Response-only: the backend ignores it on the way in, and the editor never edits it.
   *  Only a session's answer carries it — see `hasStationConfig`. */
  version?: string | null
  /** On the answer a caller WITHOUT a session gets, and on no other: it holds the public parts
   *  alone (backend api/config · PUBLIC_PARTS). Never kept — see `mergePartial`. Client-side
   *  only: the schema does not name it. */
  partial?: true
}

/** One place a visit is filed to, one-way (docs/object-visits.md · «Delivery»; backend
 *  `ObjectVisitDestination`).
 *  - `timing`: `every-sync` files every ready revision (drafts too), `completed` only completed ones
 *  - `locationFolder`: where a visit at a place (no object) is filed, below `root` (default
 *    «Allgemeine Meldungen/{date} {checklist} ({short})») */
export type ObjectVisitDestination = LegacyNull<
  In<'ObjectVisitDestination'>,
  'siteUrl' | 'root' | 'objectFolder' | 'visitFolder' | 'locationFolder'
>

/** The Objektbesuche module (backend `ObjectVisitsConfig`).
 *  - `captureRoles`: account roles that may capture; the rest read (default editor + el)
 *  - `lockAfterHours`: hours a completed visit may still be corrected before it goes view-only
 *    (default 24, 0 = at once, null = never locks). The SERVER enforces it — see objectVisits/lock.
 *  - `proposalFields`: the fields a Korrekturvorschlag can name (opaque ids for the organizer) */
export type DeploymentObjectVisits = LegacyNull<
  Omit<In<'ObjectVisitsConfig'>, 'destinations'>,
  'enabled' | 'captureRoles' | 'proposalFields'
> & { destinations?: ObjectVisitDestination[] | null }

/** One station alarm group (backend `AlarmGroup`). `color` is a display hint on paper/form
 *  ('Rot', 'Grün', …); `tagespikett` marks the day-duty group (drives the derived Tagespikett flag). */
export type AlarmGroup = In<'AlarmGroup'>

import { apiGet } from './api'
import { idbGet, idbSet, idbUpdate } from './idb'
import { lv95ToWgs84 } from './geo'
import { appConfig } from '../config/appConfig'
import { DEFAULT_ATTENDANCE_MERGE_GAP_MIN } from './attendanceIntervals'
import type { LayerDef, PlanDocument } from '../types'

const CACHE_KEY = 'kp-front-deployment-config'

// Module-level resolved singleton. Read sites call getDeploymentConfig() which returns
// this — it stays {} until loadDeploymentConfig() resolves at boot (before first render),
// so an early read is always safe (every field is optional → callers fall back to appConfig).
let resolved: DeploymentConfig = {}
/** What this device holds of the station's config: the answers of `/api/config`, and what goes
 *  to the offline copy. `resolved` is this plus `pageParts`. */
let stored: DeploymentConfig = {}
/** Parts the PAGE read with a credential of its own — the Erfassungs-Poster's token
 *  (`applyCaptureConfig`). In memory only: they are laid over every later answer and never
 *  written to the offline copy, which belongs to the device and outlives the page. */
let pageParts: DeploymentConfig | null = null
// Config can be loaded twice during demo boot: an anonymous request starts before first paint,
// then authentication immediately asks again for the session-only capabilities. A slow first
// response must never overwrite the newer authenticated one.
let loadGeneration = 0
/** The read that is on its way, if any (`ensureSessionConfig` waits for it). */
let pendingLoad: Promise<DeploymentConfig> | null = null
/** Whether the last answer that landed came with a session (was not `partial`). */
let lastAnswerHadSession = false

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** `part` laid over `base`: objects merge key by key, everything else (lists, values, null) is
 *  taken from `part`. A key `part` does not hold stays as `base` has it. */
function overlay(base: unknown, part: unknown): unknown {
  if (!isRecord(base) || !isRecord(part)) return part
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(part)) out[key] = overlay(base[key], value)
  return out
}

/**
 * Lay a PARTIAL answer over the copy this device holds.
 *
 * A partial answer holds a few parts of the document and nothing else: the public parts a caller
 * without a session gets from `/api/config`, or the Erfassungs-Poster's parts (`/api/capture/
 * config`). What it does not hold was WITHHELD, not removed. Storing it in place of the copy
 * would leave a tablet whose session ran out with no fleet, the shipped Atemschutz numbers and
 * no map layers — also offline, until the next read with a session.
 * So the parts it holds are updated (a new logo or app name shows at once) and the rest stays.
 */
export function mergePartial(prev: DeploymentConfig, part: DeploymentConfig): DeploymentConfig {
  const { partial: _marker, ...parts } = part
  // `overlay` works on plain JSON; both sides are config documents, so the result is one too
  return overlay(prev, parts) as DeploymentConfig
}

const listeners = new Set<() => void>()
// the page's own parts `resolved` was last built with
let resolvedParts: DeploymentConfig | null = null

/** The one place the config changes: `stored` is what the device holds, `resolved` what read
 *  sites see (the page's own parts laid over it). Tells the `subscribeDeploymentConfig`
 *  listeners when either input is a new object; the same two objects again tell nobody.
 *  ⚠️ By reference, not by `version`: that is a hash of the STORED document, and an answer also
 *  carries what the server derives (`integrations`, `categoryLabels`), which can change under
 *  the same version. A fresh answer with the same content tells the listeners once. */
function setStored(next: DeploymentConfig): void {
  if (next === stored && pageParts === resolvedParts) return
  stored = next
  resolvedParts = pageParts
  resolved = pageParts ? mergePartial(stored, pageParts) : stored
  // a listener that throws must not break the load, which never throws
  listeners.forEach((l) => { try { l() } catch { /* the listener's own failure */ } })
}

/** Calls `listener` whenever the resolved config changes (a late answer, a session's answer, the
 *  admin editor's read). Returns the unsubscribe. With `getDeploymentConfig` as the snapshot it
 *  is a `useSyncExternalStore` source: a component that must show a late answer at once, with
 *  nothing else rendering it, subscribes. */
export function subscribeDeploymentConfig(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function readCache(): Promise<DeploymentConfig | null> {
  return idbGet<DeploymentConfig>(CACHE_KEY).then((v) => (v && typeof v === 'object' ? v : null))
}

/**
 * Fetch the deployment override blob from `/api/config`, cache it for offline, and store it in
 * the module singleton. NEVER throws — a failed fetch (offline, server down, misconfigured) must
 * never white-screen the app; it simply means unbranded appConfig defaults. On a network error
 * we fall back to the last cached value if present, else `{}`.
 *
 * A session's answer is the document and REPLACES what the device holds: a Formular link or a
 * basemap key the station removed goes away here too. An answer without a session is `partial`
 * and is merged over it (`mergePartial`).
 */
export function loadDeploymentConfig(): Promise<DeploymentConfig> {
  const load = fetchDeploymentConfig()
  pendingLoad = load
  void load.then(() => { if (pendingLoad === load) pendingLoad = null })
  return load
}

async function fetchDeploymentConfig(): Promise<DeploymentConfig> {
  const generation = ++loadGeneration
  try {
    const cfg = await apiGet<DeploymentConfig>('/api/config')
    const fetched = cfg && typeof cfg === 'object' ? cfg : {}
    let next = fetched
    if (fetched.partial) {
      // what this device last knew — the singleton, or on a cold boot the offline copy
      const prev = Object.keys(stored).length ? stored : (await readCache()) ?? {}
      next = mergePartial(prev, fetched)
    }
    if (generation === loadGeneration) {
      setStored(next)
      lastAnswerHadSession = !fetched.partial
      // The durable copy for an offline boot. A session's answer replaces it. A partial answer
      // is merged into the copy AS IT IS NOW: another tab may have stored a newer document
      // since this tab read its own, and writing this tab's snapshot back would undo that.
      if (fetched.partial) void idbUpdate<DeploymentConfig>(CACHE_KEY, (current) => mergePartial(current ?? {}, fetched))
      else void idbSet(CACHE_KEY, stored)
    }
    return next
  } catch {
    // network / server failure — keep what this page already holds; only a page that holds
    // nothing yet falls back to the cached value (offline tablets), else empty. Replacing a held
    // document with the cache could swap the station's config for a poorer copy (public parts).
    if (Object.keys(stored).length) return stored
    const cached = (await readCache()) ?? {}
    if (generation === loadGeneration) setStored(cached)
    return cached
  }
}

/**
 * Called once a session is known to exist (lib/auth, after `/me` answered): read the config
 * again unless the last answer already came with a session. The boot read is sent before the
 * session exists on a link page, and before a first login; its answer is then `partial`, the
 * public parts only. Waits for a read that is still on its way first, so its late partial
 * answer cannot land after this check. NEVER throws.
 */
export async function ensureSessionConfig(): Promise<void> {
  await pendingLoad
  if (!lastAnswerHadSession) await loadDeploymentConfig()
}

/** True when this device holds the station's document and not only the public parts: only a
 *  session's answer carries `version`, and a partial answer never takes it away. A device
 *  without it has no fleet, no map layers and the shipped Atemschutz numbers. */
export function hasStationConfig(): boolean {
  return !!stored.version
}

/** An answer the /admin editor read itself (`GET /api/config` with the admin session) becomes
 *  the runtime config, so its views read ranks, modules and the basemap key from the document
 *  the editor shows. No second request, and nothing is written to the offline copy here. */
export function adoptSessionConfig(cfg: DeploymentConfig): void {
  loadGeneration++ // a read that is still on its way was sent earlier and must not land over this
  setStored(cfg)
  lastAnswerHadSession = true
}

/** The Erfassungs-Poster's parts (`GET /api/capture/config`, read with the poster token), so the
 *  form's pickers and its Rapport-PDF read them like every other surface. They stay over every
 *  later answer of this page (a slow boot read that lands or fails afterwards) and never reach
 *  the offline copy. */
export function applyCaptureConfig(parts: DeploymentConfig): void {
  pageParts = parts
  setStored(stored)
}

/**
 * The boot read, awaited BEFORE `createRoot`: for as long as it is pending the operator looks at
 * the static boot cover with nothing to tap. NEVER throws.
 *
 * **A device that has booted before renders from its cached copy at once** and refreshes in the
 * background (cold-start sweep 01.11.2026). Waiting for the network first put a whole round trip –
 * on a phone waking its radio often a second or more – in front of every launch, for a document
 * that changes a few times a year. The fresh answer lands in the singleton (read sites pick it up
 * on their next render – a `subscribeDeploymentConfig` listener at once –, a value read once at
 * mount on the next launch) and is handed to
 * `onFresh`, which re-applies the branding. The locale switches from the next launch.
 *
 * **A first boot** (no cache) races the network against `budgetMs`. Past the budget it resolves
 * with what is there (`{}`) and lets the load keep running: a usable app with default chrome beats
 * a perfectly branded wait. The late answer still goes to `onFresh` unless a newer load started
 * meanwhile, so this page load takes the station's branding once it lands (a first visit is when a
 * device adds the app to its home screen).
 */
export async function bootDeploymentConfig(
  budgetMs: number,
  onFresh: (cfg: DeploymentConfig) => void,
): Promise<DeploymentConfig> {
  const cached = await readCache()
  if (cached) {
    setStored(cached)
    void loadDeploymentConfig().then(onFresh)
    return cached
  }
  const load = loadDeploymentConfig()
  const generation = loadGeneration
  let timer: ReturnType<typeof setTimeout> | undefined
  const budget = new Promise<'timeout'>((res) => { timer = setTimeout(() => res('timeout'), budgetMs) })
  const winner = await Promise.race([load, budget])
  clearTimeout(timer)
  if (winner !== 'timeout') return winner
  // only while no newer load has started: a stale answer must not brand over a fresher one
  void load.then((cfg) => { if (generation === loadGeneration) onFresh(cfg) })
  return resolved
}

/** The Einsatz wizard's Kategorie picker: the server's German labels, in its order. These are
 *  the stored VALUES (`incident.type`); the option text is translated through
 *  `copy.intake.kategorienLabels`. Empty until a config that carries them has loaded – the
 *  wizard then sends no category and the server derives one. */
export function incidentCategories(): string[] {
  return Object.values(resolved.categoryLabels ?? {})
}

/** Synchronous accessor returning the resolved singleton ({} until loadDeploymentConfig
 *  resolves). The PRIMARY read path — config resolves before first render, so read sites
 *  do `getDeploymentConfig().X ?? appConfig.X`. */
export function getDeploymentConfig(): DeploymentConfig {
  return resolved
}

/**
 * Atemschutz doctrine numbers, resolved deployment override → appConfig national default.
 * THE read path for every doctrine number — read sites must not consult `appConfig.atemschutz`
 * directly for these (that skips the station's config). Call inside a component/function, not
 * at module level: a module-level capture would freeze the pre-boot empty config.
 */
export function atemschutzDoctrine() {
  const d = resolved.doctrine ?? {}
  const a = appConfig.atemschutz
  const alarmBar = d.alarmBar ?? a.alarmBar
  // A zero line is reserved for the public demo and disables BOTH pressure alarms. For a
  // working line, keep the shipped Rückzug default but never let it sit above the active line:
  // that would make a withdrawing Trupp alarm earlier than one still going in.
  const alarmBarRueckzug = alarmBar === 0
    ? 0
    : Math.min(d.alarmBarRueckzug ?? a.alarmBarRueckzug, alarmBar)
  return {
    pressureStep: d.pressureStep ?? a.pressureStep,
    pressureMax: d.pressureMax ?? a.pressureMax,
    defaultPressureBar: d.defaultPressureBar ?? a.defaultPressureBar,
    entryPressureMin: d.entryPressureMin ?? a.entryPressureMin,
    alarmBar,
    alarmBarRueckzug,
    contactIntervalMin: d.contactIntervalMin ?? a.contactIntervalMin,
    contactGraceSec: d.contactGraceSec ?? a.contactGraceSec,
    defaultFunkkanal: d.defaultFunkkanal ?? a.defaultFunkkanal,
    // unset falls back to the station's (then the shipped) AS channel — one channel unless split
    defaultFunkkanalEinfach: d.defaultFunkkanalEinfach ?? d.defaultFunkkanal ?? a.defaultFunkkanal,
    funkkanalMin: d.funkkanalMin ?? a.funkkanalMin,
    funkkanalMax: d.funkkanalMax ?? a.funkkanalMax,
    cylinderLiters: d.cylinderLiters ?? a.cylinderLiters,
    estConsumptionLPerMin: d.estConsumptionLPerMin ?? a.estConsumptionLPerMin,
  }
}

/** How far (m) the auto-surfaced object may lie from the Einsatzadresse before the Plan warns
 *  that it is only the nearest one – the station's doctrine, else the shipped 25 m. */
export function nearbyObjectWarnM(): number {
  return resolved.doctrine?.nearbyObjectWarnM ?? appConfig.defaults.nearbyObjectWarnM
}

/** The bounds of `map.offlineRadiusM` (backend schemas · MapConfig) and its default. */
export const OFFLINE_RADIUS_M = { min: 500, max: 3000, default: 1200 } as const

/** The box (half-width, m) every device caches around an Einsatz for offline use, and crops the
 *  Leitungskataster layers to (workspace/useOfflinePrefetch) – the station's `map.offlineRadiusM`,
 *  else the shipped 1200 m. A station setting since 13.11.2026 (PLACE.7): how much of the Wehr's
 *  area is ready offline is not a choice for each device. Out-of-range values (the backend
 *  bounds them, 500–3000) never reach here as anything but the default. */
export function offlineRadiusM(): number {
  const r = resolved.map?.offlineRadiusM
  return typeof r === 'number' && r >= OFFLINE_RADIUS_M.min && r <= OFFLINE_RADIUS_M.max ? r : OFFLINE_RADIUS_M.default
}


/**
 * The station's colour per Atemschutz-Auftrag (auftrag id → colour) — the colour a Trupp with
 * that order starts in. Empty by default: out of the box a Trupp's colour means IDENTITY (each
 * one different), and a station that would rather read the Lage by ROLE («alle Löschtrupps rot»)
 * configures it here. Either way the per-Trupp pick still wins (see Trupp.color).
 */
export function atemschutzAuftragColors(): Record<string, string> {
  const c = resolved.doctrine?.auftragColors
  return c && typeof c === 'object' ? c : {}
}

/**
 * The Ausrüstung a Trupp can be sent in with (types · Trupp.equipment) — the station's own list
 * (`doctrine.equipment`) where one is configured, else the shipped default. THE read path, like
 * `atemschutzDoctrine()`: nothing reads `appConfig.atemschutz.equipment` directly. Entries
 * without an id or a label are dropped at the boundary, and a list that is empty after that
 * falls back to the default rather than offering nothing.
 */
export function atemschutzEquipment(): { id: string; label: string }[] {
  const own = (resolved.doctrine?.equipment ?? []).filter((e) =>
    !!e && typeof e === 'object' && typeof e.id === 'string' && e.id.trim() !== '' && typeof e.label === 'string' && e.label.trim() !== '')
  return own.length ? own : appConfig.atemschutz.equipment
}

/**
 * How the station spells crew names. Default `'last-first'` — that is what the Divera sync
 * writes and how a Feuerwehr list is sorted and called out. Everything that DISPLAYS a name
 * gets it from the backend already in this order; this accessor exists for the few places
 * that have to take a name APART again (abbreviating for a chip, sorting a local list).
 */
/**
 * How short a break between two recorded presence blocks still reads as one stretch on the
 * Rapport, in minutes (see lib/attendanceIntervals · mergeCloseBlocks). Default 15.
 *
 * A station number, not a per-incident one: whether a ten-minute gap is «a break» or «two
 * deployments» is a Weisung that has to mean the same on every sheet the Wehr files. `0` prints
 * every recorded block exactly as recorded.
 */
export function attendanceMergeGapMin(): number {
  const v = resolved.report?.attendanceMergeGapMin
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_ATTENDANCE_MERGE_GAP_MIN
}

/**
 * The station's «Formulare & Links» for the Rapport, gated at the boundary: a row without a
 * title, without an id or without an openable http(s) URL is not a link anybody could use, so
 * it is dropped here rather than rendered as a dead row on the Rapport (see lib/reportLinks).
 * An empty result means the section does not appear at all.
 */
export function reportLinks(): ReportLink[] {
  return (resolved.report?.links ?? []).filter((l) =>
    !!l && !!l.id?.trim() && !!l.title?.trim() && isOpenableUrl(l.url ?? ''))
}

/** The Objektbesuche module as this device knows it: on/off and who may capture. The catalogue's
 *  own `canCapture` is the server's word and wins where it is known (objectVisits/catalogue). */
/** The station's object categories for «Karte & Objekte» (`map.objectCategories`, raw — read
 *  through lib/karte/categories · categoryRules). */
export function objectCategoryRules(): ObjectCategoryRule[] {
  const raw = resolved.map?.objectCategories
  return Array.isArray(raw) ? raw : []
}

/** The window a completed Objektbesuch may still be corrected in, where the config names none —
 *  what /admin shows in an empty field (backend `schemas.ObjectVisitsConfig.lockAfterHours`). */
export const DEFAULT_VISIT_LOCK_HOURS = 24

// ⚠️ `lockAfterHours` is deliberately NOT read here: the lock is the server's rule and every
// visit carries the `lockedAt` it produced (objectVisits/lock). Only /admin edits the number.
export function objectVisitsConfig(): { enabled: boolean; captureRoles: string[] } {
  const ov = resolved.objectVisits
  const roles = Array.isArray(ov?.captureRoles) ? ov.captureRoles.filter((r) => typeof r === 'string') : null
  return { enabled: ov?.enabled === true, captureRoles: roles ?? ['editor', 'el'] }
}

/** The general folder a visit at a place goes to — the first segment of the first enabled
 *  destination's `locationFolder` («Allgemeine Meldungen»); null without a destination (the
 *  visit then stays in KP Front and its export). For the «Ort» card's «Ablage» line only — the
 *  server files (object_visit_delivery · folder_segments). */
export function placeFilingFolder(): string | null {
  const dest = (resolved.objectVisits?.destinations ?? []).find((d) => d && d.enabled !== false)
  if (!dest) return null
  const pattern = (dest.locationFolder ?? '').trim() || 'Allgemeine Meldungen/{date} {checklist} ({short})'
  return pattern.replace(/\\/g, '/').split('/').map((p) => p.trim()).find(Boolean) ?? null
}

export function rosterNameOrder(): 'last-first' | 'first-last' {
  return resolved.roster?.nameOrder === 'first-last' ? 'first-last' : 'last-first'
}

/**
 * The station's display name for brand lockups (login, boot splash, empty state).
 * Falls back to the product name when a deployment hasn't set its identity, so every
 * surface reads the same wordmark — never the code-default `appConfig.appName`.
 */
export function deploymentName(): string {
  return resolved.identity?.appName ?? 'KP Front'
}

/**
 * The home-screen label for `appName` – the twin of the served manifest's `short_name`
 * (backend/app/webmanifest.py · _short_name), so the iOS label (apple-mobile-web-app-title,
 * set by applyDeploymentBranding) reads the same as the Android one. Keep the two in step.
 * Over 12 characters a «<Rolle> <Ort>» name keeps its last word; failing that it is cut.
 * Lengths count characters (code points) as Python does, so a cut never splits an emoji.
 * A blank name is the product's own label.
 */
export function homeScreenLabel(appName: string | null | undefined): string {
  const name = [...(appName ?? '').trim()]
  if (name.length === 0) return 'KP Front'
  if (name.length <= HOME_LABEL_MAX) return name.join('')
  const last = [...(name.join('').split(/\s+/).pop() ?? '')]
  return last.length <= HOME_LABEL_MAX ? last.join('') : name.slice(0, HOME_LABEL_MAX).join('').trimEnd()
}
const HOME_LABEL_MAX = 12

/**
 * Compact-address display: strip a locality (the deployment's own town) from an address.
 * In a single-town deployment every list row repeats «Oberwil (BL), …» — pure noise; an
 * OUT-of-town address keeps its town and thereby stands out. Handles both source formats:
 * the Divera prefix («Oberwil (BL), Grenzweg 1») and the swisstopo suffix
 * («Grenzweg 3, 4104 Oberwil»). Pure — the config-bound wrapper is shortAddress below.
 */
export function stripLocality(address: string, locality: string | null | undefined): string {
  // locality config is free-form («4104 Oberwil BL», «Oberwil (BL)») — reduce to the town
  // name by dropping PLZ + canton tokens
  const town = (locality ?? '')
    .replace(/\([A-Z]{2}\)/g, '')
    .split(/[\s,]+/)
    .filter((t) => t && !/^\d{4,5}$/.test(t) && !/^[A-Z]{2}$/.test(t))
    .join(' ')
    .trim()
  if (!town) return address
  const t = town.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const stripped = address
    .replace(new RegExp(`^${t}(\\s*\\([A-Z]{2}\\)|\\s+[A-Z]{2})?\\s*,\\s*`, 'i'), '')
    .replace(new RegExp(`\\s*,?\\s*(\\d{4,5}\\s+)?${t}(\\s*\\([A-Z]{2}\\)|\\s+[A-Z]{2})?\\s*$`, 'i'), '')
    .trim()
  return stripped || address
}

/**
 * stripLocality against the deployment's configured home town (map.geocoder.defaultLocality).
 * For compact LIST rows and banners only — Einsatzdaten, Rapport, and the ReviewBanner's
 * address check keep the full address (formal record / verification surfaces).
 */
export function shortAddress(address: string | null | undefined): string | null {
  if (!address) return null
  return stripLocality(address, resolved.map?.geocoder?.defaultLocality)
}

/** True on demo deployments — drives the persistent DEMO ribbon. Off for real stations. */
export function isDemoMode(): boolean {
  return resolved.identity?.demoMode === true
}

/** Optional demo note (e.g. login credentials / reset cadence), shown on the login screen.
 *  Only while demoMode is ON: the note is independent config, so a station that started from
 *  the demo dataset and switched demo mode off kept announcing «PIN 000000 für alle» on its
 *  real login screen. The field stays (it comes back with demoMode); it is just not shown. */
export function demoNote(): string | null {
  if (!isDemoMode()) return null
  const n = resolved.identity?.demoNote
  return n && n.trim() ? n : null
}

/**
 * What the menu button at the top left of «Karte & Objekte» wears (review round 5, owner: the
 * station's short name or its mark instead of «Einsätze»): the uploaded brandmark (`assets.logo`
 * — only an UPLOADED one, never the bundled favicon fallback, which is KP Front's and not the
 * station's) and `identity.shortName`. Both null → the caller draws a neutral menu symbol.
 */
export function deploymentMenuMark(): { mark: string | null; short: string | null } {
  const id = resolved.identity
  const short = id?.shortName?.trim()
  return { mark: id?.assets?.logo || null, short: short || null }
}

/**
 * The station's brand logo for the brand lockups (login, empty state). Falls back to the
 * bundled favicon when a deployment hasn't uploaded one, so every surface shows the same mark.
 */
export function deploymentLogo(): string {
  return resolved.identity?.assets?.logo ?? '/favicon.svg'
}

/**
 * The station's default map centre as WGS84 `[lng, lat]`, or null if unconfigured. Prefers
 * the WGS84 `center`; else converts LV95 `centerLv95` (the backend rejects both set). Used to
 * anchor surfaces that open without an incident yet — e.g. the intake map-picker — on the
 * brigade's own area instead of a neutral country-centroid fallback.
 */
export function deploymentDefaultCenter(): [number, number] | null {
  const dv = resolved.map?.defaultView
  // the schema says «a list of numbers»; the map needs its first two, both finite
  const pair = (c: number[] | null | undefined): [number, number] | null =>
    c && Number.isFinite(c[0]) && Number.isFinite(c[1]) ? [c[0], c[1]] : null
  const wgs = pair(dv?.center)
  if (wgs) return wgs
  const lv95 = pair(dv?.centerLv95)
  return lv95 ? lv95ToWgs84(lv95[0], lv95[1]) as [number, number] : null
}

/**
 * The per-station reference layers (hydrants, Leitungskataster, canton WMS, …) as renderable
 * `LayerDef`s, derived from the deployment config. These are STATION DATA — they live in the
 * config/reference store, never bundled in the repo — so `deriveInitial` appends them to the
 * built-in app layers (base maps + operational Lage layers). All start hidden; the operator
 * toggles them in the Ebenen panel. Empty when no station has loaded any (fresh OSS deploy).
 *
 * Two shapes (`kind`): a `geojson` layer carries a same-origin `geojson` URL (the reference
 * store, e.g. `/api/reference/geo:hydrant`, written by `admin_geodata load`); a `wms`/`wmts`
 * layer carries raster `tiles` template(s). Entries missing their required source are skipped.
 */
export function referenceLayersFromConfig(): LayerDef[] {
  return mapReferenceLayers(resolved.referenceLayers)
}

/** The station's configured Objektplan module tiles → `PlanDocument[]` (display only), sorted by
 *  `order`. Empty when `modules` is unconfigured (caller keeps the bundled catalog). Generative
 *  families (`family`) are skipped — their tiles are synthesized data-driven from the backend. */
export function modulesFromConfig(): PlanDocument[] {
  const mods = resolved.modules
  if (!Array.isArray(mods) || mods.length === 0) return []
  return mods
    .filter((m) => m.id && !m.family)
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((m) => ({
      id: m.id,
      code: m.code ?? m.id,
      title: m.title ?? '',
      subtitle: m.subtitle ?? '',
      imageUrl: '',
      orientation: m.orientation ?? 'landscape',
      ...(m.icon ? { icon: m.icon } : {}),
      ...(m.viewer ? { viewer: true } : {}),
    }))
}

/** A numbered sub-slot sibling → the slot it is a copy of: `modul5-wasser2` → `modul5-wasser`.
 *  `\D+` after the module number keeps a combined sheet out (`modul2-3` has no word part), and
 *  the bare `modul5` never matches, so neither can lose its own entry. */
const SUB_SLOT_SIBLING = /^(modul\d+-\D+)\d+$/

/** Whether a resolved plan slot is viewer-only (plain PDF, no drawing). Checks the exact module
 *  config, then the slot a numbered sibling belongs to, else a `family` module whose id is the
 *  slot's prefix (modul5 → modul5-pv). False when unconfigured. */
export function moduleViewer(id: string): boolean {
  // fall back to the national defaults when the deployment didn't configure modules, so the
  // built-in viewer flags (e.g. Modul 6 = scroll-only) still apply.
  const mods = Array.isArray(resolved.modules) && resolved.modules.length ? resolved.modules : DEFAULT_MODULES
  const exact = mods.find((m) => m.id === id && !m.family)
  if (exact) return !!exact.viewer
  // ⚠️ An object with «Wasser 1» AND «Wasser 2» holds them as `modul5-wasser1`/`modul5-wasser2`
  // (useObjectPlans · normModule keeps the trailing number, or the second waterplan overwrites
  // the first). The catalogue configures the SLOT — `modul5-wasser` — so without this step the
  // numbered siblings fall past their own entry onto the family default and open viewer-only:
  // no annotation surface, and no «Karte verknüpfen» at all (Whiteboard · canGeoref).
  const base = SUB_SLOT_SIBLING.exec(id)?.[1]
  const sibling = base ? mods.find((m) => m.id === base && !m.family) : undefined
  if (sibling) return !!sibling.viewer
  const family = mods.find((m) => m.family && (id === m.id || id.startsWith(`${m.id}-`)))
  return !!family?.viewer
}

/** Does the catalogue hide this module's tile once the object has a floor pack? Resolved like
 *  `moduleViewer`: exact entry, then the numbered sibling's slot, then the family. */
export function moduleHiddenWithGebaeude(id: string): boolean {
  const mods = Array.isArray(resolved.modules) && resolved.modules.length ? resolved.modules : DEFAULT_MODULES
  const exact = mods.find((m) => m.id === id && !m.family)
  if (exact) return !!exact.hideWhenGebaeude
  const base = SUB_SLOT_SIBLING.exec(id)?.[1]
  const sibling = base ? mods.find((m) => m.id === base && !m.family) : undefined
  if (sibling) return !!sibling.hideWhenGebaeude
  const family = mods.find((m) => m.family && (id === m.id || id.startsWith(`${m.id}-`)))
  return !!family?.hideWhenGebaeude
}

/** Pure mapper (exported for tests): `DeploymentReferenceLayer[]` → `LayerDef[]`, skipping
 *  entries that lack an id or their required source (geojson URL / tile templates). */
export function mapReferenceLayers(refs: DeploymentReferenceLayer[] | undefined): LayerDef[] {
  if (!Array.isArray(refs)) return []
  return refs.flatMap((r): LayerDef[] => {
    if (!r || !r.id) return []
    const common = {
      id: r.id,
      group: r.group ?? 'Referenz',
      label: r.label ?? r.id,
      icon: r.icon ?? 'map',
      base: false,
      visible: false,
      opacity: r.opacity ?? 100,
      maxzoom: r.maxzoom ?? undefined,
      attribution: r.attribution ?? undefined,
      autoActivate: Array.isArray(r.autoActivate) && r.autoActivate.length ? r.autoActivate : undefined,
    }
    if (r.kind === 'geojson') {
      // Only a string (a same-origin URL) is renderable here; an inline object isn't supported.
      if (typeof r.geojson !== 'string' || !r.geojson) return []
      return [{
        ...common,
        geojson: r.geojson,
        vectorKind: r.vectorKind === 'point' ? 'point' : 'line',
        symbol: r.symbol ?? undefined,
        color: r.color ?? undefined,
        nightColor: r.nightColor ?? undefined,
      }]
    }
    // wms / wmts → raster overlay; needs at least one tile template
    if (Array.isArray(r.tiles) && r.tiles.length > 0) {
      return [{ ...common, tiles: r.tiles }]
    }
    return []
  })
}

/**
 * Apply the deployment's branding at boot (called once in main.tsx after loadDeploymentConfig).
 * Sets the document title, the iOS home-screen label (homeScreenLabel) and the --accent CSS
 * custom property.
 *
 * --accent defaults to the brigade red (var(--red)) and marks a handful of relationship cues, never
 * a state: the Leitungsnetz halo, a hidden attachment's marker, the composer's «Sofort» chip, a
 * Checkliste phone link, the audio waveform's playhead. The semantic palette (warn/danger
 * --red, selection --blue) is intentionally NOT brand-driven; broadening --accent into a
 * full brandable palette is a deliberate later (admin/branding) task, not Phase 1.
 */
export function applyDeploymentBranding(cfg: DeploymentConfig): void {
  const appName = cfg.identity?.appName
  if (appName) document.title = appName
  // The iOS home-screen label, kept in step with the manifest's short_name (a cleared name goes
  // back to the product's). Whether Safari reads a tag changed after load when «Zum
  // Home-Bildschirm» is tapped is not yet proven on a device.
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', homeScreenLabel(appName))
  const accent = cfg.identity?.accentColor
  if (accent) document.documentElement.style.setProperty('--accent', accent)

  // Runtime favicon: point the document's <link rel="icon"> at the uploaded asset
  // (creating the link if the page has none). Null-safe — an unset favicon leaves the
  // build-time default in place.
  const favicon = cfg.identity?.assets?.favicon
  if (favicon) {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (!link) {
      link = document.createElement('link')
      link.rel = 'icon'
      document.head.appendChild(link)
    }
    link.href = favicon
  }
}
