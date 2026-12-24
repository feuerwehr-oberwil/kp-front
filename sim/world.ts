// The world of the engine simulator (Level B): N real WorkspaceSync engines in one process,
// with everything outside the engine replaced from the test side.
//
//   transport   sim/engine.sim.test.ts mocks lib/api/workspace → `transport` here: each request
//               is two scheduled hops (to the server, back) around a fake server with revisions.
//   storage     the test mocks lib/idb → `storage` here: one Map per client, one scheduled step
//               per operation, first-in first-out per client (as IndexedDB transactions are).
//   clock       `Date`, `setTimeout`, `clearTimeout` are virtual while a run is on. A timer fires
//               only from `World.tick`. `setInterval`, `setImmediate`, `fetch` fail the run.
//   randomness  `Math.random` is a seeded generator; the id source of the app uses both.
//   order       every asynchronous step goes through the `fc.scheduler` of the run.
//
// Which client a call belongs to comes from an AsyncLocalStorage context: the harness enters
// each engine call through `World.in`. A context of an older generation of a client (before a
// reload or a crash) is dead: its timers do not fire, its storage calls change nothing and its
// requests never answer.
//
// The expectation is a model in step with the events the fakes see (`Ref`, one per client):
//   edit              mine ← mine + the write
//   cache write       sent ← what the entry names: `sent`, or `sent` + mine. The engine notes a
//                     save there, before it leaves (an answer may never come).
//                     When it lands: disk ← a copy of the model; a reload starts from that copy
//   save leaves       it carries the state of the newest cache write of its page that landed:
//                     the engine sends after that write. The teardown beacon does not wait.
//   save accepted     server ← what the client sent
//   answer delivered  base ← what the client sent, sent ← nothing
//   save refused      sent ← `sent` without that state, when no other save of it left (D11)
//   GET delivered     unsent writes: mine ← modelMerge(ancestor, mine, server), base ← server
//                     nothing unsent: mine, base ← server
//                     ancestor: the newest state of `sent` that the server holds, else base (D11)
// `modelMerge` is the reference merge of sim/model.ts. The model never reads engine state.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { ApiError } from '../src/lib/api'
import { viewsOf, type TacticalObject } from '../src/lib/tacticalObjects'
import { modelMerge, same, ServerOrderModel, type Doc, type Json, type Op, type Rec } from './model'

export type Blob = Record<string, unknown>

/** The engine as the harness drives it (the real class is passed in by the test file). */
export interface Engine {
  init(): Promise<{ workspace: Blob | null; rev: number; fromCache: boolean }>
  save(ws: Blob): void
  flush(): Promise<void>
  pushOwed(): void
  adoptServer(ws: Blob, rev: number): void
  flushKeepalive(): void
  dispose(): void
  onApplyMerged?: (ws: Blob, rev: number) => void
  readonly hasUnsynced: boolean
  readonly rev: number
  readonly workspace: Blob
  readonly syncStatus: string
}
export type EngineClass = new (incidentId: string, opts?: { debounceMs?: number; cacheWaitMs?: number; slice?: 'trupps' }) => Engine
/** A save waits for its cache write, at most this long (the engine's `cacheWaitMs`). The storage
 *  of a run has no clock of its own, so the limit must never cut in: a day of the virtual clock. */
const CACHE_WAIT_MS = 86_400_000

// ── the data of a run ────────────────────────────────────────────────────────────────────────
// Three collections and two single facts. Each record has only facts that the merge handles on
// their own (docs R15), so the record-level and the fact-level reading of the docs agree.

export const COLLS = { timeline: ['text'], objects: ['label', 'coord'], trupps: ['ziel', 'funkkanal'] } as const
export type Coll = keyof typeof COLLS
export const FACTS = ['pickedObjectId', 'intakeReviewedAt'] as const

const emptyDoc = (): Doc => ({ colls: { timeline: [], objects: [], trupps: [] }, facts: {} })
const rowsOf = (blob: Blob | null | undefined, k: string): Record<string, Json>[] =>
  Array.isArray(blob?.[k]) ? (blob[k] as Record<string, Json>[]) : []

/** A blob as the model sees it. */
export function toDoc(blob: Blob | null | undefined): Doc {
  return {
    colls: {
      timeline: rowsOf(blob, 'timeline').map((r) => ({ id: String(r.id), fields: { text: r.text } })),
      objects: rowsOf(blob, 'objects').map((r) => {
        const e = (r.entity ?? {}) as Record<string, Json>
        return { id: String(r.id), fields: { label: e.label, coord: e.coord } }
      }),
      trupps: rowsOf(blob, 'trupps').map((r) => ({ id: String(r.id), fields: { ziel: r.ziel, funkkanal: r.funkkanal } })),
    },
    facts: Object.fromEntries(FACTS.flatMap((k) => (blob?.[k] != null ? [[k, blob[k] as Json] as const] : []))),
  }
}

/** One write on the model. An update of a record that is gone changes nothing (R13). */
export function applyDoc(doc: Doc, op: Op): Doc {
  if (op.kind === 'fact') return { ...doc, facts: { ...doc.facts, [op.key]: op.value } }
  const list = doc.colls[op.coll] ?? []
  const next: Rec[] =
    op.kind === 'create' ? (list.some((r) => r.id === op.id) ? list : [...list, { id: op.id, fields: op.fields }])
    : op.kind === 'delete' ? list.filter((r) => r.id !== op.id)
    : list.map((r) => (r.id === op.id ? { id: r.id, fields: { ...r.fields, [op.field]: op.value } } : r))
  return { ...doc, colls: { ...doc.colls, [op.coll]: next } }
}

const newRow = (op: Extract<Op, { kind: 'create' }>): Record<string, unknown> =>
  op.coll === 'timeline' ? { id: op.id, t: '10:00', icon: 'i', text: op.fields.text }
  : op.coll === 'objects' ? { id: op.id, entity: { id: op.id, kind: 'symbol', layer: 'lage', coord: op.fields.coord, label: op.fields.label } }
  : { id: op.id, name: `X ${op.id}`, entryPressureBar: 300, entryTime: '', lastContactTime: '', status: 'angemeldet', ziel: op.fields.ziel, funkkanal: op.fields.funkkanal }

/** One write on the blob of a view, as the app's save builder leaves it: the legacy views of
 *  the objects are derived again (src/lib/workspace.ts builds them with `viewsOf` on each save). */
export function applyBlob(view: Blob, op: Op): Blob {
  if (op.kind === 'fact') return { ...view, [op.key]: op.value }
  const list = rowsOf(view, op.coll) as Record<string, unknown>[]
  const next =
    op.kind === 'create' ? [...list, newRow(op)]
    : op.kind === 'delete' ? list.filter((r) => r.id !== op.id)
    : list.map((r) => {
        if (r.id !== op.id) return r
        return op.coll === 'objects' ? { ...r, entity: { ...(r.entity as object), [op.field]: op.value } } : { ...r, [op.field]: op.value }
      })
  const out: Blob = { ...view, [op.coll]: next }
  return op.coll === 'objects' ? { ...out, ...(JSON.parse(JSON.stringify(viewsOf(next as unknown as TacticalObject[]))) as Blob) } : out
}

/** PostgreSQL JSONB keeps object keys sorted by length, then bytes: the server's answer has
 *  another key order than the blob a client built. */
export function jsonb<T>(v: T): T {
  if (Array.isArray(v)) return v.map(jsonb) as T
  if (v === null || typeof v !== 'object') return v
  const keys = Object.keys(v).filter((k) => (v as Blob)[k] !== undefined)
    .sort((a, b) => Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b)))
  return Object.fromEntries(keys.map((k) => [k, jsonb((v as Blob)[k])])) as T
}

// ── the order of the asynchronous steps ──────────────────────────────────────────────────────

/** What the world needs of a scheduler. `fc.scheduler()` has it; so has `fifo()` below. */
export interface Sched {
  schedule<T>(task: Promise<T>, label?: string): Promise<T>
  count(): number
  waitNext(n: number): Promise<void>
}

/** A scheduler for a plain test: steps are released oldest first, or by a part of their label. */
export function fifo(): Sched & { labels(): string[]; release(part: string): Promise<void> } {
  const queue: { label: string; go: () => void }[] = []
  const tick = (): Promise<void> => new Promise((resolve) => real.setImmediate(resolve))
  return {
    schedule: (task, label = '') => new Promise((resolve) => queue.push({ label, go: () => resolve(task) })),
    count: () => queue.length,
    labels: () => queue.map((q) => q.label),
    async waitNext(n) {
      for (let i = 0; i < n; i++) {
        queue.shift()?.go()
        await tick()
      }
    },
    async release(part) {
      const i = queue.findIndex((q) => q.label.includes(part))
      if (i < 0) throw new SimFailure(`sim: no scheduled step named "${part}" (scheduled: ${queue.map((q) => q.label).join(' | ')})`)
      queue.splice(i, 1)[0].go()
      await tick()
    },
  }
}

// ── counters (check f) ───────────────────────────────────────────────────────────────────────

export const counters: Record<string, number> = {}
export const count = (name: string, n = 1): void => { counters[name] = (counters[name] ?? 0) + n }

// ── the world ────────────────────────────────────────────────────────────────────────────────

type Ctx = { c: number; gen: number }
const als = new AsyncLocalStorage<Ctx>()

/** A write of the run, with what became of it. */
export interface OpRec { n: number; client: number; op: Op; committedRev: number | null; acked: boolean }

/** The model of one client. Every field is replaced, never changed in place. `sent`: the states
 *  the device noted for a save at `baseRev` that has no answer yet, oldest first (MODEL.md, D11). */
interface Ref { base: Doc; mine: Doc; baseRev: number; dirty: boolean; opCount: number; pending: readonly OpRec[]; sent: readonly Doc[] }
const freshRef = (): Ref => ({ base: emptyDoc(), mine: emptyDoc(), baseRev: 0, dirty: false, opCount: 0, pending: [], sent: [] })

/** How many states without an answer a device keeps: the first one, then the newest (D11). */
const SENT_KEPT = 4
/** A save is noted: its state is kept until an answer comes. The same state twice in a row is one. */
function noteSent(sent: readonly Doc[], state: Doc): readonly Doc[] {
  if (sent.length && same(sent[sent.length - 1] as unknown as Json, state as unknown as Json)) return sent
  return [...(sent.length < SENT_KEPT ? sent : [sent[0], ...sent.slice(2)]), state]
}
/** Does the server's copy hold each change that leads from `base` to `state`? Read on the values
 *  (MODEL.md, D11): each fact that the state wrote is in the copy, and each record that it deleted
 *  is gone from it. Not read through `modelMerge`: that lets a delete of the server stand against
 *  an edit (R13), so it would call a record held that the copy lacks. */
function holds(base: Doc, state: Doc, server: Doc): boolean {
  const fact = (was: Json | undefined, now: Json | undefined, held: Json | undefined): boolean => same(was, now) || same(now, held)
  if (!FACTS.every((k) => fact(base.facts[k], state.facts[k], server.facts[k]))) return false
  return (Object.keys(COLLS) as Coll[]).every((coll) => {
    const [b, c, h] = [base, state, server].map((doc) => new Map(doc.colls[coll].map((r) => [r.id, r.fields])))
    return [...new Set([...b.keys(), ...c.keys()])].every((id) => {
      const [was, now, held] = [b.get(id), c.get(id), h.get(id)]
      if (same(was, now) || same(now, held)) return true
      return !!now && !!held && COLLS[coll].every((f) => fact(was?.[f], now[f], held[f]))
    })
  })
}
/** The ancestor of a merge with the server's copy: the newest sent state of which the copy holds
 *  each change, else the last acknowledged state. */
function ancestor(r: Ref, server: Doc): Doc {
  let base = r.base
  for (const state of r.sent) if (holds(base, state, server)) base = state
  return base
}

export interface Client {
  i: number
  incident: string
  gen: number
  /** generations that ended with a reload: their storage writes still land (a crash drops them) */
  graceful: Set<number>
  online: boolean
  clockShift: number
  engine: Engine | null
  ready: boolean
  booting: boolean
  view: Blob
  disk: Map<string, unknown>
  diskTail: Promise<void>
  ref: Ref
  refDisk: Ref | null
  /** the model as the newest cache write of the page that lives held it, once that write landed:
   *  the state a save of this page carries. `null` until this page has such a write. */
  refLanded: Ref | null
  drop: number
  duplicate: number
  /** the last save of this client got no good answer (for the retry counter) */
  failedSave: boolean
  /** the states of `ref.sent` that this page noted and that no save has left for yet */
  noted: Doc[]
  /** the state of `ref.sent` that only the save on its way stands for: the server's «no» to that
   *  save takes it off the list. Not a state that the page found in its cache, and not one that a
   *  beacon carried too: nobody hears the answer to those saves (MODEL.md, D11). */
  sole: Doc | null
  /** a link session: it may write the Trupps and nothing else (the engine's `slice` option) */
  link: boolean
}

interface Timer { at: number; fn: () => void; ctx: Ctx }

const real = {
  setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval,
  setImmediate: globalThis.setImmediate, Date: globalThis.Date, random: Math.random, fetch: globalThis.fetch,
}
/** The start of every run on the virtual clock. */
const EPOCH = real.Date.UTC(2026, 6, 6, 10, 0, 0)
const never = <T>(): Promise<T> => new Promise<T>(() => {})
/** Let every pending microtask run. The one real timer the harness uses; the app cannot reach it. */
const settle = (): Promise<void> => new Promise((resolve) => real.setImmediate(resolve))

/** The world of the run that is on (the fakes are module mocks: they find it here). */
let world: World | null = null
const activate = (w: World | null): void => { world = w }
const theWorld = (): World => {
  if (!world) throw new Error('sim: a fake was called outside a run')
  return world
}

export class SimFailure extends Error {}
let runSeq = 0

export class World {
  readonly clients: Client[]
  readonly server = { blob: {} as Blob, rev: 1, doc: emptyDoc(), down: false }
  readonly ops: OpRec[] = []
  /** the accept-order model: writes in the order the server accepted them (sim/model.ts) */
  readonly naive = new ServerOrderModel()
  readonly timers = new Map<number, Timer>()
  now = 0
  private timerSeq = 0
  private idSeq = 0
  private valueSeq = 0
  private rng: number
  private failure: string | null = null
  private readonly log: string[] = []

  constructor(
    private readonly Engine: EngineClass,
    readonly s: Sched,
    seed: number,
    clients: number,
    /** the filters that are on: the generator keeps away from these kinds of failure (sim/README.md) */
    private readonly known: ReadonlySet<string> = new Set(),
    /** how many of the clients (the last ones) are link sessions that write only the Trupps */
    links = 0,
  ) {
    this.rng = seed >>> 0
    // An incident id of its own for each run: the engine module keeps state per incident (its
    // map of cache writes in flight), and a run that stopped at a failed check leaves writes there.
    const run = ++runSeq
    this.clients = Array.from({ length: clients }, (_, i): Client => ({
      i, incident: `sim-run${run}-c${i}`, gen: 0, graceful: new Set(), online: true, clockShift: 0, engine: null, ready: false,
      booting: false, view: {}, disk: new Map(), diskTail: Promise.resolve(), ref: freshRef(), refDisk: null, refLanded: null, drop: 0, duplicate: 0, failedSave: false, noted: [], sole: null, link: i >= clients - links,
    }))
  }

  /** Records the server holds before a client opens: `perColl` in each collection. They count
   *  as accepted and acknowledged writes of nobody, so check b covers them too. */
  seedServer(perColl: number): void {
    let blob: Blob = {}
    for (const coll of Object.keys(COLLS) as Coll[]) {
      for (let i = 0; i < perColl; i++) {
        const op: Op = { kind: 'create', coll, id: `${coll[0]}s-${++this.idSeq}`, fields: Object.fromEntries(COLLS[coll].map((f) => [f, this.newValue(f)])) }
        blob = applyBlob(blob, op)
        this.server.doc = applyDoc(this.server.doc, op)
        this.ops.push({ n: this.ops.length + 1, client: -1, op, committedRev: this.server.rev, acked: true })
        this.naive.commit('seed', this.naive.write('seed', op))
      }
    }
    this.server.blob = jsonb(blob)
  }

  // ── globals ────────────────────────────────────────────────────────────────────────────────

  /** Replace the clock, the timers and the randomness. `stop` puts the real ones back. */
  start(): void {
    activate(this)
    const clock = (): number => EPOCH + this.now + (this.clients[als.getStore()?.c ?? -1]?.clockShift ?? 0)
    class SimDate extends real.Date {
      constructor(...args: unknown[]) {
        if (args.length === 0) super(clock())
        else super(...(args as [number]))
      }
      static now(): number { return clock() }
    }
    const g = globalThis as Record<string, unknown>
    g.Date = SimDate
    g.setTimeout = (fn: (...a: unknown[]) => void, ms = 0, ...args: unknown[]): number => {
      const ctx = als.getStore()
      if (!ctx) return this.forbidden('setTimeout outside a client context')
      const id = ++this.timerSeq
      this.timers.set(id, { at: this.now + Math.max(0, ms), fn: () => fn(...args), ctx })
      return id
    }
    g.clearTimeout = (id: unknown): void => { if (typeof id === 'number') this.timers.delete(id) }
    g.setInterval = (): never => this.forbidden('setInterval')
    g.setImmediate = (): never => this.forbidden('setImmediate')
    g.fetch = (): never => this.forbidden('fetch (a real request)')
    Math.random = () => this.random()
  }

  stop(): void {
    const g = globalThis as Record<string, unknown>
    g.Date = real.Date
    g.setTimeout = real.setTimeout
    g.clearTimeout = real.clearTimeout
    g.setInterval = real.setInterval
    g.setImmediate = real.setImmediate
    g.fetch = real.fetch
    Math.random = real.random
    activate(null)
  }

  /** A real timer or a real request inside a run fails the run. */
  private forbidden(what: string): never {
    count('real timers or requests refused')
    this.fail(`a real timer or request inside a run: ${what}`)
    throw new SimFailure(`sim: ${what} is not allowed inside a run`)
  }

  /** mulberry32 */
  random(): number {
    this.rng = (this.rng + 0x6d2b79f5) >>> 0
    let t = this.rng
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  // ── failures ───────────────────────────────────────────────────────────────────────────────

  /** Record the first failed check. The command loop throws it (`throwIfFailed`). */
  fail(what: string, detail?: unknown): void {
    if (this.failure) return
    this.failure = detail === undefined ? what : `${what}\n${JSON.stringify(detail, null, 1)}`
  }

  throwIfFailed(): void {
    if (!this.failure) return
    const line = (name: string, blob: Blob | undefined) => `${name}: ${JSON.stringify(toDoc(blob))}`
    const replicas = [
      `server rev ${this.server.rev}: ${JSON.stringify(toDoc(this.server.blob))}`,
      ...this.clients.flatMap((c) => [
        line(`c${c.i} view${c.link ? ' (link)' : ''}`, c.view),
        line(`c${c.i} engine (rev ${c.engine?.rev ?? '–'}, unsent ${c.engine?.hasUnsynced ?? '–'})`, c.engine?.workspace),
        `c${c.i} model: ${JSON.stringify(c.ref.mine)}`,
      ]),
    ]
    throw new SimFailure(`${this.failure}\n-- replicas --\n${replicas.join('\n')}\n-- steps --\n${this.log.slice(-60).join('\n')}`)
  }

  note(line: string): void { this.log.push(line) }

  /** The end of one command: every microtask has run, and a failed check stops the run here. */
  async after(command: string): Promise<void> {
    await settle()
    count('command steps')
    this.log.push(`· ${command}`)
    this.throwIfFailed()
  }

  // ── contexts and steps ─────────────────────────────────────────────────────────────────────

  /** Run engine code as client `c` (its timers, storage and requests belong to this generation). */
  in<T>(c: Client, fn: () => T): T {
    return als.run({ c: c.i, gen: c.gen }, fn)
  }

  /** Who calls a fake. */
  here(): { c: Client; ctx: Ctx; live: boolean } {
    const ctx = als.getStore()
    if (!ctx) {
      this.fail('app code ran outside a client context')
      throw new SimFailure('sim: no client context')
    }
    const c = this.clients[ctx.c]
    return { c, ctx, live: ctx.gen === c.gen }
  }

  /** One asynchronous step: it happens when the scheduler of the run releases it. */
  task(label: string): Promise<void> {
    return this.s.schedule(Promise.resolve(), label)
  }

  /** Release `n` scheduled steps, in the order the scheduler picks. */
  async step(n = 1): Promise<number> {
    let done = 0
    for (; done < n && this.s.count() > 0; done++) {
      await this.s.waitNext(1)
      await settle()
    }
    count('steps released', done)
    return done
  }

  /** Release steps until none is left. */
  async drain(limit = 5_000): Promise<void> {
    await settle()
    let done = 0
    while (this.s.count() > 0) {
      if (++done > limit) return this.fail(`more than ${limit} steps and the clients are still working (check d)`)
      await this.step(1)
    }
  }

  /** Move the virtual clock. Due timers of live clients fire in time order. */
  async tick(ms: number): Promise<void> {
    const end = this.now + ms
    for (let guard = 0; guard < 10_000; guard++) {
      let next: [number, Timer] | null = null
      for (const e of this.timers) {
        if (e[1].at <= end && (!next || e[1].at < next[1].at || (e[1].at === next[1].at && e[0] < next[0]))) next = e
      }
      if (!next) break
      this.timers.delete(next[0])
      this.now = Math.max(this.now, next[1].at)
      if (next[1].ctx.gen !== this.clients[next[1].ctx.c].gen) continue // a timer of a dead page
      count('timers fired')
      als.run(next[1].ctx, next[1].fn)
      await settle()
    }
    this.now = end
  }

  // ── the network ────────────────────────────────────────────────────────────────────────────

  private take(c: Client, what: 'drop' | 'duplicate'): boolean {
    if (c[what] <= 0) return false
    c[what]--
    return true
  }

  /**
   * One request of client `c`: a hop to the server, the server's handler, a hop back.
   * A dropped request never reaches the server. A dropped answer leaves the server's change in
   * place and the client with «no network» (status 0). A duplicated request is handled twice,
   * the client gets the first answer. `answer: false` is a beacon: nobody waits.
   * A caller whose page is gone (reload, crash) never gets an answer.
   */
  async net<T>(c: Client, label: string, handle: () => T, opts: { answer: boolean } = { answer: true }): Promise<T> {
    const gen = c.gen
    count(`requests: ${label}`)
    if (!c.online) {
      await this.task(`c${c.i} ${label} ✗ offline`)
      if (gen !== c.gen) return never()
      count('requests failed: client offline')
      throw new ApiError(0, 'offline')
    }
    await this.task(`c${c.i} ${label} →`)
    let result: { ok: T } | { err: unknown }
    if (!c.online || this.take(c, 'drop')) {
      count('messages dropped: request')
      result = { err: new ApiError(0, 'no network') }
    } else {
      const once = (): { ok: T } | { err: unknown } => {
        try { return { ok: handle() } } catch (err) { return { err } }
      }
      result = once()
      if (this.take(c, 'duplicate')) {
        count('messages duplicated')
        once()
      }
      if (!opts.answer) return undefined as T
      await this.task(`c${c.i} ${label} ←`)
      if (!c.online || this.take(c, 'drop')) {
        count('messages dropped: answer')
        result = { err: new ApiError(0, 'no network') }
      }
    }
    if (gen !== c.gen) return never()
    if ('err' in result) throw result.err
    return result.ok
  }

  serverGet(): { res: { workspace: Blob; workspace_rev: number }; doc: Doc } {
    if (this.server.down) {
      count('requests refused: server down')
      throw new ApiError(503, 'Service Unavailable')
    }
    return { res: { workspace: jsonb(structuredClone(this.server.blob)), workspace_rev: this.server.rev }, doc: this.server.doc }
  }

  serverPut(c: Client, kind: 'full' | 'trupps', body: Blob | unknown[], baseRev: number, sent: Doc, carried: readonly OpRec[]): { workspace: null; workspace_rev: number } {
    if (this.server.down) {
      count('requests refused: server down')
      throw new ApiError(503, 'Service Unavailable')
    }
    if (baseRev !== this.server.rev) {
      count('conflicts (409)')
      throw new ApiError(409, 'Workspace wurde zwischenzeitlich geändert')
    }
    this.server.blob = jsonb(kind === 'full' ? (body as Blob) : { ...this.server.blob, trupps: body })
    this.server.rev++
    this.server.doc = sent
    count(`saves accepted: ${kind}`)
    for (const o of carried) {
      if (o.committedRev !== null) continue
      o.committedRev = this.server.rev
      this.naive.commit(`c${c.i}`, this.naive.write(`c${c.i}`, o.op))
    }
    this.note(`server rev ${this.server.rev} ← c${c.i} (${kind})`)
    return { workspace: null, workspace_rev: this.server.rev }
  }

  // ── clients ────────────────────────────────────────────────────────────────────────────────

  /** Start the engine of a client. It becomes ready when its `init` has run to the end. */
  open(c: Client): void {
    const gen = c.gen
    c.booting = true
    c.ready = false
    c.refLanded = null
    c.noted = []
    c.sole = null
    const opts = { debounceMs: 3000, cacheWaitMs: CACHE_WAIT_MS }
    const engine = this.in(c, () => new this.Engine(c.incident, c.link ? { ...opts, slice: 'trupps' } : opts))
    engine.onApplyMerged = (ws) => {
      if (c.gen !== gen) return
      c.view = ws
      count('merged states handed to the view')
    }
    c.engine = engine
    this.in(c, () => engine.init()).then(
      (opened) => {
        if (c.gen !== gen) return
        c.view = opened.workspace ?? {}
        c.ready = true
        count(opened.fromCache ? 'opens: from the cache' : 'opens: from the server')
        if (engine.hasUnsynced) this.in(c, () => engine.pushOwed())
      },
      (e: unknown) => {
        if (c.gen !== gen) return
        c.engine = null
        count('opens: failed (no cache, no server)')
        if (!(e instanceof ApiError)) this.fail(`c${c.i}: init threw ${String(e)}`)
      },
    )
  }

  /** A reload (the page runs its teardown, storage writes still land) or a crash (nothing runs,
   *  storage writes that did not land are lost). Memory is lost, storage is kept. */
  restart(c: Client, how: 'reload' | 'crash'): void {
    if (how === 'reload') {
      const engine = c.engine
      if (engine) this.in(c, () => { engine.flushKeepalive(); engine.dispose() })
      c.graceful.add(c.gen)
    }
    count(how === 'reload' ? 'reloads' : 'crashes')
    c.gen++
    c.engine = null
    c.view = {}
    this.open(c)
  }

  /** One write of a user on client `c`. `make` reads the view and says what changes. */
  edit(c: Client, make: (view: Blob) => Op | null): void {
    const engine = c.engine
    if (!engine || !c.ready) return count('edits skipped: client not open')
    const op = make(c.view)
    if (!op) return count('edits skipped: nothing to change')
    if (c.link && (op.kind === 'fact' || op.coll !== 'trupps')) return count('edits skipped: a link session writes only Trupps')
    c.view = applyBlob(c.view, op)
    const rec: OpRec = { n: this.ops.length + 1, client: c.i, op, committedRev: null, acked: false }
    this.ops.push(rec)
    c.ref = { ...c.ref, mine: applyDoc(c.ref.mine, op), dirty: true, opCount: c.ref.opCount + 1, pending: [...c.ref.pending, rec] }
    count(`edits: ${op.kind}`)
    this.note(`c${c.i} ${JSON.stringify(op)}`)
    this.in(c, () => engine.save(c.view))
  }

  // Every id and every value of a run is new: a value at the end names the write it came from.
  private newId(c: Client, coll: Coll): string { return `${coll[0]}${c.i}-${++this.idSeq}` }
  private newValue(field: string): Json {
    const n = ++this.valueSeq
    return field === 'coord' ? [n, 47] : field === 'funkkanal' ? n : `v${n}`
  }

  create(ci: number, coll: Coll): void {
    const c = this.clients[ci]
    this.edit(c, () => ({ kind: 'create', coll, id: this.newId(c, coll), fields: Object.fromEntries(COLLS[coll].map((f) => [f, this.newValue(f)])) }))
  }

  /** Change one fact of the record number `pick` of the view (modulo its length). */
  update(ci: number, coll: Coll, pick: number, fieldNo: number): void {
    this.edit(this.clients[ci], (view) => {
      const rows = rowsOf(view, coll)
      if (!rows.length) return null
      const field = COLLS[coll][fieldNo % COLLS[coll].length]
      return { kind: 'update', coll, id: String(rows[pick % rows.length].id), field, value: this.newValue(field) }
    })
  }

  remove(ci: number, coll: Coll, pick: number): void {
    this.edit(this.clients[ci], (view) => {
      const rows = rowsOf(view, coll)
      if (!rows.length) return null
      const id = String(rows[pick % rows.length].id)
      if (this.known.has('unanswered-create') && this.heldWithoutAncestor(coll, id)) {
        count('filter: delete of a record whose creation is not answered – skipped')
        return null
      }
      return { kind: 'delete', coll, id }
    })
  }

  /** Does some client hold the record while its merge ancestor (in memory or in the cache) does
   *  not? Then the server's answer to the save that created it did not reach that client (yet).
   *  The filter `unanswered-create` keeps a delete away from such a record. Where another device
   *  changed a record of that save in between, the engine cannot tell that the save landed, and
   *  the deleted record comes back: the limit that repro/lost-answer.test.ts has as expected
   *  failures (sim/README.md, «The known limit and its filter»). */
  private heldWithoutAncestor(coll: Coll, id: string): boolean {
    const lacks = (r: Ref | null): boolean => !!r && r.mine.colls[coll].some((x) => x.id === id) && !r.base.colls[coll].some((x) => x.id === id)
    return this.clients.some((c) => lacks(c.ref) || lacks(c.refDisk))
  }

  fact(ci: number, keyNo: number): void {
    this.edit(this.clients[ci], () => ({ kind: 'fact', key: FACTS[keyNo % FACTS.length], value: this.newValue('fact') }))
  }

  flush(ci: number): void {
    const c = this.clients[ci]
    const engine = c.engine
    if (engine && c.ready) void this.in(c, () => engine.flush())
  }

  /** One round of the live follow, as src/lib/useIncidentSync.ts does it: nothing is adopted
   *  while the engine holds unsent writes, checked again after the round trip. */
  poll(c: Client): void {
    const engine = c.engine
    const gen = c.gen
    if (!engine || !c.ready || engine.hasUnsynced) return
    this.net(c, 'GET (follow)', () => this.serverGet()).then(
      ({ res, doc }) => {
        if (c.gen !== gen || engine.hasUnsynced || res.workspace_rev <= engine.rev) return
        if (c.ref.pending.length) this.fail(`c${c.i}: the follow adopts a server state while writes are owed`)
        c.ref = { ...c.ref, base: doc, mine: doc, baseRev: res.workspace_rev, dirty: false, sent: [] }
        this.in(c, () => engine.adoptServer(res.workspace, res.workspace_rev))
        c.view = res.workspace
        count('server states adopted by the follow')
      },
      () => count('follow rounds failed'),
    )
  }

  setOnline(c: Client, online: boolean): void {
    if (c.online === online) return
    c.online = online
    if (!online) return count('offline periods')
    // the app's `online` handler: reopen an Einsatz that could not open, else push what is owed
    const engine = c.engine
    if (!engine) this.open(c)
    else if (c.ready) void this.in(c, () => engine.flush())
  }

  // ── the quiet period and the checks ────────────────────────────────────────────────────────

  /** No more faults. Let every client finish: deliver, let timers run, follow the server. */
  async quiesce(): Promise<void> {
    this.server.down = false
    for (const c of this.clients) {
      c.drop = 0
      c.duplicate = 0
      c.clockShift = 0
      c.online = true
    }
    for (let round = 0; round < 12; round++) {
      for (const c of this.clients) {
        const engine = c.engine
        if (!engine) this.open(c)
        else if (c.ready && engine.hasUnsynced) void this.in(c, () => engine.flush())
      }
      await this.drain()
      await this.tick(61_000)
      await this.drain()
      for (const c of this.clients) this.poll(c)
      await this.drain()
      await this.tick(1_000)
      await this.drain()
      if (this.failure || this.quiet()) return
    }
  }

  private liveTimers(): number {
    let n = 0
    for (const t of this.timers.values()) if (t.ctx.gen === this.clients[t.ctx.c].gen) n++
    return n
  }

  private quiet(): boolean {
    return this.s.count() === 0 && this.liveTimers() === 0 &&
      this.clients.every((c) => c.engine && c.ready && !c.engine.hasUnsynced && c.engine.rev === this.server.rev)
  }

  /** The checks after the quiet period (a–d, sim/README.md). */
  check(): void {
    const server = this.server
    // d · no queue item stuck
    for (const c of this.clients) {
      const e = c.engine
      if (!e || !c.ready) { this.fail(`check d: c${c.i} did not open in the quiet period`); continue }
      if (e.hasUnsynced || e.syncStatus !== 'synced') this.fail(`check d: c${c.i} still holds unsent writes (status ${e.syncStatus}, rev ${e.rev}, server ${server.rev})`)
      if (c.ref.pending.length) this.fail(`check d: c${c.i} owes ${c.ref.pending.length} writes by the model`, c.ref.pending.map((o) => o.op))
    }
    if (this.s.count() > 0) this.fail(`check d: ${this.s.count()} steps still scheduled`)
    if (this.liveTimers() > 0) this.fail(`check d: ${this.liveTimers()} timers still armed`)
    // a · all replicas and the server hold the same state
    for (const c of this.clients) {
      if (!c.engine) continue
      const cached = c.disk.get(`kp-front-ws-${c.incident}`) as { workspace?: Blob; baseRev?: number; dirty?: boolean } | undefined
      const copies: [string, unknown][] = [['view', c.view], ['engine', c.engine.workspace], ['cache', cached?.workspace]]
      for (const [name, copy] of copies) {
        if (!same(copy as Json, server.blob as Json)) this.fail(`check a: the ${name} of c${c.i} differs from the server`, { [name]: copy, server: server.blob })
      }
      if (cached && (cached.dirty || cached.baseRev !== server.rev)) this.fail(`check a: the cache of c${c.i} is at rev ${cached.baseRev} (dirty ${cached.dirty}), the server at ${server.rev}`)
    }
    // c · the state equals the model
    if (!same(toDoc(server.blob) as unknown as Json, server.doc as unknown as Json)) this.fail('check c: the server differs from the model', { server: toDoc(server.blob), model: server.doc })
    for (const c of this.clients) {
      if (!same(c.ref.mine as unknown as Json, server.doc as unknown as Json)) this.fail(`check c: the model of c${c.i} differs from the model of the server`, { client: c.ref.mine, server: server.doc })
    }
    // b · each acknowledged write is present, or replaced by a rule
    const end = toDoc(server.blob)
    for (const o of this.ops) {
      if (o.committedRev === null) { count('writes lost with a crashed page before they were stored'); continue }
      const verdict = this.verdict(o, end)
      count(`writes at the end: ${verdict}${o.acked ? '' : ' (answer never delivered)'}`)
      if (verdict === 'LOST') {
        const what = o.op.kind === 'delete' ? 'a deleted record is back (R13)' : `an accepted ${o.op.kind} is lost`
        this.fail(`check b: ${what} – write ${o.n} of c${o.client}`, { write: o.op, acknowledged: o.acked, acceptedAtRev: o.committedRev, end })
      }
    }
    // the accept-order model (writes in the order the server accepted them): counted, not failed
    const naive = this.naive.snapshot()
    const naiveSame = FACTS.every((k) => same(naive.facts[k], end.facts[k])) && (Object.keys(COLLS) as Coll[]).every((k) =>
      same(naive.colls[k] ?? {}, Object.fromEntries(end.colls[k].map((r) => [r.id, r.fields]))))
    count(naiveSame ? 'runs that end as the accept-order model says' : 'runs that end otherwise than the accept-order model (D10)')
    count('runs checked')
  }

  /** Check b for one write the server accepted. */
  private verdict(o: OpRec, end: Doc): 'present' | 'deleted-by-rule' | 'overwritten-by-rule' | 'LOST' {
    // A write may lose to a write of another device, or to a later one of its own device (R15).
    // Its own device's OLDER write is no rule: that is a lost write.
    const accepted = this.ops.filter((x) => x.committedRev !== null && x !== o && (x.client !== o.client || x.n > o.n))
    if (o.op.kind === 'fact') {
      const { key, value } = o.op
      if (same(end.facts[key], value)) return 'present'
      return accepted.some((x) => x.op.kind === 'fact' && x.op.key === key && same(x.op.value, end.facts[key])) ? 'overwritten-by-rule' : 'LOST'
    }
    const { coll, id } = o.op
    const rec = end.colls[coll].find((r) => r.id === id)
    const deleted = this.ops.some((x) => x.committedRev !== null && x.op.kind === 'delete' && x.op.coll === coll && x.op.id === id)
    if (o.op.kind === 'delete') return rec ? 'LOST' : 'present'
    if (!rec) return deleted ? 'deleted-by-rule' : 'LOST'
    if (deleted) return 'present' // a deleted record is back: the delete itself is the lost write
    if (o.op.kind === 'create') return 'present'
    const { field, value } = o.op
    if (same(rec.fields[field], value)) return 'present'
    const others = accepted.filter((x) => x.op.kind !== 'fact' && x.op.kind !== 'delete' && x.op.coll === coll && x.op.id === id)
    const byRule = others.some((x) => (x.op.kind === 'update' ? x.op.field === field && same(x.op.value, rec.fields[field]) : x.op.kind === 'create' && same(x.op.fields[field], rec.fields[field])))
    return byRule ? 'overwritten-by-rule' : 'LOST'
  }

  /** The end state as one short value (check e: same seed, same digest). */
  digest(): string {
    const state = { rev: this.server.rev, server: jsonb(this.server.blob), views: this.clients.map((c) => jsonb(c.view)), now: this.now, ops: this.ops.length }
    return createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 16)
  }
}

// ── the fakes the module mocks call ──────────────────────────────────────────────────────────

/** Check c at every cache write: the entry the engine stores is the entry the model holds.
 *  Returns the states the entry names for saves without an answer. The engine notes a save in
 *  the cache before it leaves, so the entry may name one state more than the model: the state
 *  the device holds now. */
function checkEntry(w: World, c: Client, entry: { workspace?: Blob; base?: Blob; baseRev?: number; dirty?: boolean; unanswered?: { rev: number; sent: Blob[] } }): readonly Doc[] {
  const r = c.ref
  const got = { mine: toDoc(entry.workspace), base: toDoc(entry.base), baseRev: entry.baseRev, dirty: entry.dirty }
  const want = { mine: r.mine, base: r.base, baseRev: r.baseRev, dirty: r.dirty }
  if (!same(got as unknown as Json, want as unknown as Json)) w.fail(`check c: c${c.i} stores a cache entry the model does not hold`, { engine: got, model: want })
  const stored = entry.unanswered && entry.unanswered.rev === entry.baseRev ? entry.unanswered.sent.map(toDoc) : []
  if (![r.sent, noteSent(r.sent, r.mine)].some((list) => same(stored as unknown as Json, list as unknown as Json))) {
    w.fail(`check c: c${c.i} stores a list of saves without an answer that the model does not hold`, { engine: stored, model: r.sent })
  }
  return stored
}

/** One storage operation: first-in first-out per client, one scheduled step each. */
async function disk<T>(label: string, apply: (c: Client) => T, dead: T): Promise<T> {
  const w = theWorld()
  const { c, ctx, live } = w.here()
  if (!live) return dead
  const before = c.diskTail
  let done!: () => void
  c.diskTail = new Promise<void>((resolve) => (done = resolve))
  await before
  await w.task(`c${c.i} storage ${label}`)
  try {
    return ctx.gen === c.gen || c.graceful.has(ctx.gen) ? apply(c) : dead
  } finally {
    done()
  }
}

const mainKey = (c: Client): string => `kp-front-ws-${c.incident}`

/** What replaces src/lib/idb. */
export const storage = {
  idbRead<T>(key: string): Promise<{ ok: true; value: T | null }> {
    return disk('read', (c) => {
      // the first read of the main slot after a (re)start: the model starts from the stored copy
      if (key === mainKey(c) && c.booting) {
        c.booting = false
        c.ref = c.refDisk ? { ...c.refDisk } : freshRef()
      }
      return { ok: true as const, value: (structuredClone(c.disk.get(key)) ?? null) as T | null }
    }, { ok: true as const, value: null })
  },
  async idbGet<T>(key: string): Promise<T | null> {
    return (await storage.idbRead<T>(key)).value
  },
  idbKeys(prefix: string): Promise<{ ok: true; value: string[] }> {
    return disk('keys', (c) => ({ ok: true as const, value: [...c.disk.keys()].filter((k) => k.startsWith(prefix)) }), { ok: true as const, value: [] })
  },
  idbSet(key: string, value: unknown): Promise<boolean> {
    const w = theWorld()
    const { c, ctx, live } = w.here()
    const copy = structuredClone(value)
    const main = live && key === mainKey(c)
    if (main) {
      const sent = checkEntry(w, c, copy as Blob)
      // one state more than before: the page noted a save that has yet to leave. A state that the
      // list named before is not new: an earlier save stands for it too
      const added = sent[sent.length - 1]
      const grew = sent.length > 0 && !same(sent as unknown as Json, c.ref.sent as unknown as Json)
      if (grew && !c.ref.sent.some((state) => same(state as unknown as Json, added as unknown as Json))) c.noted.push(added)
      c.ref = { ...c.ref, sent }
    }
    const ref = main ? c.ref : null
    return disk('write', (c) => {
      c.disk.set(key, copy)
      if (ref) c.refDisk = ref
      if (ref && ctx.gen === c.gen) c.refLanded = ref
      count('storage writes')
      return true
    }, true)
  },
  idbUpdate<T>(key: string, update: (current: T | null) => T | null | undefined): Promise<boolean> {
    return disk('update', (c) => {
      const next = update((structuredClone(c.disk.get(key)) ?? null) as T | null)
      if (next === null) c.disk.delete(key)
      else if (next !== undefined) c.disk.set(key, structuredClone(next))
      if (key === mainKey(c)) theWorld().fail(`c${c.i}: an update of the main slot is not modelled`)
      return true
    }, true)
  },
  idbDel(key: string): Promise<void> {
    return disk('delete', (c) => {
      c.disk.delete(key)
      if (key === mainKey(c)) c.refDisk = null
    }, undefined)
  },
}

/** A save of client `c` as the model sees it: what is sent must be the state `from` holds – the
 *  model of the cache write the save waited for, or the model as it is (the teardown beacon). */
function sending(w: World, c: Client, kind: 'full' | 'trupps', body: Blob | unknown[], baseRev: number, from: Ref): { sent: Doc; carried: readonly OpRec[]; opCount: number } {
  const sentDoc = kind === 'full' ? toDoc(body as Blob) : { ...from.base, colls: { ...from.base.colls, trupps: toDoc({ trupps: body }).colls.trupps } }
  if (!same(sentDoc as unknown as Json, from.mine as unknown as Json)) w.fail(`check c: c${c.i} sends a state the model does not hold (${kind})`, { engine: sentDoc, model: from.mine })
  if (baseRev !== from.baseRev) w.fail(`check c: c${c.i} sends base_rev ${baseRev}, the model holds ${from.baseRev}`)
  if (!c.ref.sent.some((state) => same(state as unknown as Json, from.mine as unknown as Json))) w.fail(`check c: c${c.i} sends a state its cache does not name (${kind})`, { sent: from.mine, named: c.ref.sent })
  return { sent: from.mine, carried: from.pending, opCount: from.opCount }
}

async function put(kind: 'full' | 'trupps', body: Blob | unknown[], baseRev: number): Promise<{ workspace: null; workspace_rev: number }> {
  const w = theWorld()
  const { c, live } = w.here()
  if (!live) return never()
  const stored = structuredClone(body)
  // the engine sends a save after the cache write that names it landed: it carries that state
  const { sent, carried, opCount } = sending(w, c, kind, stored, baseRev, c.refLanded ?? c.ref)
  if (c.failedSave) count('retries: a save sent again after one that failed')
  c.failedSave = false
  // the first save of a state that this page noted: for now it alone stands for that state
  const first = c.noted.findIndex((state) => same(state as unknown as Json, sent as unknown as Json))
  if (first >= 0) c.noted.splice(first, 1)
  c.sole = first >= 0 ? sent : null
  const res = await w.net(c, `PUT ${kind}`, () => w.serverPut(c, kind, stored, baseRev, sent, carried)).catch((e: unknown) => {
    c.failedSave = true
    // the server said «no» (409): that save did not land. No answer at all keeps the state.
    if (c.sole === sent && e instanceof ApiError && e.status === 409) {
      const at = c.ref.sent.map((state) => same(state as unknown as Json, sent as unknown as Json)).lastIndexOf(true)
      c.ref = { ...c.ref, sent: c.ref.sent.filter((_, i) => i !== at) }
      count('saves refused: the state leaves the list of saves without an answer')
    }
    if (c.sole === sent) c.sole = null
    throw e
  })
  if (c.sole === sent) c.sole = null
  // the answer reached the page that sent the save
  c.ref = { ...c.ref, base: sent, baseRev: res.workspace_rev, dirty: c.ref.opCount !== opCount, pending: c.ref.pending.filter((o) => !carried.includes(o)), sent: [] }
  for (const o of carried) o.acked = true
  count('saves acknowledged')
  return res
}

function beacon(kind: 'trupps', body: unknown[], baseRev: number): void {
  const w = theWorld()
  const { c, live } = w.here()
  if (!live) return
  const stored = structuredClone(body)
  const { sent, carried } = sending(w, c, kind, stored, baseRev, c.ref)
  // nobody hears the answer to a beacon: its state stays noted, whatever the server says to
  // another save of the same state
  c.noted = c.noted.filter((state) => !same(state as unknown as Json, sent as unknown as Json))
  if (c.sole && same(c.sole as unknown as Json, sent as unknown as Json)) c.sole = null
  count('teardown beacons')
  w.net(c, 'BEACON trupps', () => w.serverPut(c, kind, stored, baseRev, sent, carried), { answer: false }).catch(() => count('teardown beacons lost'))
}

/** What replaces the transport functions of src/lib/api/workspace. */
export const transport = {
  async getWorkspace(_id: string): Promise<{ workspace: Blob; workspace_rev: number }> {
    const w = theWorld()
    const { c, live } = w.here()
    if (!live) return never()
    const { res, doc } = await w.net(c, 'GET', () => w.serverGet())
    // the engine now merges its unsent writes with this state, or takes it as it is
    const r = c.ref
    const from = ancestor(r, doc)
    if (r.dirty) count(from === r.base ? 'merges with a server state' : 'merges with a server state, against a save that got no answer')
    // a revision the device holds already ends no list: a save that left at it can still land
    c.ref = { ...r, mine: r.dirty ? modelMerge(from, r.mine, doc) : doc, base: doc, baseRev: res.workspace_rev, sent: res.workspace_rev === r.baseRev ? r.sent : [] }
    return res
  },
  putWorkspace: (_id: string, workspace: Blob, baseRev: number) => put('full', workspace, baseRev),
  putWorkspaceTrupps: (_id: string, trupps: unknown[], baseRev: number) => put('trupps', trupps, baseRev),
  putWorkspaceTruppsBeacon: (_id: string, trupps: unknown[], baseRev: number) => beacon('trupps', trupps, baseRev),
  putWorkspaceRecord: (): never => { throw new SimFailure('sim: the record slice is not part of the simulator') },
  putWorkspaceRecordBeacon: (): never => { throw new SimFailure('sim: the record slice is not part of the simulator') },
}
