// Reference model for the sync rules of docs/sync-and-offline.md (see sim/MODEL.md).
// Plain data, no network, storage, clock or randomness. Written from the doc alone: it reads
// neither the merge code nor the engine. At most 200 lines.
//
// Two parts:
//  - `modelMerge`: the three-way merge the docs describe, on an abstract document
//    (collections of records by id, plus single-fact keys). Level A compares the real
//    merge with it where the docs decide, and uses `allowed` where they do not (MODEL.md §4).
//  - `ServerOrderModel`: what the server must hold after a run. Operations are applied
//    in the order in which the server committed the saves that carried them (Level B, check c).

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
/** One record of a mergeable collection: an id and its facts (one fact per field, D9). */
export type Rec = { id: string; fields: Record<string, Json> }
/** An abstract workspace: ordered collections merged by id, and keys that are one fact each. */
export type Doc = { colls: Record<string, Rec[]>; facts: Record<string, Json> }

/** Structural equality of plain JSON, key order ignored. */
export function same(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined || a === null || b === null) return false
  if (typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((v, i) => same(v, b[i]))
  }
  const ka = Object.keys(a).filter((k) => a[k] !== undefined)
  const kb = Object.keys(b).filter((k) => b[k] !== undefined)
  return ka.length === kb.length && ka.every((k) => same(a[k], b[k]))
}

const byId = (list: readonly Rec[]): Map<string, Rec> => new Map(list.map((r) => [r.id, r]))

/** One fact, three-way: the side that changed it stands; both changed → the merging device (mine). R15, D3. */
function mergeFact(base: Json | undefined, mine: Json | undefined, theirs: Json | undefined): Json | undefined {
  if (same(mine, base)) return theirs
  return mine
}

/** One record both sides hold: field by field (R15; D1 and D2 for the undecided cases). */
function mergeRec(base: Rec | undefined, mine: Rec, theirs: Rec): Rec {
  const fields: Record<string, Json> = {}
  for (const k of new Set([...Object.keys(theirs.fields), ...Object.keys(mine.fields)])) {
    const v = mergeFact(base?.fields[k], mine.fields[k], theirs.fields[k])
    if (v !== undefined) fields[k] = v
  }
  return { id: mine.id, fields }
}

/**
 * One collection, three-way by id (R12). A record of the ancestor that one side no longer
 * holds is gone (R13: delete beats concurrent edit). Order: the server's records in the
 * server's order, then the local-only ones in local order (R14).
 */
export function mergeColl(base: readonly Rec[], mine: readonly Rec[], theirs: readonly Rec[]): Rec[] {
  const b = byId(base)
  const m = byId(mine)
  const t = byId(theirs)
  const out: Rec[] = []
  for (const rec of theirs) {
    const local = m.get(rec.id)
    if (local) out.push(mergeRec(b.get(rec.id), local, rec))
    else if (!b.has(rec.id)) out.push(rec) // new on the server
    // else: in the ancestor, removed locally → stays removed
  }
  for (const rec of mine) {
    if (t.has(rec.id)) continue // merged above
    if (!b.has(rec.id)) out.push(rec) // new locally
    // else: in the ancestor, removed on the server → stays removed
  }
  return out
}

/** The whole document: every collection by id, every other key as one fact. */
export function modelMerge(base: Doc, mine: Doc, theirs: Doc): Doc {
  const colls: Record<string, Rec[]> = {}
  for (const k of new Set([...Object.keys(theirs.colls), ...Object.keys(mine.colls)])) {
    colls[k] = mergeColl(base.colls[k] ?? [], mine.colls[k] ?? [], theirs.colls[k] ?? [])
  }
  const facts: Record<string, Json> = {}
  for (const k of new Set([...Object.keys(theirs.facts), ...Object.keys(mine.facts)])) {
    const v = mergeFact(base.facts[k], mine.facts[k], theirs.facts[k])
    if (v !== undefined) facts[k] = v
  }
  return { colls, facts }
}

/**
 * The values a merged fact may take. One side changed → that side only. Both changed
 * (a case of MODEL.md §4) → either side. Used where the docs do not decide which side wins.
 */
export function allowed(base: Json | undefined, mine: Json | undefined, theirs: Json | undefined): (Json | undefined)[] {
  if (same(mine, theirs)) return [mine]
  if (same(mine, base)) return [theirs]
  if (same(theirs, base)) return [mine]
  return [mine, theirs]
}

// ── Level B: the server-order model ─────────────────────────────────────────────────────

/** One write of a client. `seq` counts the client's writes from 1. */
export type Op =
  | { kind: 'create'; coll: string; id: string; fields: Record<string, Json> }
  | { kind: 'update'; coll: string; id: string; field: string; value: Json }
  | { kind: 'delete'; coll: string; id: string }
  | { kind: 'fact'; key: string; value: Json }

export type Verdict = 'present' | 'deleted-by-rule' | 'overwritten-by-rule' | 'LOST'

/**
 * The state the server must hold. `write` records what a client did (in the client's
 * order). `commit(client, upTo)` is called when the server accepted a save of `client`
 * that carried its writes 1..upTo: the writes not yet committed are applied, in order.
 *  - a delete leaves a tombstone: no later write brings the id back (R13);
 *  - an update of a missing or deleted id is dropped (R13);
 *  - an update of a fact another client changed in between stands (R15: the change
 *    transmitted later wins).
 */
export class ServerOrderModel {
  readonly colls = new Map<string, Map<string, Record<string, Json>>>()
  readonly facts = new Map<string, Json>()
  readonly tombstones = new Set<string>()
  private readonly log = new Map<string, Op[]>()
  private readonly done = new Map<string, number>()
  /** Last committed writer per fact, to explain an overwritten acknowledged write. */
  private readonly lastWriter = new Map<string, { client: string; seq: number }>()

  /** A client made write number `seq` (its own count). */
  write(client: string, op: Op): number {
    const list = this.log.get(client) ?? []
    this.log.set(client, list)
    list.push(op)
    return list.length
  }

  /** The server accepted a save of `client` that held its writes 1..upTo. */
  commit(client: string, upTo: number): void {
    const list = this.log.get(client) ?? []
    for (let seq = (this.done.get(client) ?? 0) + 1; seq <= upTo; seq++) this.apply(client, seq, list[seq - 1])
    this.done.set(client, Math.max(this.done.get(client) ?? 0, upTo))
  }

  /** How many writes of `client` the server holds. */
  committed(client: string): number {
    return this.done.get(client) ?? 0
  }

  private coll(name: string): Map<string, Record<string, Json>> {
    const c = this.colls.get(name) ?? new Map<string, Record<string, Json>>()
    this.colls.set(name, c)
    return c
  }

  private apply(client: string, seq: number, op: Op): void {
    if (op.kind === 'fact') {
      this.facts.set(op.key, op.value)
      this.lastWriter.set(`fact:${op.key}`, { client, seq })
      return
    }
    const key = `${op.coll}/${op.id}`
    const coll = this.coll(op.coll)
    if (op.kind === 'delete') {
      coll.delete(op.id)
      this.tombstones.add(key)
    } else if (op.kind === 'create') {
      if (!this.tombstones.has(key) && !coll.has(op.id)) coll.set(op.id, { ...op.fields })
    } else {
      const rec = coll.get(op.id)
      if (!rec) return // deleted meanwhile: delete beats edit
      rec[op.field] = op.value
      this.lastWriter.set(`${key}.${op.field}`, { client, seq })
    }
  }

  /** Check b: is a committed write of `client` still there, or gone by which rule? */
  verdict(client: string, seq: number, actual: (op: Op) => Json | undefined): Verdict {
    const op = (this.log.get(client) ?? [])[seq - 1]
    if (op.kind === 'delete') return actual(op) === undefined ? 'present' : 'LOST'
    const key = op.kind === 'fact' ? `fact:${op.key}` : `${op.coll}/${op.id}`
    if (op.kind !== 'fact' && this.tombstones.has(key)) return actual(op) === undefined ? 'deleted-by-rule' : 'LOST'
    if (op.kind === 'create') return actual(op) !== undefined ? 'present' : 'LOST'
    const last = this.lastWriter.get(op.kind === 'fact' ? key : `${key}.${op.field}`)
    if (last && (last.client !== client || last.seq !== seq)) return 'overwritten-by-rule'
    return same(actual(op), op.value) ? 'present' : 'LOST'
  }

  /** The model's state as plain JSON, ids sorted: the form check c compares. */
  snapshot(): { colls: Record<string, Record<string, Record<string, Json>>>; facts: Record<string, Json> } {
    const colls: Record<string, Record<string, Record<string, Json>>> = {}
    for (const [name, recs] of [...this.colls].sort(([a], [b]) => a.localeCompare(b))) {
      colls[name] = Object.fromEntries([...recs].sort(([a], [b]) => a.localeCompare(b)))
    }
    return { colls, facts: Object.fromEntries([...this.facts].sort(([a], [b]) => a.localeCompare(b))) }
  }
}
