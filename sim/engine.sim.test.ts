// Level B – the engine simulator. N real WorkspaceSync engines against the fake world of
// sim/world.ts, driven by generated commands (`fc.commands`), with every asynchronous step
// released by the scheduler of the run (`fc.scheduler`).
//
//   pnpm exec vitest run --config sim/vitest.config.ts sim/engine.sim.test.ts
//
// Environment:
//   SIM_SEED      first seed (default 1)
//   SIM_RUNS      runs per seed (default 200: fewer runs can miss a dropped answer, which check f needs)
//   SIM_MINUTES   length of the campaign; unset = the campaign test is skipped
//   SIM_CLIENTS   number of engines (default 3)
//   SIM_LINKS     how many of them are link sessions that write only Trupps (default 1)
//   SIM_STOP_STEPS  stop rule of the campaign: command steps without a new failure class (default 2,000,000)
//   SIM_COMMANDS  most commands in one run (default 40)
//   SIM_CHANGES   1 = over the real transport, which sends and gets differences (sim/wire.ts)
//   SIM_OUT       folder for `seeds.tsv`, `counters.json` and one file per failure
import { appendFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import * as fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as Wire from './wire'
import * as W from './world'
import { WorkspaceSync } from '../src/lib/api/workspaceSync'

// The engine's storage and transport, replaced from the test side. Nothing of the app changes.
vi.mock('../src/lib/idb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/idb')>()),
  idbRead: (key: string) => W.storage.idbRead(key),
  idbGet: (key: string) => W.storage.idbGet(key),
  idbKeys: (prefix: string) => W.storage.idbKeys(prefix),
  idbSet: (key: string, value: unknown) => W.storage.idbSet(key, value),
  idbUpdate: (key: string, update: (current: unknown) => unknown) => W.storage.idbUpdate(key, update),
  idbDel: (key: string) => W.storage.idbDel(key),
}))
vi.mock('../src/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/api')>()),
  apiGet: (path: string) => Wire.wire.apiGet(path),
  apiGetRaw: (path: string) => Wire.wire.apiGetRaw(path),
  apiPut: (path: string, body: Parameters<typeof Wire.wire.apiPut>[1]) => Wire.wire.apiPut(path, body),
  apiBeacon: (path: string, body: Parameters<typeof Wire.wire.apiBeacon>[1]) => Wire.wire.apiBeacon(path, body),
}))
const CHANGES = process.env.SIM_CHANGES === '1'
vi.mock('../src/lib/api/workspace', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/api/workspace')>()
  if (process.env.SIM_CHANGES === '1') return { ...real, ...lazyPages }
  return {
    ...real,
    getWorkspace: (id: string, after?: number) => W.transport.getWorkspace(id, after),
    putWorkspace: (id: string, ws: W.Blob, baseRev: number, _at?: string, _writer?: string, save?: string) => W.transport.putWorkspace(id, ws, baseRev, save),
    putWorkspaceTrupps: (id: string, trupps: unknown[], baseRev: number, _at?: string, _writer?: string, _version?: number, save?: string) => W.transport.putWorkspaceTrupps(id, trupps, baseRev, save),
    putWorkspaceTruppsBeacon: (id: string, trupps: unknown[], baseRev: number, _at?: string, _version?: number, save?: string) => W.transport.putWorkspaceTruppsBeacon(id, trupps, baseRev, save),
    putWorkspaceRecord: () => W.transport.putWorkspaceRecord(),
    putWorkspaceRecordBeacon: () => W.transport.putWorkspaceRecordBeacon(),
  }
})
/** The pages of a run over the real transport, filled in before the first test. */
const lazyPages = vi.hoisted(() => {
  const held: { pages?: ReturnType<typeof import('./wire').pagesOf> } = {}
  return {
    held,
    getWorkspace: (...a: [string, number?, never?]) => held.pages!.getWorkspace(...a),
    putWorkspace: (...a: [string, never, number]) => held.pages!.putWorkspace(...a),
    putWorkspaceTrupps: (...a: [string, never, number]) => held.pages!.putWorkspaceTrupps(...a),
    putWorkspaceTruppsBeacon: (...a: [string, never, number]) => held.pages!.putWorkspaceTruppsBeacon(...a),
  }
})
beforeAll(async () => {
  if (!CHANGES) return
  // `?page=n`: an instance of the module for each client, as each page has one
  lazyPages.held.pages = Wire.pagesOf(await Promise.all(Array.from({ length: CLIENTS }, (_, i) =>
    vi.importActual<typeof import('../src/lib/api/workspace')>(`../src/lib/api/workspace?page=${i}`))))
  W.followThroughTransport(lazyPages.held.pages.follow)
})

const env = (name: string, fallback: number): number => (process.env[name] ? Number(process.env[name]) : fallback)
const SEED = env('SIM_SEED', 1)
const RUNS = env('SIM_RUNS', 200)
const CLIENTS = env('SIM_CLIENTS', 3)
const COMMANDS = env('SIM_COMMANDS', 40)
const MINUTES = env('SIM_MINUTES', 0)
/** SIM_LINKS: how many of the clients (the last ones) are link sessions that write only Trupps. */
const LINKS = env('SIM_LINKS', 1)
/** SIM_STOP_STEPS: the campaign stops after this many command steps without a new failure class. */
const STOP_STEPS = env('SIM_STOP_STEPS', 2_000_000)
const OUT = process.env.SIM_OUT
const Engine = WorkspaceSync as unknown as W.EngineClass

// ── the commands ─────────────────────────────────────────────────────────────────────────────

type Command = fc.AsyncCommand<object, W.World>
const command = (name: string, act: (w: W.World) => void | Promise<void>): Command => ({
  check: () => true,
  run: async (_model, w) => {
    await act(w)
    await w.after(name)
  },
  toString: () => name,
})

const client = fc.nat({ max: CLIENTS - 1 })
const coll = fc.constantFrom<W.Coll>('timeline', 'objects', 'trupps')
const pick = fc.nat({ max: 7 })

const create = fc.tuple(client, coll).map(([c, k]) => command(`create(c${c}, ${k})`, (w) => w.create(c, k)))
const update = fc.tuple(client, coll, pick, fc.nat({ max: 1 })).map(([c, k, p, f]) => command(`update(c${c}, ${k}, ${p}, ${f})`, (w) => w.update(c, k, p, f)))
const remove = fc.tuple(client, coll, pick).map(([c, k, p]) => command(`delete(c${c}, ${k}, ${p})`, (w) => w.remove(c, k, p)))
const fact = fc.tuple(client, fc.nat({ max: 1 })).map(([c, k]) => command(`fact(c${c}, ${k})`, (w) => w.fact(c, k)))
const flush = client.map((c) => command(`flush(c${c})`, (w) => w.flush(c)))
const offline = client.map((c) => command(`offline(c${c})`, (w) => w.setOnline(w.clients[c], false)))
const online = client.map((c) => command(`online(c${c})`, (w) => w.setOnline(w.clients[c], true)))
/** deliver: release 1–5 scheduled steps. Which ones is the scheduler's choice: delay and reorder. */
const deliver = fc.integer({ min: 1, max: 5 }).map((n) => command(`deliver(${n})`, async (w) => { await w.step(n) }))
const drop = client.map((c) => command(`dropNextMessage(c${c})`, (w) => { w.clients[c].drop++; W.count('faults armed: drop') }))
const duplicate = client.map((c) => command(`duplicateNextRequest(c${c})`, (w) => { w.clients[c].duplicate++; W.count('faults armed: duplicate') }))
const tick = fc.constantFrom(50, 300, 1_000, 3_000, 8_000, 30_000, 60_000).map((ms) => command(`tick(${ms})`, (w) => w.tick(ms)))
const poll = client.map((c) => command(`follow(c${c})`, (w) => w.poll(w.clients[c])))
const reload = client.map((c) => command(`reload(c${c})`, (w) => w.restart(w.clients[c], 'reload')))
const crash = client.map((c) => command(`crash(c${c})`, (w) => w.restart(w.clients[c], 'crash')))
const serverDown = fc.constant(command('serverDown()', (w) => { if (!w.server.down) W.count('server restarts'); w.server.down = true; w.onRecord.clear() }))
const serverUp = fc.constant(command('serverUp()', (w) => { w.server.down = false }))
const shiftClock = fc.tuple(client, fc.constantFrom(-3_600_000, -5_000, 5_000, 3_600_000)).map(([c, ms]) =>
  command(`shiftClock(c${c}, ${ms})`, (w) => { w.clients[c].clockShift = ms; W.count('clock shifts') }))

/** An entry that is listed k times is picked k times as often. */
const commands = fc.commands([
  create, create, update, update, update, update, update, remove, remove, fact,
  deliver, deliver, deliver, deliver, deliver, deliver, deliver, deliver,
  tick, tick, tick, tick, poll, poll, poll, flush,
  offline, online, drop, duplicate, reload, crash, serverDown, serverUp, serverUp, shiftClock,
], { maxCommands: COMMANDS, size: 'max' })

// ── one seed ─────────────────────────────────────────────────────────────────────────────────

interface Outcome { seed: number; runs: number; failed: boolean; digest: string; cause: string; commands: string; path: string | null; shrinks: number }

/** One run: open every client, run the commands, wait for quiet, check a–d. */
async function oneRun(w: W.World, cmds: Iterable<Command>): Promise<void> {
  w.start()
  try {
    w.seedServer(2)
    for (const c of w.clients) w.open(c)
    await w.drain()
    w.throwIfFailed()
    await fc.asyncModelRun(() => ({ model: {}, real: w }), cmds)
    await w.quiesce()
    w.check()
    w.throwIfFailed()
  } finally {
    w.stop()
  }
}

/** `runs` generated runs from one seed. The digest covers the end state of each run that passed. */
async function simulate(seed: number, runs: number): Promise<Outcome> {
  type Details = { failed: boolean; seed: number; counterexamplePath: string | null; numRuns: number; numShrinks: number; errorInstance: unknown; counterexample: unknown[] | null }
  const seen: Details[] = []
  const digest = createHash('sha256')
  const property = fc.asyncProperty(fc.integer({ min: 0, max: 2 ** 31 - 1 }), fc.scheduler(), commands, async (rng, s, cmds) => {
    const w = new W.World(Engine, s, rng, CLIENTS, LINKS)
    await oneRun(w, cmds)
    digest.update(w.digest())
  })
  await fc.assert(property, { seed, numRuns: runs, noDefaultPlugins: true, plugins: [() => ({ onAllRunsComplete: (d) => { seen.push(d as unknown as Details) } })] })
  const d = seen[0]
  if (!d) throw new Error('fast-check reported no run')
  const cause = d.failed ? (d.errorInstance instanceof Error ? d.errorInstance.message : String(d.errorInstance)) : ''
  return { seed, runs: d.numRuns, failed: d.failed, digest: digest.digest('hex').slice(0, 16), cause, commands: d.counterexample ? String(d.counterexample[2]) : '', path: d.counterexamplePath, shrinks: d.numShrinks }
}

/** The class of a failure: its first line without the numbers. */
const classOf = (cause: string): string => cause.split('\n')[0].replace(/c\d+/g, 'cN').replace(/\d+/g, 'N')

afterAll(() => {
  if (OUT) writeFileSync(`${OUT}/counters.json`, JSON.stringify(W.counters, null, 1))
})

// ── the tests ────────────────────────────────────────────────────────────────────────────────

describe('Level B – the engine simulator', () => {
  it('B0 a real timer or a real request inside a run fails the run', () => {
    const w = new W.World(Engine, W.fifo(), 1, 1)
    w.start()
    try {
      expect(() => setInterval(() => {}, 10)).toThrow(/not allowed inside a run/)
      expect(() => setTimeout(() => {}, 10)).toThrow(/not allowed inside a run/) // no client owns it: it could only be a real one
      expect(() => fetch('http://192.0.2.1/')).toThrow(/not allowed inside a run/)
      expect(() => w.throwIfFailed()).toThrow(/a real timer or request inside a run/)
    } finally {
      w.stop()
    }
    expect(Date.now()).toBeGreaterThan(Date.UTC(2026, 11, 1)) // the real clock is back
  })

  it('B1 two devices, no faults: each one writes, both hold both writes after the quiet period', async () => {
    const w = new W.World(Engine, W.fifo(), 1, 2)
    w.start()
    try {
      for (const c of w.clients) w.open(c)
      await w.drain()
      w.create(0, 'timeline')
      w.create(1, 'objects')
      w.create(1, 'trupps')
      await w.quiesce()
      w.check()
      w.throwIfFailed()
      expect(W.toDoc(w.server.blob).colls.timeline).toHaveLength(1)
      expect(W.toDoc(w.clients[0].view).colls.objects).toHaveLength(1)
      expect(W.toDoc(w.clients[0].view).colls.trupps).toHaveLength(1)
    } finally {
      w.stop()
    }
  })

  it('B2 the same seed gives the same end states twice (check e)', async () => {
    const first = await simulate(SEED, RUNS)
    const second = await simulate(SEED, RUNS)
    expect(first.cause).toBe('')
    expect(second.digest).toBe(first.digest)
    expect(second.runs).toBe(first.runs)
    // check f: the runs really had conflicts, offline periods, retries, reloads and the other faults
    for (const name of [
      'conflicts (409)', 'merges with a server state', 'offline periods', 'retries: a save sent again after one that failed',
      'reloads', 'crashes', 'messages dropped: request', 'messages dropped: answer', 'messages duplicated', 'server restarts',
      'clock shifts', 'server states adopted by the follow', 'opens: from the cache', 'saves accepted: trupps', 'timers fired',
      ...(CHANGES ? ['answers: changes', 'answers: whole', 'answers: wrong changes', 'saves: as changes', 'saves: as changes, refused', 'saves: whole'] : []),
    ]) expect(W.counters[name] ?? 0, name).toBeGreaterThan(0)
  })

  it.skipIf(!MINUTES)('B3 the campaign: seed after seed until the time is over', async () => {
    const end = Date.now() + MINUTES * 60_000
    const classes = new Map<string, number>()
    let failures = 0
    let stepsAtLastNewClass = 0
    const steps = (): number => W.counters['command steps'] ?? 0
    for (let seed = SEED; Date.now() < end && steps() - stepsAtLastNewClass < STOP_STEPS; seed++) {
      const started = Date.now()
      const before = W.counters['command steps'] ?? 0
      const out = await simulate(seed, RUNS)
      const cls = out.failed ? classOf(out.cause) : ''
      if (out.failed) {
        failures++
        if (!classes.has(cls)) stepsAtLastNewClass = steps()
        classes.set(cls, (classes.get(cls) ?? 0) + 1)
        if (OUT && (classes.get(cls) ?? 0) <= 5) writeFileSync(`${OUT}/failure-seed-${seed}.json`, JSON.stringify({ ...out, class: cls }, null, 1))
      }
      const row = [new Date().toISOString(), seed, out.runs, (W.counters['command steps'] ?? 0) - before, Date.now() - started, out.failed ? 'FAIL' : 'pass', out.digest, cls]
      if (OUT) appendFileSync(`${OUT}/seeds.tsv`, row.join('\t') + '\n')
      if (OUT) writeFileSync(`${OUT}/counters.json`, JSON.stringify(W.counters, null, 1))
    }
    if (OUT) writeFileSync(`${OUT}/stop.json`, JSON.stringify({ stoppedBy: Date.now() < end ? 'steps without a new failure class' : 'time', commandSteps: steps(), stepsAtLastNewClass, failures, classes: Object.fromEntries(classes) }, null, 1))
    expect({ failures, classes: Object.fromEntries(classes) }).toEqual({ failures: 0, classes: {} })
  })
})
