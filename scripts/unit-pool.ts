// How Vitest runs the unit suite (vitest.config.ts · test): warm worker processes, in an order that
// keeps them warm.
//
// Vitest's default starts a fresh process per test file. On 895 files that was most of the bill
// (25.12.2026, CPU seconds over all workers): 409 s to load and build jsdom, 119 s for the setup
// file, 248 s of imports, and every test ran on code V8 had not optimized yet. Here a worker
// process stays, and unit-worker.ts gives each FILE the same things a fresh process would: its own
// jsdom window, its own globals, its own copy of every module of ours. What the files share is the
// code of node_modules, loaded and optimized once.
//
// A test that behaves differently here than alone: `pnpm test --pool=forks --isolate <file>` runs
// it in a fresh process.
import { readFileSync } from 'node:fs'
import { availableParallelism, loadavg } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  BaseSequencer, ForksPoolWorker,
  type PoolOptions, type PoolRunnerInitializer, type PoolTask, type TestSpecification, type WorkerRequest,
} from 'vitest/node'

const ENTRY = fileURLToPath(new URL('./unit-worker.ts', import.meta.url))

class WarmWorker extends ForksPoolWorker {
  override name = 'warm-forks'
  protected override entrypoint = ENTRY
  private file?: string

  constructor(private readonly options: PoolOptions) {
    super(options)
  }

  override send(message: WorkerRequest) {
    if (message.type === 'run') this.file = message.context.files[0]?.filepath
    super.send(message)
  }

  /** May this process take the next file? Not after a failure: a test that timed out is still
   *  running, and one that hung inside `act()` leaves React waiting for its end – every file after
   *  it would render nothing. So a failure stays in its own file, as with a process per file. */
  canReuse(task: PoolTask) {
    const { environment, project } = this.options
    const failed = project.vitest.state.getFiles(this.file ? [this.file] : []).some((file) => file.result?.state === 'fail')
    return !failed && task.context.environment.name === environment.name
      && JSON.stringify(task.context.environment.options) === JSON.stringify(environment.options)
  }
}

/** `test.pool`: needs `isolate: false`, which is what lets Vitest hand a worker its next file. */
export const warmForks: PoolRunnerInitializer = {
  name: 'warm-forks',
  createPoolWorker: (options) => new WarmWorker(options),
}

const isDom = ({ moduleId }: TestSpecification) => readFileSync(moduleId, 'utf8').includes('@vitest-environment jsdom')

/** `test.sequence.sequencer`: all jsdom files, then all node files, because a worker serves one
 *  environment and ends when the next file in the queue wants the other. */
export class WarmSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const { seed } = this.ctx.config.sequence
    const order = seed == null ? await super.sort(files) : shuffled(files, seed)
    const dom = new Set(order.filter(isDom))
    return [...dom, ...order.filter((file) => !dom.has(file))]
  }
}

/** `--sequence.seed=n`: the files in another order, the same for the same n (Fisher–Yates on
 *  mulberry32). Add `--sequence.shuffle` to shuffle the tests inside each file too. */
function shuffled(files: TestSpecification[], seed: number) {
  const out = [...files].sort((a, b) => (a.moduleId < b.moduleId ? -1 : 1))
  let state = seed | 0
  const random = () => {
    state = (state + 0x6D2B79F5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** Worker processes for this machine. CI's runner has 4 CPUs and nothing beside the suite: all of
 *  them. A larger one: three quarters of the CPUs it may use (a container's quota counts); fewer
 *  when it is busy already, so that no more than one and a half processes want each CPU and the
 *  tests stay clear of their 5 s; and no more than fit into memory at 1 GB each, with 4 GB left. */
export function unitWorkers(cpus = availableParallelism(), freeGb = process.availableMemory() / 2 ** 30, load = loadavg()[0]): number {
  if (cpus <= 4) return cpus
  const room = Math.max(4, Math.min(Math.floor(cpus * 0.75), Math.floor(cpus * 1.5 - load)))
  return Math.max(2, Math.min(room, Math.floor(freeGb - 4)))
}
