// @vitest-environment jsdom
// A cache that is older than the save, as a plain test: no generator, no simulator world. One
// real WorkspaceSync engine per page, the app's real IndexedDB layer on fake-indexeddb, a server
// of 20 lines.
//
//   pnpm exec vitest run sim/repro/stale-cache.test.ts
//
// A page that dies: `page()` starts a new module graph (`vi.resetModules()`), and from then on
// the old page's storage writes and requests go nowhere. IndexedDB stays.
//
// The one fault that is put in: a cache write that the engine handed to IndexedDB does not
// commit, because the page's process is killed first. fake-indexeddb cannot kill a page, so the
// test double of `idbSet` holds that write back. A browser does lose such a write while a
// request of the same moment reaches the server; the window is the commit time of the write, a
// few milliseconds. A tab that is closed in the normal way loses nothing.
//
// It needs three things at once: the second edit while the save of the first is in flight, the
// answer to that save less than 300 ms after the edit (the cache debounce), and the kill.
//
// The docs do not decide this case (sim/MODEL.md, D12).
//
// `it.fails`: a case that a known defect still fails. The fix of the defect removes the mark.
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Ws = Record<string, unknown>

const server = vi.hoisted(() => ({
  ws: {} as Record<string, unknown>,
  rev: 1,
  saves: [] as string[],
  /** answers that wait for `held.shift()()` while `hold` is set */
  held: [] as (() => void)[],
  hold: false,
  /** the save is stored, the answer never comes: the page that asked is gone */
  mute: false,
}))
/**
 * `living`: the number of the page that lives. Each page runs inside `pages.run(<its number>)`,
 * and its timers and promises keep that number, so a call of the engine tells which page made it.
 */
const { pages, world } = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks')
  return { pages: new AsyncLocalStorage<number>(), world: { living: 0, loseWrites: false } }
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
  server.saves.push(`rev ${server.rev} ← ${labelOf(ws)}`)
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
// the real IndexedDB layer; only «this write was handed over and never committed» is added
vi.mock('../../src/lib/idb', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/idb')>()
  return { ...real, idbSet: (key: string, value: unknown) => (world.loseWrites || !alive() ? never<boolean>() : real.idbSet(key, value)) }
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let incident = 0

/** A new page with the Einsatz open; the page before it is dead. `edit` is one change of the user. */
function page(id: string) {
  const me = ++world.living
  world.loseWrites = false
  server.mute = false
  vi.resetModules()
  return pages.run(me, async () => {
    const { WorkspaceSync } = await import('../../src/lib/api/workspaceSync')
    const sync = new WorkspaceSync(id, { debounceMs: 3000 })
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
 * writes v12 while that save is in flight. The answer to v11 arrives: the engine starts the cache
 * write of v12 and sends the save of v12 in the same moment (workspaceSync · drain). The save
 * reaches the server. Then the page is killed (the next `page()`).
 */
async function untilThePageIsKilled(cacheWriteLands: boolean): Promise<string> {
  const id = `stale-cache-${++incident}`
  const first = await page(id)
  first.edit('v11')
  await sleep(400) // the cache debounce (300 ms): «v11, not sent» lands
  server.hold = true
  void first.flush() // the save of v11 leaves
  await sleep(20)
  first.edit('v12')
  await sleep(50) // less than the cache debounce: no cache write of v12 yet
  server.hold = false
  server.mute = true
  world.loseWrites = !cacheWriteLands
  server.held.shift()?.() // the answer to v11: the engine sends v12 at once
  for (let i = 0; i < 2000 && server.saves.length < 2; i++) await sleep(1)
  if (cacheWriteLands) await sleep(50)
  expect(server.saves).toEqual(['rev 2 ← v11', 'rev 3 ← v12'])
  return id
}

beforeEach(() => {
  Object.assign(server, { ws: { objects: [symbol('v10')] }, rev: 1, saves: [], held: [], hold: false, mute: false })
  world.loseWrites = false
})

describe('a page that is killed after its save left and before its cache write landed', () => {
  it('control: the cache write landed before the page was killed – the reopened page keeps v12', async () => {
    const reopened = await page(await untilThePageIsKilled(true))
    await reopened.flush()
    expect({ server: labelOf(server.ws), device: labelOf(reopened.view()) }).toEqual({ server: 'v12', device: 'v12' })
    reopened.close()
  })

  it.fails('the cache write did not land – the reopened page keeps v12, the value the server accepted from this device', async () => {
    const reopened = await page(await untilThePageIsKilled(false))
    await reopened.flush()
    expect({ server: labelOf(server.ws), device: labelOf(reopened.view()), saves: server.saves })
      .toEqual({ server: 'v12', device: 'v12', saves: ['rev 2 ← v11', 'rev 3 ← v12'] })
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
