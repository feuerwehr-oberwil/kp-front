// fast-check generators for the workspace blob (`Saved`) and for three related blobs
// (ancestor, two or three devices). Used by sim/merge.prop.test.ts (Level A).
//
// How a triple is made: every key of the blob gets a PLAN. A list key has one slot per id of a
// small pool; a slot says whether the ancestor holds the record and what each device did to it
// (keep, delete, replace, patch some fields). From one plan the test derives
//  - `related`:  every device acts on every slot (clashes happen),
//  - `disjoint`: each slot has one owner, the other devices keep it (no clash by construction),
//  - `unrelated`: three blobs with no common history.
// The filters (what the types allow and this file does not generate) are listed in sim/README.md.

import * as fc from 'fast-check'
import type { Saved, ReportMeta, IncidentSettings, PlanScales } from '../src/lib/workspace'
import { viewsOf, type TacticalObject } from '../src/lib/tacticalObjects'
import type { BoardFormData } from '../src/lib/boardForm'
import type { TemplatePage } from '../src/lib/boardTemplate'
import type { IncidentPlanBinding } from '../src/lib/incidentPlanBindings'
import type { ReportSignature } from '../src/lib/reportSignature'
import type { TruppTrail } from '../src/lib/truppTrails'
import type { ChecklistState } from '../src/lib/checklists'
import type { VehicleOverrides } from '../src/lib/useVehicleLayer'
import type {
  AttendanceEntry, BoardAnno, BuildingDoc, CameraView, Drawing, Entity, LineAttachment, LngLat, MittelEntry,
  ReportAttachment, Shift, ShiftBand, TimelineEvent, Trupp, TruppReading,
} from '../src/types'

// ── small pools: equal values and clashes must be likely ────────────────────────────────────

/** A record generator checked against the real type: a wrong field name or value type fails tsc. */
function rec<T>(shape: { [K in keyof T]?: fc.Arbitrary<T[K]> }, required: readonly (keyof T)[]): fc.Arbitrary<T> {
  return fc.record(shape as Record<string, fc.Arbitrary<unknown>>, { requiredKeys: required.map(String) }) as fc.Arbitrary<T>
}

export const iso = (n: number): string => `2026-07-06T10:${String(n).padStart(2, '0')}:00.000Z`
const time = fc.integer({ min: 0, max: 9 }).map(iso)
const timeOrEmpty = fc.oneof(fc.constant(''), time)
const word = fc.constantFrom('', 'a', 'b', 'Keller', 'Nord', 'Anna B.')
const name = fc.constantFrom('Angriff', 'Keller Anna', 'Wasser', 'Reserve')
const num = fc.integer({ min: 0, max: 4 })
const bar = fc.constantFrom(300, 280, 200, 60)
const lngLat: fc.Arbitrary<LngLat> = fc.tuple(fc.constantFrom(7.5, 7.51, 7.52), fc.constantFrom(47.5, 47.51))
const strMap = (keys: readonly string[]): fc.Arbitrary<Record<string, string>> => fc.dictionary(fc.constantFrom(...keys), word, { maxKeys: 3 })

// ── tactical objects: map bodies, sheet bodies, Tafel pages, passengers ─────────────────────

const reading = fc.record({ t: fc.integer({ min: 1, max: 5 }), v: strMap(['co', 'o2']) })

const attachment: fc.Arbitrary<LineAttachment> = rec<LineAttachment>({
  target: fc.constantFrom<LineAttachment['target']>({ kind: 'object', id: 'o1', live: true }, { kind: 'line', id: 'o2', endpoint: 'end' }),
  routing: fc.constantFrom('direct', 'trace'),
  gps: fc.record({ state: fc.constantFrom('guarded', 'continuous', 'paused'), confirmedAt: lngLat, lastSafe: lngLat }),
}, ['target', 'routing'])

const entity = (id: string): fc.Arbitrary<Entity> => rec<Entity>({
  id: fc.constant(id), kind: fc.constantFrom('symbol', 'vehicle', 'note', 'photo', 'shape', 'team', 'person'),
  layer: fc.constantFrom('lage', 'wasser'), coord: lngLat, symbol: fc.constantFrom('VKF Rauch', 'TLF'), label: word,
  subtitle: word, notes: word, fields: strMap(['fahrer', 'herkunft']), count: num, rotation: num, color: fc.constantFrom('#f00', '#00f'),
  readings: fc.array(reading, { maxLength: 2 }), floor: num, locked: fc.boolean(), truppId: fc.constantFrom('t1', 't2'), t: time,
  caption: fc.constantFrom('off', 'auto', 'all'), sizeM: num,
}, ['id', 'kind', 'layer', 'coord'])

const drawing = (id: string): fc.Arbitrary<Drawing> => rec<Drawing>({
  id: fc.constant(id), kind: fc.constantFrom('line', 'area', 'circle'), coords: fc.array(lngLat, { minLength: 1, maxLength: 3 }),
  color: fc.constantFrom('#f00', '#00f'), width: num, label: word, abschnittLeiter: word, abschnittAuftrag: word, person: word,
  role: fc.constant('wand'), lineNo: num, truppId: fc.constantFrom('t1', 't2'), locked: fc.boolean(), dashed: fc.boolean(),
  startAttachment: attachment, endAttachment: attachment, content: fc.constantFrom('S', 'W'),
}, ['id', 'kind', 'coords'])

/** One fixed Tafel page template: a text section, a table and a box of lines. */
export const PAGE: TemplatePage = {
  id: 'p', title: 'Seite',
  sections: [
    { id: 'txt', type: 'text', fields: [{ id: 'f1', label: 'Lage' }, { id: 'f2', label: 'Auftrag' }] },
    { id: 'tab', type: 'table', addRows: true, done: true, columns: [{ id: 'c1', label: 'Was' }, { id: 'c2', label: 'Wann', type: 'time' }] },
    { id: 'quad', type: 'quad', cells: [{ id: 'box', label: 'Problem' }] },
  ],
}
const ATOMS = ['h|title', 'f|txt|f1', 'f|txt|f2', 'r|tab|r1|c1', 'r|tab|r1|c2', 'r|tab|r2|c1', 'r|tab|r1|#done', 'l|quad|box|l1', 'l|quad|box|l2', 'l|quad|box|l1|#ord']
const form: fc.Arbitrary<BoardFormData> = rec<BoardFormData>({
  v: fc.constant(1), tpl: fc.constant({ id: 'tpl', version: 1, title: 'Seite' }), page: fc.constant(PAGE), at: fc.constant(iso(0)),
  head: strMap(['title', 'address']),
  values: fc.record({
    txt: fc.record({ fields: strMap(['f1', 'f2']) }),
    tab: fc.record({
      rows: fc.uniqueArray(rec<{ id: string; cells: Record<string, string>; done?: boolean; ord?: string }>({
        id: fc.constantFrom('r1', 'r2'), cells: strMap(['c1', 'c2']), done: fc.boolean(), ord: fc.constantFrom('a', 'b'),
      }, ['id', 'cells']), { selector: (r) => r.id, maxLength: 2 }),
    }),
    quad: fc.record({
      lines: fc.record({
        box: fc.uniqueArray(rec<{ id: string; text: string; trend?: 'up' | 'same' | 'down'; ord?: string }>({
          id: fc.constantFrom('l1', 'l2'), text: word, trend: fc.constantFrom('up', 'same', 'down'), ord: fc.constantFrom('a', 'b'),
        }, ['id', 'text']), { selector: (l) => l.id, maxLength: 2 }),
      }),
    }),
  }, { requiredKeys: [] }),
  t: fc.dictionary(fc.constantFrom(...ATOMS), fc.integer({ min: 1, max: 5 }), { maxKeys: 4 }),
  removedAt: fc.integer({ min: 1, max: 5 }),
}, ['v', 'tpl', 'page', 'at', 'values'])

const anno = (id: string): fc.Arbitrary<BoardAnno> => fc.oneof(
  { weight: 5, arbitrary: rec<BoardAnno>({
    id: fc.constant(id), kind: fc.constantFrom('draw', 'area', 'circle', 'text', 'symbol', 'shape', 'resource'),
    x: fc.constantFrom(0.1, 0.5), y: fc.constantFrom(0.2, 0.6), pts: fc.array(fc.tuple(fc.constantFrom(0.1, 0.9), fc.constantFrom(0.2, 0.8)), { maxLength: 2 }),
    text: word, label: word, notes: word, fields: strMap(['fahrer', 'herkunft']), person: word, role: fc.constant('wand'),
    color: fc.constantFrom('#f00', '#00f'), truppId: fc.constantFrom('t1', 't2'), floor: num, storey: num, count: num,
    symbol: fc.constantFrom('VKF Rauch', 'TLF'), readings: fc.array(reading, { maxLength: 2 }), locked: fc.boolean(),
  }, ['id', 'kind']) },
  { weight: 2, arbitrary: rec<BoardAnno>({ id: fc.constant(id), kind: fc.constant('form'), x: fc.constant(0), y: fc.constant(0), form }, ['id', 'kind', 'form']) },
)

/** A body of a kind this build does not draw: a passenger. The cast is the point – a newer build wrote it. */
const passengerBody = (id: string) => fc.record({
  id: fc.constant(id), kind: fc.constant('hologram'), payload: fc.constantFrom<unknown>(1, 'x', { deep: [1, 2] }), label: word,
})
export const isPassenger = (o: TacticalObject): boolean =>
  [o.entity, o.drawing, o.sheet?.anno].some((b) => (b as { kind?: string } | undefined)?.kind === 'hologram')

const sheetOf = (id: string, a: fc.Arbitrary<BoardAnno>) => fc.record({ planId: fc.constantFrom('plan1', 'plan2'), anno: a })
const object = (id: string): fc.Arbitrary<TacticalObject> => fc.oneof(
  { weight: 4, arbitrary: fc.record({ id: fc.constant(id), entity: entity(id) }) },
  { weight: 4, arbitrary: fc.record({ id: fc.constant(id), drawing: drawing(id) }) },
  { weight: 4, arbitrary: fc.record({ id: fc.constant(id), sheet: sheetOf(id, anno(id)) }) },
  { weight: 2, arbitrary: fc.record({ id: fc.constant(id), sheet: sheetOf(id, anno(id)), entity: entity(id) }) },
  { weight: 2, arbitrary: fc.record({ id: fc.constant(id), sheet: sheetOf(id, anno(id)), drawing: drawing(id) }) },
  { weight: 1, arbitrary: fc.record({ id: fc.constant(id), entity: passengerBody(id) as unknown as fc.Arbitrary<Entity> }) },
  { weight: 1, arbitrary: fc.record({ id: fc.constant(id), sheet: sheetOf(id, passengerBody(id) as unknown as fc.Arbitrary<BoardAnno>) }) },
)

// ── the other collections ───────────────────────────────────────────────────────────────────

const truppReading: fc.Arbitrary<TruppReading> = fc.record({
  t: time, bar, kind: fc.constantFrom('registered', 'entry', 'resume', 'rueckzug', 'exit', 'pressure', 'contact', 'notfall', 'notfallEnde'),
}) as fc.Arbitrary<TruppReading>

/** `no` and a «Trupp N» name are generated only with `numbered` (see README, filter F4). */
const trupp = (numbered: boolean) => (id: string): fc.Arbitrary<Trupp> => rec<Trupp>({
  id: fc.constant(id), kind: fc.constantFrom('atemschutz', 'einfach'), removedAt: time, crewFiled: fc.subarray(['p1', 'p2']),
  ...(numbered ? { no: fc.integer({ min: 1, max: 5 }) } : {}),
  name,
  members: fc.subarray(['Anna', 'Beat', 'Cla']), ziel: word, funkkanal: num, order: num,
  entryPressureBar: bar, entryTime: timeOrEmpty, lastContactTime: timeOrEmpty, contactRestartedAt: time, pausedFrom: time,
  notfallAt: time, lastPressureBar: bar, lastPressureTime: time, lowestBar: bar,
  readings: fc.uniqueArray(truppReading, { selector: (r) => `${r.t}|${r.kind}`, maxLength: 4 }), exitTime: time,
  status: fc.constantFrom('angemeldet', 'aktiv', 'rueckzug', 'ueberfaellig', 'raus'),
  annoId: fc.constantFrom('o1', 'o2'), planId: fc.constantFrom('plan1'), entityId: fc.constantFrom('o1', 'o3'),
}, ['id', 'name', 'entryPressureBar', 'entryTime', 'lastContactTime', 'status'])
  // a numbered Trupp is named after its number, as the app names it (docs/trupp-naming.md §1)
  .map((t) => (numbered && t.no != null ? { ...t, name: `Trupp ${t.no}` } : t))

const timelineEvent = (id: string): fc.Arbitrary<TimelineEvent> => rec<TimelineEvent>({
  id: fc.constant(id), t: fc.constantFrom('10:00', '10:05'), at: time, icon: fc.constantFrom('i', '!'), text: word,
  kind: fc.constantFrom('note', 'team', 'journal', 'symbol'),
}, ['id', 't', 'icon', 'text'])

const mittel = (id: string): fc.Arbitrary<MittelEntry> => rec<MittelEntry>({
  id: fc.constant(id), label: word, unit: fc.constantFrom('Stk', 'l'), menge: num, status: fc.constantFrom('zurueck', 'vorOrt', 'defekt'),
  note: word, deleted: fc.boolean(), at: time, by: word,
}, ['id', 'label', 'unit', 'menge', 'at'])

const shift = (id: string): fc.Arbitrary<Shift> => rec<Shift>({
  id: fc.constant(id), personId: fc.constantFrom('p1', 'p2'), from: time, to: time, confirmed: fc.boolean(), bandId: fc.constantFrom('b1', 'b2'), note: word,
}, ['id', 'personId', 'from', 'to'])

const band = (id: string): fc.Arbitrary<ShiftBand> => fc.record({ id: fc.constant(id), label: word, from: time, to: time })
const cameraView = (id: string): fc.Arbitrary<CameraView> => fc.record({ id: fc.constant(id), name: word, center: lngLat, zoom: num, bearing: num })

const trail = (id: string): fc.Arbitrary<TruppTrail> => rec<TruppTrail>({
  id: fc.constant(id), sourceId: fc.constantFrom('o1', 'o2'), truppId: fc.constantFrom('t1', 't2'), name, color: fc.constantFrom('#f00'),
  planId: fc.constantFrom('plan1'), points: fc.array(fc.record({ x: fc.constantFrom(0.1), y: fc.constantFrom(0.2), t: time }), { maxLength: 2 }),
  createdAt: time, removedAt: time,
}, ['id', 'sourceId', 'name', 'createdAt'])

const reportAttachment = (id: string): fc.Arbitrary<ReportAttachment> => rec<ReportAttachment>({
  id: fc.constant(id), url: fc.constantFrom('/media/a.jpg', '/media/b.jpg'), caption: word, at: time,
}, ['id', 'url', 'at'])

const signature = (id: string): fc.Arbitrary<ReportSignature> => rec<ReportSignature>({
  id: fc.constant(id), role: fc.constantFrom('el', 'kdt'), name: word, place: word, at: time, scope: fc.constantFrom('s1', 's2'),
  strokes: fc.constant({ w: 10, h: 10, d: [[1, 1, 2, 2]] }), voidedAt: time, voidReason: fc.constantFrom('aendern', 'replaced'),
}, ['id', 'role', 'name', 'at', 'scope', 'strokes'])

const georef = fc.record({
  pairs: fc.array(fc.record({ plan: fc.record({ x: fc.constantFrom(0.1, 0.9), y: fc.constantFrom(0.2) }), lngLat: fc.record({ lng: fc.constantFrom(7.5, 7.6), lat: fc.constant(47.5) }) }), { maxLength: 2 }),
})
const planBinding = (id: string): fc.Arbitrary<IncidentPlanBinding> => rec<IncidentPlanBinding>({
  id: fc.constant(id), objectId: fc.constantFrom('obj1'), planId: fc.constantFrom('plan1', 'plan2'), datasetId: fc.constantFrom('d1', 'd2'),
  planVersion: fc.integer({ min: 1, max: 2 }), page: fc.constant(0), title: word, georef, source: fc.constantFrom('approved', 'legacy', 'none'),
  override: georef, pageCount: fc.integer({ min: 1, max: 2 }),
}, ['id', 'objectId', 'planId', 'datasetId', 'planVersion', 'page', 'title', 'georef', 'source'])

const attendanceEntry: fc.Arbitrary<AttendanceEntry> = rec<AttendanceEntry>({
  status: fc.constantFrom('present', 'left'), checkedInAt: time, leftAt: time, displayNameSnapshot: fc.constantFrom('Anna B.', 'Beat C.'),
  note: word, noteAt: time, intervals: fc.array(rec<{ from: string; to?: string }>({ from: time, to: time }, ['from']), { maxLength: 2 }),
  ort: fc.constantFrom('scene', 'station'), source: fc.constantFrom('kp', 'capture'),
}, ['status', 'displayNameSnapshot'])

const vehicleOverride: fc.Arbitrary<VehicleOverrides[string]> = rec<VehicleOverrides[string]>({ coord: lngLat, rotation: num, fahrer: word, herkunft: word }, [])
const tick = rec<{ t: string; by?: string }>({ t: time, by: word }, ['t'])
const templateState: fc.Arbitrary<ChecklistState[string]> = rec<ChecklistState[string]>({
  ticks: fc.dictionary(fc.constantFrom('i1', 'i2', 'i3'), tick, { maxKeys: 3 }),
  activeBranch: strMap(['i1', 'i2']), trends: fc.dictionary(fc.constantFrom('i1', 'i2'), fc.constantFrom('up', 'same', 'down'), { maxKeys: 2 }),
}, ['ticks'])
const planScale: fc.Arbitrary<PlanScales[string]> = fc.record({ mPerU: fc.constantFrom(10, 20), refM: fc.constantFrom(5, 8), ar: fc.constantFrom(1, 1.5) })

const zeit = fc.constantFrom('10:01', '10:07', '')
const reportMeta: fc.Arbitrary<ReportMeta> = rec<ReportMeta & { linksDone?: Record<string, string> }>({
  alarmText: word, summary: word, remarks: word, einsatzleiter: word, kontaktpersonNone: fc.boolean(), mittelConfirmedNone: fc.boolean(),
  partnerContacts: fc.array(rec<{ org: string; name?: string }>({ org: word, name: word }, ['org']), { maxLength: 2 }),
  gruppen: fc.uniqueArray(rec<{ id: string; alarmedAt?: string; manual?: boolean }>({ id: fc.constantFrom('g1', 'g2'), alarmedAt: zeit, manual: fc.boolean() }, ['id']), { selector: (r) => r.id, maxLength: 2 }),
  fahrzeuge: fc.uniqueArray(rec<{ id: string; ausgerueckt?: string; vorOrt?: string; zurueck?: string; manual?: boolean }>({
    id: fc.constantFrom('v1', 'v2'), ausgerueckt: zeit, vorOrt: zeit, zurueck: zeit, manual: fc.boolean(),
  }, ['id']), { selector: (r) => r.id, maxLength: 2 }),
  linksDone: fc.dictionary(fc.constantFrom('k1', 'k2'), time, { maxKeys: 2 }),
  reportMadeAt: time, reportEinsatz: fc.constantFrom('E1', 'E2'),
}, []) as fc.Arbitrary<ReportMeta>

const settings: fc.Arbitrary<IncidentSettings> = rec<IncidentSettings>({ contactIntervalMin: fc.constantFrom(5, 10), contactGraceSec: fc.constantFrom(0, 60), defaultFunkkanal: num }, [])
const building: fc.Arbitrary<BuildingDoc> = rec<BuildingDoc>({
  ring: fc.constant([[0, 0], [1, 0], [1, 1]]), ringAspect: fc.constantFrom(1, 2), floors: fc.subarray([-1, 0, 1]), orientDeg: num, northUp: fc.boolean(),
}, ['ring', 'ringAspect', 'floors'])

// ── plans: one ancestor, what each device did ───────────────────────────────────────────────

export type Device = 'm' | 't' | 'z'
type Act<T> = { do: 'keep' } | { do: 'del' } | { do: 'put'; v: T } | { do: 'patch'; v: T; mask: number[] }
/** One slot: is it in the ancestor, what each device did to it, and which device owns it in `disjoint`. */
export interface Slot<T> { inBase: boolean; base: T; m: Act<T>; t: Act<T>; z: Act<T>; owner: Device; rank: number }
export type Mode = 'related' | 'disjoint'

const act = <T>(v: fc.Arbitrary<T>): fc.Arbitrary<Act<T>> => fc.oneof(
  { weight: 5, arbitrary: fc.constant<Act<T>>({ do: 'keep' }) },
  { weight: 2, arbitrary: fc.constant<Act<T>>({ do: 'del' }) },
  { weight: 2, arbitrary: v.map((x): Act<T> => ({ do: 'put', v: x })) },
  { weight: 3, arbitrary: fc.record({ v, mask: fc.uniqueArray(fc.nat(63), { minLength: 1, maxLength: 3 }) }).map((p): Act<T> => ({ do: 'patch', ...p })) },
)
const slot = <T>(v: fc.Arbitrary<T>): fc.Arbitrary<Slot<T>> => fc.record({
  inBase: fc.boolean(), base: v, m: act(v), t: act(v), z: act(v), owner: fc.constantFrom<Device>('m', 't', 'z'), rank: fc.nat(99),
})

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** A slot's value on one side. `patch` copies the masked fields of `v` (absent there → removed); the id stays. */
export function valueOf<T>(s: Slot<T>, side: 'base' | Device, mode: Mode): T | undefined {
  const base = s.inBase ? s.base : undefined
  if (side === 'base') return base
  const a: Act<T> = mode === 'disjoint' && s.owner !== side ? { do: 'keep' } : s[side]
  if (a.do === 'keep') return base
  if (a.do === 'del') return undefined
  if (a.do === 'put' || !isObj(base) || !isObj(a.v)) return a.v
  return patched(base, a.v, a.mask) as T
}

/** `base` with the masked fields of `from`. A tactical object is patched inside the bodies both hold
 *  (a label, a position), so that two devices can change different facts of one object. */
function patched(base: Record<string, unknown>, from: Record<string, unknown>, mask: readonly number[]): Record<string, unknown> {
  const keys = [...new Set([...Object.keys(base), ...Object.keys(from)])].filter((k) => k !== 'id').sort()
  if (!keys.length) return base
  if (keys.every((k) => k === 'entity' || k === 'drawing' || k === 'sheet')) {
    const shared = keys.filter((k) => isObj(base[k]) && isObj(from[k]))
    if (!shared.length) return from
    const out: Record<string, unknown> = { ...base }
    for (const k of shared) {
      const [b, f] = [base[k] as Record<string, unknown>, from[k] as Record<string, unknown>]
      out[k] = k === 'sheet' && isObj(b.anno) && isObj(f.anno) ? { ...b, anno: patched(b.anno, f.anno, mask) } : patched(b, f, mask)
    }
    return out
  }
  const out: Record<string, unknown> = { ...base }
  for (const i of mask) {
    const k = keys[i % keys.length]
    if (k in from) out[k] = from[k]
    else delete out[k]
  }
  return out
}

const listPlan = <T>(of: (id: string) => fc.Arbitrary<T>, ids: readonly string[]) => fc.tuple(...ids.map((id) => slot(of(id))))
const mapPlan = <T>(v: fc.Arbitrary<T>, keys: readonly string[]) => fc.record(Object.fromEntries(keys.map((k) => [k, slot(v)])))

/** A list on one side: the ancestor's records in the ancestor's order (by rank), then the new ones. */
function listOn<T>(slots: readonly Slot<T>[], side: 'base' | Device, mode: Mode): T[] {
  const old = slots.filter((s) => s.inBase).sort((a, b) => a.rank - b.rank)
  const fresh = slots.filter((s) => !s.inBase)
  return [...old, ...fresh].flatMap((s) => { const v = valueOf(s, side, mode); return v === undefined ? [] : [v] })
}
function mapOn<T>(slots: Record<string, Slot<T>>, side: 'base' | Device, mode: Mode): Record<string, T> {
  return Object.fromEntries(Object.entries(slots).flatMap(([k, s]) => { const v = valueOf(s, side, mode); return v === undefined ? [] : [[k, v]] }))
}

const ids = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i + 1}`)

const planOf = (numbered: boolean) => fc.record({
  objects: listPlan(object, ids('o', 5)),
  timeline: listPlan(timelineEvent, ids('e', 4)),
  trupps: listPlan(trupp(numbered), ids('t', 3)),
  mittel: listPlan(mittel, ids('m', 3)),
  shifts: listPlan(shift, ids('s', 3)),
  bands: listPlan(band, ids('b', 3)),
  cameraViews: listPlan(cameraView, ids('c', 3)),
  trails: listPlan(trail, ['ght-o1', 'ght-o2', 'ght-o3']),
  attachments: listPlan(reportAttachment, ids('a', 3)),
  reportSignatures: listPlan(signature, ids('g', 3)),
  planBindings: listPlan(planBinding, ids('pb', 2)),
  vehicleOverrides: mapPlan(vehicleOverride, ['v1', 'v2', 'v3']),
  checklists: mapPlan(templateState, ['tpl1', 'tpl2']),
  attendance: mapPlan(attendanceEntry, ['p1', 'p2', 'p3']),
  planScale: mapPlan(planScale, ['plan1', 'plan2']),
  settings: slot(settings),
  reportMeta: slot(reportMeta),
  building: slot(building),
  pickedObjectId: slot(fc.constantFrom('obj1', 'obj2')),
  intakeReviewedAt: slot(time),
  // device-local keys: every device has its own, the ancestor none
  local: fc.record({
    m: fc.record({ activePlanId: fc.constantFrom('plan1', 'plan2'), activeModule: fc.constantFrom('lage', 'plan'), recent: fc.subarray(['TLF', 'ADL']) }),
    t: fc.record({ activePlanId: fc.constantFrom('plan1', 'plan2'), activeModule: fc.constantFrom('lage', 'plan'), recent: fc.subarray(['TLF', 'ADL']) }),
  }),
})
export type Plan = ReturnType<typeof planOf> extends fc.Arbitrary<infer P> ? P : never

/** The plan without Trupp numbers (law properties) and with them (the number settling runs). */
export const plan = planOf(false)
export const planNumbered = planOf(true)

/** The blob one side holds, as `buildPayload` writes it: the three legacy views derived from `objects`. */
export function blobOn(p: Plan, side: 'base' | Device, mode: Mode): Saved {
  const objects = listOn(p.objects, side, mode)
  const views = viewsOf(objects)
  const one = <T>(s: Slot<T>) => valueOf(s, side, mode)
  const local = side === 'base' || side === 'z' ? p.local.m : p.local[side]
  const blob: Saved = {
    objects, entities: views.entities, drawings: views.drawings, board: views.board,
    timeline: listOn(p.timeline, side, mode), trupps: listOn(p.trupps, side, mode), mittel: listOn(p.mittel, side, mode),
    shifts: listOn(p.shifts, side, mode), bands: listOn(p.bands, side, mode), cameraViews: listOn(p.cameraViews, side, mode),
    trails: listOn(p.trails, side, mode), attachments: listOn(p.attachments, side, mode),
    reportSignatures: listOn(p.reportSignatures, side, mode), planBindings: listOn(p.planBindings, side, mode),
    vehicleOverrides: mapOn(p.vehicleOverrides, side, mode), checklists: mapOn(p.checklists, side, mode),
    attendance: mapOn(p.attendance, side, mode), planScale: mapOn(p.planScale, side, mode),
    settings: one(p.settings), reportMeta: one(p.reportMeta), building: one(p.building),
    pickedObjectId: one(p.pickedObjectId), intakeReviewedAt: one(p.intakeReviewedAt),
    layerState: [{ id: 'lage', visible: true }], recent: local.recent, activePlanId: local.activePlanId, activeModule: local.activeModule,
    schemaVersion: 3,
  }
  // as it travels: JSON, so an absent optional key is absent, not `undefined`
  return JSON.parse(JSON.stringify(blob)) as Saved
}

/** Anything JSON can hold under the blob's keys: what a server or an old cache may hand back. */
export const malformedBlob: fc.Arbitrary<Record<string, unknown>> = fc.dictionary(
  fc.constantFrom('objects', 'entities', 'drawings', 'board', 'timeline', 'trupps', 'mittel', 'shifts', 'bands', 'cameraViews', 'trails',
    'attachments', 'reportSignatures', 'planBindings', 'vehicleOverrides', 'checklists', 'attendance', 'planScale', 'settings',
    'reportMeta', 'building', 'pickedObjectId', 'intakeReviewedAt', 'schemaVersion'),
  fc.oneof(
    fc.jsonValue({ maxDepth: 3 }),
    fc.array(fc.record({ id: fc.constantFrom('o1', 't1', 'e1', 'g1'), x: fc.jsonValue({ maxDepth: 2 }) }), { maxLength: 3 }),
    fc.array(fc.oneof(fc.constant(null), fc.string(), fc.record({ id: fc.oneof(fc.constant('t1'), fc.integer(), fc.constant(null)) })), { maxLength: 3 }),
  ),
  { maxKeys: 8 },
)
