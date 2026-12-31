import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearTiles, hasTile, readTile, tileTransaction, tileUrls } from './tileStore'
import { predownloadArea } from './offlineTiles'
import { pruneStationTiles, storeStationTile } from './native/stationTileStore'
import { seedTiles } from './tileStore.test-utils'

// public/sw-tile-store.js run against fake-indexeddb, read back through the page's lib/tileStore –
// so the two halves are pinned to one schema.

type Handler = (event: Record<string, unknown>) => void
const source = readFileSync(new URL('../../public/sw-tile-store.js', import.meta.url), 'utf8')

const MAP = (i: number) => `https://a.basemaps.cartocdn.com/rastertiles/voyager/17/${i}/1.png`
const PLAN = 'https://kp.test/api/reference/plan:a/tiles/3/1/2/0/0'
const MANIFEST = 'https://kp.test/api/reference/plan:a/tiles?v=3'

function worker({ allowed = true, legacy = {} as Record<string, string[]>, legacyDate = new Date().toUTCString(), legacyRead = Promise.resolve() } = {}) {
  const handlers = new Map<string, Handler>()
  const caches = new Map(Object.entries(legacy).map(([name, urls]) => [name, new Map(urls.map((u) => [u, `old ${u}`]))]))
  let legacyReads = 0
  const cacheStorage = {
    has: async (name: string) => caches.has(name),
    open: async (name: string) => {
      const c = caches.get(name) ?? new Map<string, string>()
      caches.set(name, c)
      const key = (r: RequestInfo) => (typeof r === 'string' ? r : r.url)
      return {
        match: async (r: RequestInfo) => (c.has(key(r)) ? new Response(c.get(key(r)), { headers: { 'content-type': 'image/png', date: legacyDate } }) : undefined),
        keys: async () => { legacyReads++; await legacyRead; return [...c.keys()].map((u) => new Request(u)) },
        delete: async (r: RequestInfo) => c.delete(key(r)),
      }
    },
    delete: async (name: string) => caches.delete(name),
  }
  let n = 0
  let offline = false
  const fetchMock = vi.fn(async (_req: Request, _init?: RequestInit) => {
    if (offline) throw new TypeError('Load failed')
    return new Response(`net-${++n}`, { headers: { 'content-type': 'image/png' } })
  })
  const self = {
    location: { origin: 'https://kp.test' },
    addEventListener: (type: string, h: Handler) => { handlers.set(type, h) },
    kpReferenceCacheAllowed: async () => allowed,
    kpClearTiles: undefined as undefined | ((kinds: string[]) => Promise<void>),
  }
  new Function('self', 'caches', 'fetch', source)(self, cacheStorage, fetchMock)

  /** One fetch through the worker: its body, or null when the worker let it pass. */
  async function get(url: string, init?: RequestInit): Promise<string | null> {
    const { body, waits } = await ask(url, init)
    for (let i = 0; i < waits.length; i++) await waits[i]
    return body
  }
  /** …what the page sees, without waiting for the work behind the answer */
  const shown = async (url: string) => (await ask(url)).body

  async function ask(url: string, init?: RequestInit): Promise<{ body: string | null; waits: Promise<unknown>[] }> {
    let response: Promise<Response> | undefined
    const waits: Promise<unknown>[] = []
    handlers.get('fetch')!({
      request: new Request(url, init),
      clientId: 'tablet',
      stopImmediatePropagation: () => {},
      respondWith: (p: Promise<Response>) => { response = p },
      waitUntil: (p: Promise<unknown>) => { waits.push(p) },
    })
    return { body: response ? await (await response).text() : null, waits }
  }

  async function message(data: object) {
    let pending: Promise<unknown> = Promise.resolve()
    handlers.get('message')!({ data, waitUntil: (p: Promise<unknown>) => { pending = p } })
    await pending
  }

  return { get, shown, message, fetchMock, caches, self, goOffline: () => { offline = true }, legacyReads: () => legacyReads }
}

beforeEach(async () => {
  vi.stubGlobal('location', { href: 'https://kp.test/' })
  await clearTiles()
})
afterEach(() => vi.unstubAllGlobals())

describe('sw-tile-store', () => {
  it('keeps a map tile after its first fetch, and the page sees it', async () => {
    const w = worker()
    expect(await w.get(MAP(1))).toBe('net-1')
    expect(await w.get(MAP(1))).toBe('net-1')
    expect(w.fetchMock).toHaveBeenCalledOnce()
    // past the HTTP cache: a purged tile must not come back in the old look (lib/tilePurge)
    expect(w.fetchMock.mock.calls[0][1]).toEqual({ cache: 'no-cache' })
    expect(await hasTile(MAP(1))).toBe(true)
    expect(await tileUrls('map')).toEqual([MAP(1)])
  })

  it('leaves the bulk response for the native writer, then serves its exact URL offline', async () => {
    const w = worker()
    const url = MAP(1) + '?key=current'
    expect(await w.get(url, { cache: 'no-store', credentials: 'omit', redirect: 'error' })).toBe('net-1')
    expect(await tileUrls('map')).toEqual([])
    await storeStationTile(url, new Blob(['station'], { type: 'image/png' }), Date.now())
    w.goOffline()
    expect(await w.get(url)).toBe('station')
    await expect(w.get(MAP(1))).rejects.toThrow('Load failed')
  })

  it('claims a station hit for an Einsatz’s prefetch in the phone apps before station pruning', async () => {
    vi.stubGlobal('window', { Capacitor: { isNativePlatform: () => true } })
    const w = worker()
    await storeStationTile(MAP(1), new Blob(['station']), Date.now() - 20 * 24 * 3600 * 1000)
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => new Response(await w.get(url, init)))
    const bounds = { west: 7, east: 7, south: 47, north: 47 }
    expect(await predownloadArea({ templates: [MAP(1)], bounds, minZoom: 0, maxZoom: 0 })).toMatchObject({ fetched: 1 })
    await pruneStationTiles(new Set())
    expect(await tileUrls('map')).toEqual([MAP(1)])
    // the newest of its kind: a full store trims the oldest first
    const { at } = await tileTransaction<{ at: number }>('readonly', (store) => store.get(MAP(1))) ?? { at: 0 }
    expect(Date.now() - at).toBeLessThan(60_000)
    expect(w.fetchMock).not.toHaveBeenCalled()
  })

  it('lets everything else pass to Workbox', async () => {
    const w = worker()
    expect(await w.get('https://kp.test/api/reference/plan:a?v=3')).toBeNull()
    expect(await w.get('https://kp.test/assets/index.js')).toBeNull()
  })

  it('shows an expired tile at once, renews it behind, and offline still answers with it', async () => {
    await seedTiles('map', [MAP(1), MAP(2)], () => Date.now() - 31 * 24 * 3600 * 1000)
    const w = worker()
    expect(await w.get(MAP(1))).toBe('t')
    expect(await w.get(MAP(1))).toBe('net-1')
    w.goOffline()
    expect(await w.get(MAP(2))).toBe('t')
  })

  it('does not wait for a link that hangs, and asks it once', async () => {
    await seedTiles('map', [MAP(1)], () => Date.now() - 31 * 24 * 3600 * 1000)
    const w = worker()
    w.fetchMock.mockReturnValue(new Promise(() => {}))
    expect(await w.shown(MAP(1))).toBe('t')
    expect(await w.shown(MAP(1))).toBe('t')
    expect(w.fetchMock).toHaveBeenCalledOnce()
  })

  it('gives a renewal that hangs up, so a later view asks again', async () => {
    await seedTiles('map', [MAP(1)], () => Date.now() - 31 * 24 * 3600 * 1000)
    const giveUp = new AbortController()
    const limit = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(giveUp.signal)
    const w = worker()
    w.fetchMock.mockImplementationOnce((_req, init) => new Promise((_, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError')))
    }))
    expect(await w.shown(MAP(1))).toBe('t')
    giveUp.abort()
    await new Promise((r) => setTimeout(r))
    expect(await w.get(MAP(1))).toBe('t')
    expect(await w.get(MAP(1))).toBe('net-1')
    limit.mockRestore()
  })

  it('asks once also while the new tile is on its way into the store', async () => {
    await seedTiles('map', [MAP(1)], () => Date.now() - 31 * 24 * 3600 * 1000)
    const w = worker()
    let end = () => {}
    w.fetchMock.mockResolvedValue(new Response(new ReadableStream({ start: (c) => { end = () => c.close() } })))
    await w.shown(MAP(1))
    await new Promise((r) => setTimeout(r, 20)) // the headers are in, the body is not
    await w.shown(MAP(1))
    expect(w.fetchMock).toHaveBeenCalledOnce()
    end()
  })

  it('waits for the new tile when an Einsatz’s prefetch asks', async () => {
    await seedTiles('map', [MAP(1)], () => Date.now() - 31 * 24 * 3600 * 1000)
    expect(await worker().get(MAP(1), { cache: 'reload' })).toBe('net-1')
  })

  it('sends a plan tile of a client that is no account to the network, unstored', async () => {
    const w = worker({ allowed: false })
    expect(await w.get(PLAN)).toBe('net-1')
    expect((w.fetchMock.mock.calls[0][0]).cache).toBe('no-store')
    expect(await tileUrls('plan')).toEqual([])
  })

  it('asks the network first for a manifest and answers from the copy offline', async () => {
    const w = worker()
    expect(await w.get(MANIFEST)).toBe('net-1')
    expect(await w.get(MANIFEST)).toBe('net-2')
    w.goOffline()
    expect(await w.get(MANIFEST)).toBe('net-2')
    expect(await (await readTile(MANIFEST))?.text()).toBe('net-2')
  })

  it('keeps a kind to its maximum, oldest first', async () => {
    await seedTiles('map', Array.from({ length: 4000 }, (_, i) => MAP(i)))
    const w = worker()
    await w.get(MAP(9999))
    const held = await tileUrls('map')
    expect(held).toHaveLength(4000)
    expect(held).not.toContain(MAP(0))
    expect(held).toContain(MAP(9999))
  })

  it('answers from the old Cache Storage copy and moves it all over', async () => {
    const other = 'https://kp.test/api/reference/plan:a/tiles/3/1/2/0/1'
    const w = worker({ legacy: { 'plan-tiles': [PLAN, other] } })
    expect(await w.get(PLAN)).toBe(`old ${PLAN}`)
    expect(w.fetchMock).not.toHaveBeenCalled()
    await w.message({ type: 'kp-tile-migrate' })
    expect(w.caches.has('plan-tiles')).toBe(false)
    expect((await tileUrls('plan'))?.sort()).toEqual([PLAN, other].sort())
    expect(await w.get(other)).toBe(`old ${other}`)
  })

  it('keeps a moved tile as old as it was: online it is renewed', async () => {
    const w = worker({ legacy: { 'map-tiles': [MAP(1)] }, legacyDate: new Date(Date.now() - 31 * 24 * 3600 * 1000).toUTCString() })
    await w.message({ type: 'kp-tile-migrate' })
    await w.get(MAP(1))
    expect(await w.get(MAP(1))).toBe('net-1')
  })

  it('a legacy copy past its age, or of unknown age, is renewed online and answers offline', async () => {
    const old = new Date(Date.now() - 31 * 24 * 3600 * 1000).toUTCString()
    for (const legacyDate of [old, '']) {
      await clearTiles()
      const w = worker({ legacy: { 'map-tiles': [MAP(1)] }, legacyDate })
      expect(await w.get(MAP(1))).toBe(`old ${MAP(1)}`)
      expect(await w.get(MAP(1))).toBe('net-1')
      const offline = worker({ legacy: { 'map-tiles': [MAP(2)] }, legacyDate })
      offline.goOffline()
      expect(await offline.get(MAP(2))).toBe(`old ${MAP(2)}`)
    }
  })

  it('a plan read before a denial is not stored after it', async () => {
    let release!: () => void
    const w = worker()
    w.fetchMock.mockImplementationOnce(async () => {
      await new Promise<void>((r) => { release = r })
      return new Response('plan bytes', { headers: { 'content-type': 'image/png' } })
    })
    const pending = w.get(PLAN)
    await vi.waitFor(() => expect(release).toBeDefined()) // the plan's fetch is under way
    await w.self.kpClearTiles!(['plan', 'manifest'])
    release()
    expect(await pending).toBe('plan bytes')
    expect(await tileUrls('plan')).toEqual([])
  })

  it('a move-over under way when a denial comes stores none of the plans it read', async () => {
    let release!: () => void
    const w = worker({ legacy: { 'plan-tiles': [PLAN] }, legacyRead: new Promise<void>((r) => { release = r }) })
    const moving = w.message({ type: 'kp-tile-migrate' })
    await vi.waitFor(() => expect(w.legacyReads()).toBeGreaterThan(0)) // the move-over is reading the old cache
    await w.self.kpClearTiles!(['plan', 'manifest'])
    release()
    await moving
    expect(await tileUrls('plan')).toEqual([])
  })

  it('a move-over asked for during a denial purge moves none of the plans', async () => {
    const w = worker({ legacy: { 'plan-tiles': [PLAN] } })
    const clearing = w.self.kpClearTiles!(['plan', 'manifest'])
    await w.message({ type: 'kp-tile-migrate' })
    await clearing
    expect(await tileUrls('plan')).toEqual([])
    expect(w.caches.has('plan-tiles')).toBe(false)
  })

  it('drops only the station plans on a denial (sw-media-cache · kpClearOnDenial)', async () => {
    await seedTiles('map', [MAP(1)])
    await seedTiles('plan', [PLAN])
    await seedTiles('manifest', [MANIFEST])
    const w = worker()
    await w.self.kpClearTiles!(['plan', 'manifest'])
    expect(await tileUrls('map')).toEqual([MAP(1)])
    expect(await tileUrls('plan')).toEqual([])
    expect(await tileUrls('manifest')).toEqual([])
  })
})
