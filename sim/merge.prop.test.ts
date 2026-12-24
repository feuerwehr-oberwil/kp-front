// Level A – properties of the merge function (`src/lib/mergeWorkspace.ts`) for the rules of
// sim/MODEL.md. The merge is called as the engine calls it: plain JSON in, plain JSON out.
//
//   pnpm exec vitest run --config sim/vitest.config.ts sim/merge.prop.test.ts
//   SIM_RUNS=<examples per property, default 10000>  SIM_SEED=<seed>  SIM_COUNTERS=<file>
//
// Each property counts the cases it really checked and fails when it checked none.

import { writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { MERGE_POLICY, mergeWorkspace } from '../src/lib/mergeWorkspace'
import { viewsOf, type TacticalObject } from '../src/lib/tacticalObjects'
import { followerOnlyChange } from '../src/lib/gpsReturn'
import { isFormData } from '../src/lib/boardForm'
import { blobOn, isPassenger, malformedBlob, plan, planNumbered, type Device, type Plan } from './arb'
import { allowed, mergeColl, same, type Json, type Rec } from './model'

const RUNS = Number(process.env.SIM_RUNS ?? 10_000)
const params = { numRuns: RUNS, ...(process.env.SIM_SEED ? { seed: Number(process.env.SIM_SEED) } : {}) }

type Blob = Record<string, unknown>
type Row = { id: string } & Record<string, unknown>
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v.filter((x) => isObj(x) && typeof x.id === 'string') as Row[]) : [])
const dict = (v: unknown): Record<string, unknown> => (isObj(v) ? v : {})
const byId = (v: unknown): Map<string, Row> => new Map(rows(v).map((r) => [r.id, r]))

/** The merge as a device runs it: its own blob, the ancestor and the server's blob, all JSON. */
function merge(base: Blob, mine: Blob, theirs: Blob, opts: Parameters<typeof mergeWorkspace>[5] = {}): Blob {
  return json(mergeWorkspace(json(base), json(mine), json(theirs), undefined, undefined, opts))
}

// ── the keys of the blob, by how the docs say they merge ────────────────────────────────────

const SYNCED = Object.entries(MERGE_POLICY).filter(([, p]) => p !== 'local').map(([k]) => k)
/** id-keyed collections (R12). */
const LISTS = ['objects', 'timeline', 'trupps', 'mittel', 'shifts', 'bands', 'cameraViews', 'trails', 'attachments', 'reportSignatures', 'planBindings'] as const
/** id-keyed collections with no rule of their own beyond R12–R14: whole records. */
const PLAIN_LISTS = ['timeline', 'mittel', 'bands', 'cameraViews', 'trails', 'attachments'] as const
/** key→value records merged per key. */
const MAPS = ['vehicleOverrides', 'attendance', 'planScale', 'settings'] as const
/** keys that are one fact each. */
const FACTS = ['building', 'pickedObjectId', 'intakeReviewedAt'] as const
/** `planBindings` has a rule of its own (the first server binding is frozen): only delete, order and totality are checked. */
const LAW_KEYS = SYNCED.filter((k) => k !== 'planBindings')

// ── equality: JSON, key order ignored, and two documented equivalences ──────────────────────

/** E1: an empty list, an empty record, `null` and an absent key are the same. */
const blank = (v: unknown): boolean => v === undefined || v === null || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length)
function prune(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(prune)
  if (!isObj(v)) return v
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, prune(x)] as const).filter(([, x]) => !blank(x)))
}
/** E2: a Zeiten row without a time is no row, and `manual` without a time is no `manual` (mergeWorkspace · withoutBareManual). */
function canonReportMeta(v: unknown): unknown {
  if (!isObj(v)) return v
  const out: Record<string, unknown> = { ...v }
  for (const k of ['gruppen', 'fahrzeuge']) {
    const kept = rows(v[k]).flatMap((r) => {
      const hasTime = ['ausgerueckt', 'vorOrt', 'zurueck', 'alarmedAt'].some((f) => r[f])
      const { manual: _m, ...rest } = r
      const row = hasTime ? r : rest
      return Object.keys(row).some((f) => f !== 'id' && row[f] !== '') ? [row] : []
    })
    // E3: the order of the Zeiten rows is not compared (the grid draws them by the station's list)
    if (kept.length) out[k] = kept.sort((x, y) => x.id.localeCompare(y.id))
    else delete out[k]
  }
  return out
}
const canon = (key: string, v: unknown): Json => prune(key === 'reportMeta' ? canonReportMeta(v) : v) as Json
const eqv = (a: unknown, b: unknown): boolean => (blank(prune(a)) && blank(prune(b))) || same(prune(a) as Json, prune(b) as Json)
const eqKey = (key: string, a: unknown, b: unknown): boolean => eqv(canon(key, a), canon(key, b))
/** Lists of records compared as sets, at every depth (the order is checked by its own property, A6). */
function asSet(v: unknown): unknown {
  if (Array.isArray(v)) {
    const items = v.map(asSet)
    return v.length && v.every((x) => isObj(x) && typeof x.id === 'string') ? Object.fromEntries(rows(items).map((r) => [r.id, r])) : items
  }
  return isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, asSet(x)])) : v
}

function differing(keys: readonly string[], got: Blob, want: Blob, setwise = false): string[] {
  return keys.filter((k) => !eqKey(k, setwise ? asSet(got[k]) : got[k], setwise ? asSet(want[k]) : want[k]))
}
function show(what: string, key: string, parts: Record<string, unknown>): string {
  return `${what} [${key}]\n` + Object.entries(parts).map(([n, v]) => `  ${n}: ${JSON.stringify(v)}`).join('\n')
}
function expectNoDiff(what: string, keys: readonly string[], got: Blob, want: Blob, ctx: Record<string, Blob>, setwise = false): void {
  const bad = differing(keys, got, want, setwise)
  if (!bad.length) return
  const k = bad[0]
  throw new Error(show(what, k, { got: got[k], want: want[k], ...Object.fromEntries(Object.entries(ctx).map(([n, b]) => [n, b[k]])) }))
}

// ── counters: what the generated cases really exercised ─────────────────────────────────────

const counters: Record<string, number> = {}
const count = (name: string, n = 1): void => { counters[name] = (counters[name] ?? 0) + n }
afterAll(() => {
  if (process.env.SIM_COUNTERS) writeFileSync(process.env.SIM_COUNTERS, JSON.stringify({ runs: RUNS, ...counters }, null, 2))
})


/** One property: RUNS examples; a failure names the seed and the path, and keeps the shrunk example. */
async function prove<T>(name: string, arb: fc.Arbitrary<T>, predicate: (v: T) => void, runs = RUNS): Promise<void> {
  // fast-check 5: the run details reach a plugin; with no default plugin the assert itself stays quiet
  type Details = { failed: boolean; seed: number; counterexamplePath: string | null; numRuns: number; numShrinks: number; errorInstance: unknown; counterexample: unknown }
  const seen: Details[] = []
  await fc.assert(fc.property(arb, predicate), {
    ...params, numRuns: runs, noDefaultPlugins: true,
    plugins: [() => ({ onAllRunsComplete: (d) => { seen.push(d as unknown as Details) } })],
  })
  const out = seen[0]
  if (!out) throw new Error(`${name}: fast-check reported no run`)
  if (!out.failed) return
  const cause = out.errorInstance instanceof Error ? out.errorInstance.message : String(out.errorInstance)
  const report = { property: name, seed: out.seed, path: out.counterexamplePath, runs: out.numRuns, shrinks: out.numShrinks, cause, counterexample: out.counterexample }
  if (process.env.SIM_OUT) writeFileSync(`${process.env.SIM_OUT}/${name}.failure.json`, JSON.stringify(report, null, 1))
  throw new Error(`${name} failed after ${out.numRuns} examples (seed ${out.seed}, ${out.numShrinks} shrinks; rerun: SIM_SEED=${out.seed})\n${cause}`)
}

/** E4: Messpunkt rows are in time order; the order of two rows with the SAME time is the merging
 *  device's (its own row first) and is not compared: display only, until the next save. */
function sameTimeRowsSorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sameTimeRowsSorted)
  if (!isObj(v)) return v
  const out = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sameTimeRowsSorted(x)]))
  if (!Array.isArray(out.readings)) return out
  const rowKey = (r: unknown): string => JSON.stringify(isObj(r) ? [r.t, Object.entries(dict(r.v)).sort(([a], [b]) => a.localeCompare(b))] : r)
  return { ...out, readings: [...(out.readings as unknown[])].sort((a, b) => rowKey(a).localeCompare(rowKey(b))) }
}

/** A body that is no `symbol` and still carries Messpunkt rows (filter F6). */
const strayReadings = (o: TacticalObject): boolean =>
  [o.entity, o.drawing, o.sheet?.anno].some((b) => isObj(b) && b.kind !== 'symbol' && 'readings' in b)

const sides = (p: Plan, mode: 'related' | 'disjoint' = 'related') =>
  ({ a: blobOn(p, 'base', mode) as Blob, m: blobOn(p, 'm', mode) as Blob, t: blobOn(p, 't', mode) as Blob })

describe('Level A – mergeWorkspace against the rules of the sync doc', () => {
  it('A0 the generators make blobs the load gate accepts (Tafel pages are pages, ids are unique)', async () => {
    await prove('A0', plan, (p) => {
      for (const side of ['base', 'm', 't', 'z'] as const) {
        const b = blobOn(p, side, 'related') as Blob
        for (const k of LISTS) expect(new Set(rows(b[k]).map((r) => r.id)).size).toBe(rows(b[k]).length)
        for (const o of rows(b.objects) as unknown as TacticalObject[]) {
          // a patch can leave a `form` anno without its page (the type allows it): the merge then treats it as any object
          if (o.sheet?.anno?.kind === 'form' && isFormData(o.sheet.anno.form)) count('A0 pages')
        }
      }
    }, Math.min(RUNS, 2000))
    expect(counters['A0 pages']).toBeGreaterThan(0)
  })

  it('A1 total, pure and repeatable: no throw, no input changed, the same result twice', async () => {
    await prove('A1', plan, (p) => {
      const { a, m, t } = sides(p)
      const before = JSON.stringify([a, m, t])
      const one = mergeWorkspace(a, m, t), two = mergeWorkspace(a, m, t)
      expect(JSON.stringify([a, m, t])).toBe(before)
      expect(same(json(one) as Json, json(two) as Json)).toBe(true)
      count('A1 typed')
    })
  })

  it('A1b total on what a server or an old cache may hold: any JSON as ancestor and as server blob, a legacy blob as mine', async () => {
    await prove('A1b', fc.tuple(planNumbered, malformedBlob, malformedBlob, fc.boolean()), ([p, badBase, badTheirs, legacy]) => {
      const { a, m, t } = sides(p)
      const mine = { ...m }
      if (legacy) delete mine.objects // an un-updated device's save: views only
      for (const [base, theirs] of [[badBase, badTheirs], [a, badTheirs], [badBase, t], [a, t]] as const) {
        const one = mergeWorkspace(json(base), json(mine), json(theirs))
        expect(same(json(one) as Json, json(mergeWorkspace(json(base), json(mine), json(theirs))) as Json)).toBe(true)
        count('A1b merges')
      }
    })
  })

  it('A2 a merge with itself changes nothing: merge(a, x, x) = x and merge(x, x, x) = x', async () => {
    await prove('A2', plan, (p) => {
      const { a, m, t } = sides(p)
      for (const x of [m, t, a]) {
        expectNoDiff('merge(a, x, x) ≠ x', LAW_KEYS, merge(a, x, x), x, { a, x })
        expectNoDiff('merge(x, x, x) ≠ x', LAW_KEYS, merge(x, x, x), x, { x })
        count('A2 merges', 2)
      }
    })
  })

  it('A3 one side unchanged: merge(a, a, t) = t and merge(a, m, a) = m', async () => {
    await prove('A3', plan, (p) => {
      const { a, m, t } = sides(p)
      expectNoDiff('merge(a, a, t) ≠ t', LAW_KEYS, merge(a, a, t), t, { a, t })
      expectNoDiff('merge(a, m, a) ≠ m', LAW_KEYS, merge(a, m, a), m, { a, m })
      count('A3 merges', 2)
    })
  })

  it('A4 no deleted item returns: an id or key of the ancestor that one side removed is not in the result', async () => {
    await prove('A4', plan, (p) => {
      const { a, m, t } = sides(p)
      const out = merge(a, m, t)
      for (const k of LISTS) {
        const [A, M, T, O] = [byId(a[k]), byId(m[k]), byId(t[k]), byId(out[k])]
        for (const id of A.keys()) {
          if (M.has(id) && T.has(id)) continue
          count(M.has(id) || T.has(id) ? 'A4 delete against a kept or edited record' : 'A4 deleted on both')
          if (O.has(id)) throw new Error(show('a deleted record is back', `${k}/${id}`, { a: A.get(id), m: M.get(id), t: T.get(id), out: O.get(id) }))
        }
      }
      for (const k of MAPS) {
        const [A, M, T, O] = [dict(a[k]), dict(m[k]), dict(t[k]), dict(out[k])]
        for (const key of Object.keys(A)) {
          if (key in M && key in T) continue
          count('A4 map key deleted')
          if (key in O) throw new Error(show('a deleted key is back', `${k}/${key}`, { a: A[key], m: M[key], t: T[key], out: O[key] }))
        }
      }
      // Checklisten: per tick (R21)
      const [A, M, T, O] = [a, m, t, out].map((b) => dict(b.checklists))
      for (const tpl of Object.keys(A)) {
        const ticks = (side: Record<string, unknown>) => dict(dict(side[tpl]).ticks)
        for (const item of Object.keys(ticks(A))) {
          if ((tpl in M && !(item in ticks(M))) || (tpl in T && !(item in ticks(T)))) {
            count('A4 tick removed')
            if (item in ticks(O)) throw new Error(show('a removed tick is back', `checklists/${tpl}/${item}`, { a: A[tpl], m: M[tpl], t: T[tpl], out: O[tpl] }))
          }
        }
      }
    })
    expect(counters['A4 delete against a kept or edited record']).toBeGreaterThan(0)
  })

  it('A5 no write is lost without a rule: a record new on one side is there, a record or fact only one side changed keeps that change', async () => {
    await prove('A5', plan, (p) => {
      const { a, m, t } = sides(p)
      const out = merge(a, m, t)
      const check = (k: string, id: string, A: unknown, M: unknown, T: unknown, O: unknown) => {
        const ctx = { a: A, m: M, t: T, out: O }
        if (A === undefined && (M === undefined) !== (T === undefined)) {
          count('A5 new on one side')
          if (!eqv(O, M ?? T)) throw new Error(show('a new record is lost or changed', `${k}/${id}`, ctx))
        } else if (A !== undefined && M !== undefined && T !== undefined) {
          // «changed» as the merge reads it: plain JSON equality (an empty list is a change against an absent key)
          const changedM = !same(M as Json, A as Json), changedT = !same(T as Json, A as Json)
          if (changedM === changedT) return
          count('A5 changed on one side')
          if (!eqv(O, changedM ? M : T)) throw new Error(show('a one-sided change is lost', `${k}/${id}`, ctx))
        }
      }
      for (const k of LISTS.filter((x) => x !== 'planBindings')) {
        const [A, M, T, O] = [byId(a[k]), byId(m[k]), byId(t[k]), byId(out[k])]
        for (const id of new Set([...A.keys(), ...M.keys(), ...T.keys()])) check(k, id, A.get(id), M.get(id), T.get(id), O.get(id))
      }
      for (const k of [...MAPS, 'checklists']) {
        const [A, M, T, O] = [dict(a[k]), dict(m[k]), dict(t[k]), dict(out[k])]
        for (const key of new Set([...Object.keys(A), ...Object.keys(M), ...Object.keys(T)])) check(k, key, A[key], M[key], T[key], O[key])
      }
      for (const k of [...FACTS, 'reportMeta']) {
        const changedM = !same(m[k] as Json, a[k] as Json), changedT = !same(t[k] as Json, a[k] as Json)
        if (changedM === changedT) continue
        count('A5 fact changed on one side')
        if (!eqKey(k, out[k], changedM ? m[k] : t[k])) throw new Error(show('a one-sided change of a fact is lost', k, { a: a[k], m: m[k], t: t[k], out: out[k] }))
      }
    })
    expect(counters['A5 changed on one side']).toBeGreaterThan(0)
  })

  it('A6 order: the server\'s records first in the server\'s order, then the local-only ones in local order', async () => {
    await prove('A6', plan, (p) => {
      const { a, m, t } = sides(p)
      const out = merge(a, m, t)
      for (const k of LISTS) {
        const got = rows(out[k]).map((r) => r.id)
        const inT = new Set(rows(t[k]).map((r) => r.id))
        const want = [...rows(t[k]).map((r) => r.id).filter((id) => got.includes(id)), ...rows(m[k]).map((r) => r.id).filter((id) => !inT.has(id) && got.includes(id))]
        count('A6 lists')
        if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(show('order', k, { got, want }))
      }
    })
  })

  it('A7 the reference model: plain collections, per-key records and single facts merge as sim/model.ts says', async () => {
    await prove('A7', plan, (p) => {
      const { a, m, t } = sides(p)
      const out = merge(a, m, t)
      // «changed» is read on the raw JSON, as the merge reads it: a field that went from `[]` to
      // absent is a change of that record (E1 is applied only where a value is compared with the result)
      const recs = (v: unknown): Rec[] => rows(v).map(({ id, ...fields }) => ({ id, fields: fields as Record<string, Json> }))
      for (const k of PLAIN_LISTS) {
        const [A, M, T] = [recs(a[k]), recs(m[k]), recs(t[k])]
        const want = mergeColl(A, M, T), got = recs(out[k])
        if (JSON.stringify(got.map((r) => r.id)) !== JSON.stringify(want.map((r) => r.id))) throw new Error(show('model: ids or order', k, { got: got.map((r) => r.id), want: want.map((r) => r.id) }))
        for (const [i, w] of want.entries()) {
          const [ra, rm, rt] = [A, M, T].map((list) => list.find((r) => r.id === w.id))
          // D1 / D2: both sides changed the record (or both made it) → each field from either side
          const clash = !!rm && !!rt && !same(rm.fields, rt.fields) && (!ra || (!same(rm.fields, ra.fields) && !same(rt.fields, ra.fields)))
          if (clash) count('A7 records both sides changed (D1, D2)')
          for (const f of new Set([...Object.keys(w.fields), ...Object.keys(got[i].fields)])) {
            const ok = clash ? [rm, rt].some((r) => eqv(r!.fields[f], got[i].fields[f])) : eqv(w.fields[f], got[i].fields[f])
            if (!ok) throw new Error(show('model: field', `${k}/${w.id}.${f}`, { a: ra, m: rm, t: rt, got: got[i], model: w }))
          }
          count('A7 records')
        }
      }
      for (const k of ['planScale', 'settings']) {
        const [A, M, T, O] = [a, m, t, out].map((b) => dict(b[k]) as Record<string, Json>)
        for (const key of new Set([...Object.keys(A), ...Object.keys(M), ...Object.keys(T), ...Object.keys(O)])) {
          count('A7 keys')
          if (!allowed(A[key], M[key], T[key]).some((v) => eqv(v, O[key]))) throw new Error(show('model: key', `${k}/${key}`, { a: A[key], m: M[key], t: T[key], out: O[key] }))
        }
      }
      for (const k of FACTS) {
        const [A, M, T, O] = [a, m, t, out].map((b) => b[k] as Json | undefined)
        count('A7 facts')
        if (!allowed(A, M, T).some((v) => eqv(v, O))) throw new Error(show('model: fact', k, { a: A, m: M, t: T, out: O }))
      }
    })
  })

  it('A8 independence: devices that changed different records come to the same state in any order (two and three devices)', async () => {
    await prove('A8', plan, (p) => {
      const a = blobOn(p, 'base', 'disjoint') as Blob
      const dev = (d: Device) => blobOn(p, d, 'disjoint') as Blob
      const [x, y, z] = [dev('m'), dev('t'), dev('z')]
      // the first save lands whole; each later device merges its blob with what the server holds
      const land = (order: Blob[]) => order.slice(1).reduce((server, mine) => merge(a, mine, server), order[0])
      const first = land([x, y])
      expectNoDiff('two devices: the order decides', LAW_KEYS, land([y, x]), first, { a, x, y }, true)
      const all = land([x, y, z])
      for (const order of [[x, z, y], [y, x, z], [y, z, x], [z, x, y], [z, y, x]]) {
        expectNoDiff('three devices: the order decides', LAW_KEYS, land(order), all, { a, x, y, z }, true)
      }
      count('A8 plans')
    })
  })

  it('A9 passengers: an object of a kind this build does not draw is carried untouched, and goes only when a side removed it', async () => {
    await prove('A9', plan, (p) => {
      const { a, m, t } = sides(p)
      const out = merge(a, m, t)
      const [A, M, T, O] = [a, m, t, out].map((b) => byId(b.objects))
      for (const id of new Set([...M.keys(), ...T.keys()])) {
        const [oa, om, ot, oo] = [A.get(id), M.get(id), T.get(id), O.get(id)]
        const held = [om, ot].filter((o): o is Row => !!o)
        if (![oa, om, ot].every((o) => !o || isPassenger(o as unknown as TacticalObject))) continue
        // the merging device runs a build that does not draw the kind: it cannot have made or changed it
        if (om && (!oa || !same(om as Json, oa as Json))) continue
        const removed = !!oa && (!om || !ot)
        count(removed ? 'A9 passenger removed by a side' : 'A9 passenger carried')
        if (removed) { if (oo) throw new Error(show('a removed passenger is back', id, { a: oa, m: om, t: ot, out: oo })); continue }
        if (!oo || !held.some((o) => eqv(o, oo))) throw new Error(show('a passenger is dropped or rewritten', id, { a: oa, m: om, t: ot, out: oo }))
      }
      // …and it rides in the derived views too
      const views = viewsOf(rows(out.objects) as unknown as TacticalObject[])
      for (const o of rows(out.objects) as unknown as TacticalObject[]) {
        if (!isPassenger(o) || !o.entity || o.sheet) continue
        if (!views.entities.some((e) => e.id === o.id)) throw new Error(show('a passenger is missing from the view', o.id, { out: o }))
      }
    })
    expect(counters['A9 passenger carried']).toBeGreaterThan(0)
  })

  it('A10 closed output: no key without a policy, no id that no input holds, the legacy views are the views of the merged objects', async () => {
    await prove('A10', plan, (p) => {
      const { a, m, t } = sides(p)
      const out = merge(a, m, t)
      for (const k of Object.keys(out)) if (!(k in MERGE_POLICY)) throw new Error(`key without a policy: ${k}`)
      for (const k of LISTS) {
        const known = new Set([a, m, t].flatMap((b) => rows(b[k]).map((r) => r.id)))
        for (const r of rows(out[k])) if (!known.has(r.id)) throw new Error(show('an id no input holds', k, { id: r.id }))
        count('A10 lists')
      }
      const views = json(viewsOf(rows(out.objects) as unknown as TacticalObject[]))
      for (const k of ['entities', 'drawings', 'board'] as const) {
        if (!eqv(out[k], views[k])) throw new Error(show('a legacy view is not the view of the merged objects', k, { out: out[k], view: views[k] }))
      }
    })
  })

  // A11 – «Merges compare JSON, not key order» (mergeWorkspace.ts header; the server's JSONB re-sorts
  // every object's keys). One property per part of the blob, so that one cause does not hide the next.
  const resort = (v: unknown): unknown => (Array.isArray(v) ? v.map(resort)
    : isObj(v) ? Object.fromEntries(Object.keys(v).sort().reverse().map((k) => [k, resort(v[k])])) : v)
  const hasPage = (o: TacticalObject) => o.sheet?.anno?.kind === 'form' && isFormData(o.sheet.anno.form)
  const hasReadings = (o: TacticalObject) => [o.entity, o.sheet?.anno].some((b) => Array.isArray(b?.readings) && b.readings.length > 0)
  const PARTS: Record<string, (o: TacticalObject) => boolean> = {
    'a Tafel page': hasPage,
    'an object with Messpunkt readings': (o) => !hasPage(o) && hasReadings(o),
    'any other object': (o) => !hasPage(o) && !hasReadings(o),
  }
  it('A11 key order does not count: every key but the objects', async () => {
    await prove('A11', plan, (p) => {
      const { a, m, t } = sides(p)
      expectNoDiff('key order changed the merge', SYNCED.filter((k) => !['objects', 'entities', 'drawings', 'board'].includes(k)),
        merge(resort(a) as Blob, m, resort(t) as Blob), merge(a, m, t), { a, m, t })
      count('A11 merges')
    })
  })
  it.each(Object.keys(PARTS))('A11 key order does not count: %s', async (part) => {
    await prove(`A11 ${part}`, plan, (p) => {
      const { a, m, t } = sides(p)
      const [got, want] = [merge(resort(a) as Blob, m, resort(t) as Blob), merge(a, m, t)].map((b) => byId(b.objects))
      const [A, M, T] = [a, m, t].map((b) => byId(b.objects))
      for (const id of new Set([...got.keys(), ...want.keys()])) {
        const held = [A.get(id), M.get(id), T.get(id)].filter((o): o is Row => !!o) as unknown as TacticalObject[]
        const which = Object.keys(PARTS).find((name) => held.some(PARTS[name])) ?? 'any other object'
        if (which !== part) continue
        count(`A11 ${part}`)
        if (!eqv(got.get(id), want.get(id))) {
          throw new Error(show('key order changed the merge', `objects/${id}`, { a: A.get(id), m: M.get(id), t: T.get(id), 'as stored': want.get(id), 're-sorted': got.get(id) }))
        }
      }
    })
  })

  it('A12 a map or Plan object both sides changed: with no clash reported, the result does not depend on which device merges', async () => {
    await prove('A12', plan, (p) => {
      const { a, m, t } = sides(p)
      const clashes = (mine: Blob, theirs: Blob) => {
        const keys = new Set<string>()
        const out = json(mergeWorkspace(json(a), json(mine), json(theirs), undefined, undefined, { onFormConflict: (c) => keys.add(c.key.split('|')[0]) }))
        return { out: byId(out.objects), keys }
      }
      const mt = clashes(m, t), tm = clashes(t, m)
      const [A, M, T] = [a, m, t].map((b) => byId(b.objects))
      for (const [id, oa] of A) {
        const [om, ot] = [M.get(id), T.get(id)]
        if (!om || !ot || eqv(om, oa) || eqv(ot, oa) || eqv(om, ot)) continue
        const [ta, tmine, ttheirs] = [oa, om, ot] as unknown as TacticalObject[]
        // rules of their own, not this one: a Tafel page (R20: `t` decides, the rest rides with the
        // merging device), the live-GPS follower (two follower changes stay mine), a passenger
        if ([ta, tmine, ttheirs].some((o) => o.sheet?.anno?.kind === 'form' || isPassenger(o))) continue
        // filter F6: Messpunkt rows on a body that is no `symbol`. The app writes none; the merge
        // neither counts them as shape nor merges them (mergeWorkspace · symbolReadings).
        if ([ta, tmine, ttheirs].some(strayReadings)) { count('A12 skipped: readings on a body that is no symbol'); continue }
        if (followerOnlyChange(ta, tmine) || followerOnlyChange(ta, ttheirs)) continue
        if (mt.keys.has(id) !== tm.keys.has(id)) throw new Error(show('a clash is reported by one device only', id, { a: oa, m: om, t: ot }))
        if (mt.keys.has(id)) { count('A12 clash reported'); continue }
        count('A12 no clash')
        if (!eqv(sameTimeRowsSorted(mt.out.get(id)), sameTimeRowsSorted(tm.out.get(id)))) {
          throw new Error(show('no clash reported, but the merging device decides', id, { a: oa, m: om, t: ot, 'm merges': mt.out.get(id), 't merges': tm.out.get(id) }))
        }
      }
    })
    expect(counters['A12 no clash']).toBeGreaterThan(0)
  })

  it('A13 records that merge field by field: a fact only one side changed keeps that change (Anwesenheit, Zeitplan, vehicle rows)', async () => {
    /** the facts of a record: the named units, and every other field alone */
    const check = (k: string, id: string, units: readonly (readonly string[])[], A: Record<string, unknown>, M: Record<string, unknown>, T: Record<string, unknown>, O: Record<string, unknown>, skip: readonly string[] = []) => {
      const named = new Set(units.flat())
      const all = [...units, ...[...new Set([...Object.keys(A), ...Object.keys(M), ...Object.keys(T)])].filter((f) => !named.has(f) && f !== 'id').map((f) => [f])]
      for (const unit of all) {
        if (unit.some((f) => skip.includes(f))) continue
        const changedM = unit.some((f) => !same(M[f] as Json, A[f] as Json)), changedT = unit.some((f) => !same(T[f] as Json, A[f] as Json))
        if (changedM === changedT) continue
        count(`A13 ${k}`)
        const from = changedM ? M : T
        if (!unit.every((f) => eqv(O[f], from[f]))) throw new Error(show('a fact one side changed is lost', `${k}/${id}.${unit.join('+')}`, { a: A, m: M, t: T, out: O }))
      }
    }
    await prove('A13', plan, (p) => {
      const { a, m, t } = sides(p)
      const out = merge(a, m, t)
      const maps = (k: string) => [a, m, t, out].map((b) => dict(b[k]))
      const each = (k: string, units: readonly (readonly string[])[]) => {
        const [A, M, T, O] = maps(k)
        for (const id of Object.keys(A)) {
          if (!isObj(M[id]) || !isObj(T[id])) continue
          // no side deleted the record: a merge that drops it must fail here, not pass as «nothing to compare»
          if (!isObj(O[id])) throw new Error(show('a record that both sides hold is gone', `${k}/${id}`, { a: A[id], m: M[id], t: T[id], out: O[id] }))
          check(k, id, units, dict(A[id]), dict(M[id]), dict(T[id]), dict(O[id]))
        }
      }
      each('attendance', [['status', 'intervals', 'checkedInAt', 'leftAt'], ['note', 'noteAt']])
      each('vehicleOverrides', [])
      const [A, M, T, O] = [a, m, t, out].map((b) => byId(b.shifts))
      for (const [id, sa] of A) {
        const [sm, st, so] = [M.get(id), T.get(id), O.get(id)]
        if (!sm || !st) continue
        if (!so) throw new Error(show('a record that both sides hold is gone', `shifts/${id}`, { a: sa, m: sm, t: st }))
        // from and to are two fields, but a pair assembled from two sides that is no block keeps mine's pair (module header)
        const side = (f: string) => (same(sm[f] as Json, sa[f] as Json) ? st[f] : sm[f])
        const block = Date.parse(String(side('from'))) < Date.parse(String(side('to')))
        check('shifts', id, [], sa, sm, st, so, block ? [] : ['from', 'to'])
      }
    })
    expect(counters['A13 attendance']).toBeGreaterThan(0)
  })

  it('A14 Trupp numbers: a merge that settles «Trupp N» is total and repeatable, and a second merge of its result moves nothing', async () => {
    await prove('A14', planNumbered, (p) => {
      const { a, m, t } = sides(p)
      // filter F5: what a device can hold (lib/truppNumbers header). One device never holds a
      // number twice, a numbered Trupp is named «Trupp <no>», and no device writes the `no` or
      // the name of a Trupp that exists: only a merge renumbers.
      const before = byId(a.trupps)
      const reachable = [a, m, t].every((side) => {
        const nos = rows(side.trupps).map((r) => r.no).filter((n) => n != null)
        return new Set(nos).size === nos.length && rows(side.trupps).every((r) => {
          const was = before.get(r.id)
          return (r.no == null || r.name === `Trupp ${String(r.no)}`) && (!was || (was.no === r.no && was.name === r.name))
        })
      })
      if (!reachable) return count('A14 skipped: a state no device can hold')
      const out = merge(a, m, t)
      // the device pushes `out` on top of `t`; a 409 with an unchanged server merges again
      const again = merge(t, out, t)
      expectNoDiff('a second merge of the result moved something', LAW_KEYS, again, out, { a, m, t })
      count('A14 merges')
    })
    expect(counters['A14 merges']).toBeGreaterThan(RUNS / 50)
  })
})
