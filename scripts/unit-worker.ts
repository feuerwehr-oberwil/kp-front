// The worker process of the unit suite (started by unit-pool.ts, which says why it exists): it
// stays for many test files and gives each of them a clean start.
//
// Before a file: a new jsdom window (or none), from Vitest's own environment code.
// After a file, whether it passed or not:
//   · its timers are cleared: an interval a hook left running dies here, as it did with its process;
//   · fake timers, `vi.stubGlobal` and `vi.stubEnv` it did not take back are taken back;
//   · the jsdom window closes, and with it storage, history, listeners and patched DOM prototypes;
//   · every module of ours is evaluated again for the next file, and so are the packages in
//     `server.deps.inline` (vitest.config.ts): the ones that keep state a test can change;
//   · `globalThis`, the objects and classes on it (`URL.createObjectURL = …`, a property on
//     `navigator`) and `process.env` go back to what they were when the process started;
//   · its listeners for errors nobody catches are removed: they would hide the next file's errors.
// What a file still shares with the ones before it: the module state of the other packages (React,
// react-dom, Testing Library, MapLibre). ⚠️ React prints some warnings once per process, so «this
// renders without a React warning» may only be asserted for a warning it repeats (two equal keys).
//
// scripts/unit-pool.test.mjs runs two files that dirty all of this through one worker.
import type { EventEmitter } from 'node:events'
import { vi } from 'vitest'
import { init, runBaseTests, setupEnvironment } from 'vitest/worker'

type Worker = Parameters<typeof init>[0]
type State = Parameters<Worker['runTests']>[0]
type Traces = Parameters<Worker['runTests']>[1]
type Context = Parameters<NonNullable<Worker['setup']>>[0]
type Timer = NodeJS.Timeout | NodeJS.Immediate

// a test may replace these
const send = process.send?.bind(process)
const exit = process.exit.bind(process)
const { clearTimeout, clearImmediate } = globalThis

// ── Timers ──────────────────────────────────────────────────────────────────────────────────────
let timers: Timer[] | null = null // of the file that runs; null between files

/** The same function, but what it starts while a file runs is noted in `timers`. */
function noted<Start extends (...args: never[]) => Timer>(start: Start): Start {
  const wrapper = (...args: Parameters<Start>) => {
    const timer = start(...args)
    timers?.push(timer)
    return timer
  }
  // name, length and `util.promisify`'s variant
  return Object.defineProperties(wrapper, Object.getOwnPropertyDescriptors(start)) as unknown as Start
}
// Before the snapshot below: Vitest, React's scheduler and the tests all see these.
globalThis.setTimeout = noted(globalThis.setTimeout)
globalThis.setInterval = noted(globalThis.setInterval)
globalThis.setImmediate = noted(globalThis.setImmediate)

// ── Globals ─────────────────────────────────────────────────────────────────────────────────────
type Shape = Map<PropertyKey, PropertyDescriptor>
const shapeOf = (target: object): Shape => new Map(Reflect.ownKeys(target).map((key) => [key, Object.getOwnPropertyDescriptor(target, key) ?? {}]))
// Vitest puts its own console on the first file, and its state under these names
const isVitests = (key: PropertyKey) => typeof key === 'symbol' || key === 'console' || key === 'process' || key.toString().startsWith('__vitest')
// and on `Error` what turns a position in the transformed code back into the line of the test
const isVitestsStack = (key: PropertyKey) => key === 'prepareStackTrace'

/** Everything a test file could have changed on Node's globals: the names, and one level below
 *  them the properties of each object, class and prototype. */
const names = shapeOf(globalThis)
const shapes = new Map<object, Shape>([[globalThis, names]])
for (const [key, { value, get }] of names) {
  if (isVitests(key)) continue
  // node 25 warns when its own `localStorage` is only looked at
  const thing: unknown = get && String(key).endsWith('Storage') ? undefined : value ?? get?.call(globalThis)
  if (thing === globalThis || thing === null || (typeof thing !== 'object' && typeof thing !== 'function')) continue
  shapes.set(thing, shapeOf(thing))
  const { prototype } = thing as { prototype?: unknown }
  if (typeof prototype === 'object' && prototype !== null) shapes.set(prototype, shapeOf(prototype))
}

function restoreGlobals() {
  for (const [target, shape] of shapes) {
    const skip = target === globalThis ? isVitests : target === Error ? isVitestsStack : () => false
    for (const key of Reflect.ownKeys(target)) if (!shape.has(key) && !skip(key)) Reflect.deleteProperty(target, key)
    for (const [key, was] of shape) {
      if (skip(key)) continue
      const now = Object.getOwnPropertyDescriptor(target, key)
      if (!now || now.value !== was.value || now.get !== was.get || now.set !== was.set) Reflect.defineProperty(target, key, was)
    }
  }
}

const env = { ...process.env }
// written by Vitest for the worker, not by a test
const isVitestsEnv = (key: string) => key === 'SSR' || key.startsWith('VITEST')

function restoreEnv() {
  for (const key of Object.keys(process.env)) if (!(key in env) && !isVitestsEnv(key)) Reflect.deleteProperty(process.env, key)
  for (const [key, value] of Object.entries(env)) if (process.env[key] !== value && !isVitestsEnv(key)) process.env[key] = value
}

// ── Errors nobody catches ───────────────────────────────────────────────────────────────────────
/** Vitest reports such an error only while its own listener, named like the event, is the only one:
 *  a listener a file left behind would hide the errors of every file after it. */
function restoreErrorListeners() {
  const errors: EventEmitter = process // its own types want one call per event name
  for (const event of ['uncaughtException', 'unhandledRejection']) {
    for (const listener of errors.listeners(event)) if (listener.name !== event) errors.off(event, listener as () => void)
  }
}

// ── Modules ─────────────────────────────────────────────────────────────────────────────────────
/** Forget what the modules evaluated to, keep their code: the next file runs them again without
 *  asking the main process. A module the file mocked is forgotten whole, because its entry says so. */
function restoreModules({ idToModuleMap, urlToIdModuleMap, fileToModulesMap }: State['evaluatedModules']) {
  for (const [id, module] of idToModuleMap) {
    if (id.startsWith('mock:') || id.includes('_vitest_original') || (module.meta && 'mockedModule' in module.meta)) {
      idToModuleMap.delete(id)
      urlToIdModuleMap.delete(module.url)
      fileToModulesMap.get(module.file)?.delete(module)
    } else {
      module.promise = undefined
      module.exports = undefined
      module.evaluated = false
      module.importers.clear()
    }
  }
}

// ── The worker ──────────────────────────────────────────────────────────────────────────────────
let context: Context
let mocker: { reset(): void } | undefined

/** Vitest sends one file at a time, but with `--maxWorkers=1` all of them at once. (Only there can a
 *  failure reach the files after it: unit-pool.ts · canReuse has no say between them.) */
async function run(method: 'run' | 'collect', state: State, traces: Traces) {
  for (const file of state.ctx.files) {
    await runFile(method, { ...state, durations: { ...state.durations }, ctx: { ...state.ctx, files: [file] } }, traces)
  }
}

async function runFile(method: 'run' | 'collect', state: State, traces: Traces) {
  const closeEnvironment = await setupEnvironment({ ...context, ...state.ctx })
  timers = []
  try {
    await runBaseTests(method, state, traces)
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    // both functions ignore a timer of the other kind, and one that has fired
    for (const timer of timers) { clearTimeout(timer as NodeJS.Timeout); clearImmediate(timer as NodeJS.Immediate) }
    timers = null
    await closeEnvironment()
    mocker?.reset()
    restoreModules(state.evaluatedModules)
    restoreGlobals()
    restoreEnv()
    restoreErrorListeners()
    process.exit = exit // Vitest makes it throw while a file runs
  }
}

init({
  post: (message) => { send?.(message) },
  on: (listener) => { process.on('message', listener) },
  off: (listener) => { process.off('message', listener) },
  teardown: () => { process.removeAllListeners('message') },
  setup: (started) => { context = started },
  onModuleRunner: (runner) => { mocker = 'mocker' in runner ? runner.mocker as typeof mocker : undefined },
  runTests: (state, traces) => run('run', state, traces),
  collectTests: (state, traces) => run('collect', state, traces),
})
// the main process is gone: end, instead of failing to report it in a loop
process.on('error', (error: NodeJS.ErrnoException) => { if (error.code === 'ERR_IPC_CHANNEL_CLOSED' || error.code === 'EPIPE') exit(1) })
