// How Vitest runs the unit suite (vitest.config.ts · test): warm worker processes, in an order that
// keeps them warm, and shards of about equal length.
//
// Vitest's default starts a fresh process per test file. On 895 files that was most of the bill
// (CPU seconds over all workers): 409 s to load and build jsdom, 119 s for the setup
// file, 248 s of imports, and every test ran on code V8 had not optimized yet. Here a worker
// process stays, and unit-worker.ts gives each FILE the same things a fresh process would: its own
// jsdom window, its own globals, its own copy of every module of ours. What the files share is the
// code of node_modules, loaded and optimized once.
//
// A test that behaves differently here than alone: `pnpm test --pool=forks --isolate <file>` runs
// it in a fresh process.
import { readFileSync, statSync } from 'node:fs'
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
 *  environment and ends when the next file in the queue wants the other. Shards by estimated work
 *  instead of by file count. */
export class WarmSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const { seed } = this.ctx.config.sequence
    const order = seed == null ? await super.sort(files) : shuffled(files, seed)
    const dom = new Set(order.filter(isDom))
    return [...dom, ...order.filter((file) => !dom.has(file))]
  }

  /** Every shard takes the next largest file as soon as it is the emptiest. The estimate is the
   *  file's size, four times as much for a jsdom file: within 13 % of the mean of the measured
   *  times, and there is no table of times to keep. Same checkout, same shards. */
  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 }
    const work = files.map((file) => ({ file, cost: 4000 + statSync(file.moduleId).size * (isDom(file) ? 4 : 1) }))
      .sort((a, b) => b.cost - a.cost || (a.file.moduleId < b.file.moduleId ? -1 : 1))
    const shards = Array.from({ length: count }, () => ({ cost: 0, files: [] as TestSpecification[] }))
    for (const { file, cost } of work) {
      const emptiest = shards.reduce((least, shard) => (shard.cost < least.cost ? shard : least))
      emptiest.cost += cost
      emptiest.files.push(file)
    }
    return shards[index - 1].files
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
 *  them. A larger one: three quarters of the suite's `share` of the CPUs (a container's quota counts;
 *  `UNIT_CPUS` is the share of a suite that runs beside others: `just ci-all`); no more than the
 *  machine has idle, so that no more than one process wants each CPU; and no more than fit into
 *  memory at 1 GB each, with 4 GB left. */
export function unitWorkers(cpus = availableParallelism(), freeGb = process.availableMemory() / 2 ** 30, load = loadavg()[0], share = Number(process.env.UNIT_CPUS) || cpus): number {
  if (share <= 4) return share
  const room = Math.max(4, Math.min(Math.floor(share * 0.75), Math.floor(cpus - load)))
  return Math.max(2, Math.min(room, Math.floor(freeGb - 4)))
}
