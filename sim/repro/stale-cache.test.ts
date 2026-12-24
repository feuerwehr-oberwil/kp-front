// @vitest-environment jsdom
// A page that is killed around a save, as a plain test: no generator, no simulator world. One
// real WorkspaceSync engine per page, the app's real IndexedDB layer on fake-indexeddb, a server
// of 20 lines.
//
//   pnpm exec vitest run sim/repro/stale-cache.test.ts
//
// A page that dies: `page()` starts a new module graph (`vi.resetModules()`), and from then on
// the old page's storage writes and requests go nowhere. IndexedDB stays.
//
// The one fault that is put in: a cache write that the engine handed to IndexedDB does not
// commit. fake-indexeddb cannot kill a page, so the test double of `idbSet` holds that write
// back, or refuses it. A browser does lose such a write when the page's process is killed in the
// few milliseconds of the commit. A tab that is closed in the normal way loses nothing.
//
// The rule (sim/MODEL.md, D12): a save leaves after its cache write is done. A page that is
// killed in that window has sent nothing that its cache does not name, so the reopened page and
// the server agree. The save used to leave beside the cache write: the server held v12, the
// cache said v11, and the reopened page put v11 back over v12 – on every device, with no notice.
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Ws = Record<string, unknown>
type CacheWrite = 'lands' | 'does not end' | 'fails'

const server = vi.hoisted(() => ({
  ws: {} as Record<string, unknown>,
  rev: 1,
  /** the label of each save the server accepted, in order */
  saves: [] as string[],
  /** answers that wait for `held.shift()()` while `hold` is set */
  held: [] as (() => void)[],
  hold: false,
  /** the save is stored, the answer never comes */
  mute: false,
}))
/**
 * `living`: the number of the page that lives. Each page runs inside `pages.run(<its number>)`,
 * and its timers and promises keep that number, so a call of the engine tells which page made it.
 * `cacheWrite`: what becomes of a cache write of the living page.
 */
const { pages, world } = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks')
  return { pages: new AsyncLocalStorage<number>(), world: { living: 0, cacheWrite: 'lands' as CacheWrite } }
})
const alive = (): boolean => pages.getStore() === world.living
const never = <T>(): Promise<T> => new Promise<T>(() => {})

/** A symbol on the map, as the app stores it. The value under test is its label. */
const symbol = (label: string) => ({ id: 's1', entity: { id: 's1', kind: 'symbol', layer: 'lage', coord: [7.5, 47.5], symbol: 'TLF', label } })
const labelOf = (ws: Ws): string | undefined => ((ws.objects ?? []) as { entity: { label: string } }[])[0]?.entity.label

async function save(ws: Ws, baseRev: number): Promise<{ workspace: null; workspace_rev: number }> {
  const { ApiError } = await import('../../src/lib/api')
  if (baseRev !== server.rev) throw new ApiError(409, 'Workspace wurde zwischenzeitlich geändert')
  server.ws = structuredClone(ws)
  server.rev++
  server.saves.push(String(labelOf(ws)))
  const answer = { workspace: null, workspace_rev: server.rev }
  if (server.mute) return never()
  if (server.hold) await new Promise<void>((resolve) => server.held.push(resolve))
  return answer
}

vi.mock('../../src/lib/api/workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/api/workspace')>()),
  getWorkspace: async () => (alive() ? { workspace: structuredClone(server.ws), workspace_rev: server.rev } : never()),
  putWorkspace: async (_id: string, ws: Ws, baseRev: number) => (alive() ? save(ws, baseRev) : never()),
  putWorkspaceTrupps: async (_id: string, trupps: unknown[], baseRev: number) => (alive() ? save({ ...server.ws, trupps }, baseRev) : never()),
}))
// the real IndexedDB layer; only «this write was handed over and did not commit» is added
vi.mock('../../src/lib/idb', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/idb')>()
  const idbSet = (key: string, value: unknown): Promise<boolean> => {
    if (!alive() || world.cacheWrite === 'does not end') return never()
    return world.cacheWrite === 'fails' ? Promise.resolve(false) : real.idbSet(key, value)
  }
  return { ...real, idbSet }
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** wait until the server accepted `n` saves, two seconds at most */
async function accepted(n: number): Promise<void> {
  for (let i = 0; i < 2000 && server.saves.length < n; i++) await sleep(1)
}
/** v10 < v11 < v12: the newest value of the user that the server accepted */
const newestAccepted = (): string | undefined => [...server.saves].sort().at(-1)
let incident = 0

/** A new page with the Einsatz open; the page before it is dead. `edit` is one change of the user. */
function page(id: string, cacheWaitMs?: number) {
  const me = ++world.living
  world.cacheWrite = 'lands'
  server.mute = false
  vi.resetModules()
  return pages.run(me, async () => {
    const { WorkspaceSync } = await import('../../src/lib/api/workspaceSync')
    const sync = new WorkspaceSync(id, { debounceMs: 3000, cacheWaitMs })
    let view: Ws = (await sync.init()).workspace ?? {}
    sync.onApplyMerged = (ws) => { view = ws }
    return {
      view: () => view,
      edit: (label: string) => pages.run(me, () => {
        view = { ...view, objects: [symbol(label)] }
        sync.save(view)
      }),
      flush: () => pages.run(me, () => sync.flush()),
      close: () => pages.run(me, () => sync.dispose()),
    }
  })
}

/**
 * The common start. The user writes v11; its cache write lands; its save is on its way. The user
 * writes v12 while that save is in flight. Then the answer to v11 arrives, and the engine goes on
 * to v12 at once: it starts the cache write of v12, and the save of v12 leaves when that write is
 * done (workspaceSync · cacheLanded). `cacheWrite` says what becomes of that write. The save of
 * v12 gets no answer.
 */
async function untilTheAnswerToV11(cacheWrite: CacheWrite, cacheWaitMs?: number) {
  const id = `stale-cache-${++incident}`
  const first = await page(id, cacheWaitMs)
  first.edit('v11')
  await sleep(400) // the cache debounce (300 ms): «v11, not sent» lands
  server.hold = true
  void first.flush()
  await accepted(1) // the save of v11 is with the server; its answer is held
  first.edit('v12')
  await sleep(50) // less than the cache debounce: no cache write of v12 yet
  server.hold = false
  server.mute = true
  world.cacheWrite = cacheWrite
  server.held.shift()?.()
  return { id, first }
}

beforeEach(() => {
  Object.assign(server, { ws: { objects: [symbol('v10')] }, rev: 1, saves: [], held: [], hold: false, mute: false })
  world.cacheWrite = 'lands'
})

describe('a page that is killed between its cache write and its save', () => {
  it('control: the cache write landed and the save left – the reopened page keeps v12', async () => {
    const { id } = await untilTheAnswerToV11('lands')
    await accepted(2)
    await sleep(50)
    expect(server.saves).toEqual(['v11', 'v12'])
    const reopened = await page(id)
    await reopened.flush()
    expect({ server: labelOf(server.ws), device: labelOf(reopened.view()) }).toEqual({ server: 'v12', device: 'v12' })
    reopened.close()
  })

  it('the cache write did not land – no save of v12 left the page, and the reopened page agrees with the server', async () => {
    const { id } = await untilTheAnswerToV11('does not end')
    await sleep(100) // far more than a save needs to leave, far less than the limit of the wait
    const leftThePage = [...server.saves]
    const reopened = await page(id)
    await reopened.flush()
    expect({ leftThePage, server: labelOf(server.ws), device: labelOf(reopened.view()) })
      .toEqual({ leftThePage: ['v11'], server: newestAccepted(), device: newestAccepted() })
    reopened.close()
  })

  it('for comparison: a page that is killed before anything of v12 left it ends at v11 too', async () => {
    const id = `stale-cache-${++incident}`
    const first = await page(id)
    first.edit('v11')
    await sleep(400)
    await first.flush()
    await sleep(400) // the clean cache entry lands
    first.edit('v12') // the page is killed inside the cache debounce: v12 is nowhere
    const reopened = await page(id)
    await sleep(400) // the debounce of the dead page fires and writes nothing
    await reopened.flush()
    expect({ server: labelOf(server.ws), device: labelOf(reopened.view()) }).toEqual({ server: 'v11', device: 'v11' })
    reopened.close()
  })
})

describe('a cache write that is not done does not hold a save back for ever', () => {
  it('a write that does not end: the save leaves after the limit of the wait', async () => {
    const limit = 200
    const { first } = await untilTheAnswerToV11('does not end', limit)
    const start = performance.now()
    await accepted(2)
    expect(server.saves).toEqual(['v11', 'v12'])
    expect(performance.now() - start).toBeGreaterThan(limit - 20)
    first.close()
  })

  it('a write that fails: the save leaves at once', async () => {
    const { first } = await untilTheAnswerToV11('fails', 60_000) // a minute: the save does not wait for it
    await accepted(2)
    expect(server.saves).toEqual(['v11', 'v12'])
    first.close()
  })
})
