import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { idbGet, idbRead, idbKeys, idbSet, idbDel, idbUpdate, readThrough, __resetIdbForTests } from './idb'
import { ApiError } from './api'

beforeEach(() => {
  // Fresh in-memory IndexedDB per test; reset the module's cached open promise to match.
  globalThis.indexedDB = new IDBFactory()
  __resetIdbForTests()
})

describe('idb key-value store (IndexedDB backend)', () => {
  it('round-trips a structured-clone value (no JSON serialization)', async () => {
    const value = { a: 1, nested: { list: [1, 2, 3] }, flag: true }
    await idbSet('k1', value)
    expect(await idbGet('k1')).toEqual(value)
  })

  it('returns null for a missing key (cache miss)', async () => {
    expect(await idbGet('nope')).toBeNull()
  })

  it('overwrites on a repeated set', async () => {
    await idbSet('k', 1)
    await idbSet('k', 2)
    expect(await idbGet('k')).toBe(2)
  })

  it('keeps the latest offline entry when the page leaves before the put callback', async () => {
    await idbSet('journal', ['first'])
    const put = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key)
      // Model teardown after this task. Only a transaction already committing survives the abort.
      queueMicrotask(() => {
        try { this.transaction.abort() } catch (error) {
          if (!(error instanceof DOMException && error.name === 'InvalidStateError')) throw error
        }
      })
      return request
    })
    try {
      await idbSet('journal', ['first', 'last'])
      expect(await idbGet('journal')).toEqual(['first', 'last'])
    } finally { spy.mockRestore() }
  })

  it('serializes concurrent recovery updates and only removes the acknowledged value', async () => {
    const add = (id: string) => idbUpdate<string[]>('rescued', (rows) => [...(rows ?? []), id])
    expect(await Promise.all([add('one'), add('two')])).toEqual([true, true])
    await idbUpdate<string[]>('rescued', (rows) => rows?.length === 1 ? null : undefined)
    expect(await idbGet('rescued')).toEqual(['one', 'two'])
    await idbUpdate<string[]>('rescued', (rows) => rows?.length === 2 ? null : undefined)
    expect(await idbGet('rescued')).toBeNull()
  })

  it('deletes a key', async () => {
    await idbSet('k', { x: 1 })
    await idbDel('k')
    expect(await idbGet('k')).toBeNull()
  })
})

// ⚠️ A failed read and a miss used to be the same `null`, so a hydrate that then wrote back
// replaced whatever the store could not deliver (23.09.2026). And a connection the browser
// closed stayed cached for the rest of the session.
describe('idbRead · a miss is not a failure', () => {
  /** Capture every connection this module opens. */
  function trackOpens() {
    const conns: IDBDatabase[] = []
    const factory = globalThis.indexedDB
    const open = factory.open.bind(factory)
    vi.spyOn(factory, 'open').mockImplementation((...args: Parameters<IDBFactory['open']>) => {
      const req = open(...args)
      req.addEventListener('success', () => conns.push(req.result))
      return req
    })
    return conns
  }

  it('answers ok with null for a missing key, and ok with the value for a stored one', async () => {
    expect(await idbRead('nope')).toEqual({ ok: true, value: null })
    await idbSet('k', { x: 1 })
    expect(await idbRead('k')).toEqual({ ok: true, value: { x: 1 } })
  })

  it('answers ok: false when the transaction fails, where idbGet still says null', async () => {
    await idbSet('k', { x: 1 })
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
      throw new DOMException('disk I/O', 'UnknownError')
    })
    try {
      expect(await idbRead('k')).toMatchObject({ ok: false })
      expect(await idbGet('k')).toBeNull()
      const transform = vi.fn(() => 'replacement')
      expect(await idbUpdate('k', transform)).toBe(false)
      expect(transform).not.toHaveBeenCalled()
    } finally { spy.mockRestore() }
    expect(await idbRead('k')).toEqual({ ok: true, value: { x: 1 } })
  })

  it('reopens once when the cached connection was closed under it', async () => {
    const conns = trackOpens()
    await idbSet('k', 1)
    conns[0].close() // every later transaction on it throws InvalidStateError
    expect(await idbRead('k')).toEqual({ ok: true, value: 1 })
    expect(await idbSet('k', 2)).toBe(true)
    expect(conns).toHaveLength(2)
  })

  it('forgets a connection the browser reports closed, and one another tab asks to give up', async () => {
    const conns = trackOpens()
    await idbSet('k', 1)
    conns[0].onclose?.call(conns[0], new Event('close'))
    expect(await idbGet('k')).toBe(1)
    expect(conns).toHaveLength(2)
    const close = vi.spyOn(conns[1], 'close')
    conns[1].onversionchange?.call(conns[1], new Event('versionchange') as IDBVersionChangeEvent)
    expect(close).toHaveBeenCalled()
    expect(await idbGet('k')).toBe(1)
    expect(conns).toHaveLength(3)
  })
})

// ⚠️ A REOPEN that fails is not a database that cannot be opened (24.09.2026). Once this session
// has had a connection its data is in IndexedDB; latching the localStorage fallback there made
// `idbRead` answer «ok, nothing» for a key that holds a predecessor's undelivered rows, and the
// audit/journal re-read or a promotion then hydrated that and wrote its snapshot to the fallback
// namespace — which outranks IndexedDB on the next load.
describe('idb · a failed reopen mid-session', () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
    })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('a reopen that times out reports a failed read, latches nothing, and the next call opens again', async () => {
    const real = globalThis.indexedDB
    const conns: IDBDatabase[] = []
    const realOpen = real.open.bind(real)
    let silent = false
    vi.spyOn(real, 'open').mockImplementation((...args: Parameters<IDBFactory['open']>) => {
      if (silent) return {} as IDBOpenDBRequest // an open that never answers
      const req = realOpen(...args)
      req.addEventListener('success', () => conns.push(req.result))
      return req
    })
    const rows = { pending: [{ client_id: 'predecessor' }], rejected: [] }
    expect(await idbSet('kp-audit-i:u', rows)).toBe(true)

    // the browser drops the connection; the reopen then hangs past the bound
    conns[0].onclose?.call(conns[0], new Event('close'))
    silent = true
    vi.useFakeTimers()
    const read = idbRead('kp-audit-i:u')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await read).toMatchObject({ ok: false })
    vi.useRealTimers()

    // no fallback namespace was chosen: the key is not «empty» there, and nothing was written
    expect(localStorage.getItem('kp-idb-fb:kp-audit-i:u')).toBeNull()

    // a later call retries the open and reads the rows that were there all along
    silent = false
    expect(await idbRead('kp-audit-i:u')).toEqual({ ok: true, value: rows })
    expect(conns).toHaveLength(2)
  })

  it('a reopen the browser refuses also reports a failed read, not an empty one', async () => {
    const real = globalThis.indexedDB
    const conns: IDBDatabase[] = []
    const realOpen = real.open.bind(real)
    let refuse = false
    vi.spyOn(real, 'open').mockImplementation((...args: Parameters<IDBFactory['open']>) => {
      if (refuse) throw new DOMException('quota', 'UnknownError')
      const req = realOpen(...args)
      req.addEventListener('success', () => conns.push(req.result))
      return req
    })
    await idbSet('k', { x: 1 })
    conns[0].onclose?.call(conns[0], new Event('close'))
    refuse = true
    expect(await idbRead('k')).toMatchObject({ ok: false })
    expect(await idbRead('k')).toMatchObject({ ok: false })
    refuse = false
    expect(await idbRead('k')).toEqual({ ok: true, value: { x: 1 } })
  })
})

// State audit 22.12.2026, S4: the same loss through the FIRST open of a page load. The 5 s bound
// latched the fallback for the whole page life, although the last visit left unsent work in
// IndexedDB: read as «nothing stored», and what was written instead outranked it on the next load.
describe('idb · the first open of a later page load stays silent', () => {
  let opens = 0
  let mode: 'ok' | 'silent' = 'ok'
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() { return store.size },
    })
    opens = 0; mode = 'ok'
    const real = globalThis.indexedDB
    const realOpen = real.open.bind(real)
    vi.spyOn(real, 'open').mockImplementation((...args: Parameters<IDBFactory['open']>) => {
      opens++
      if (mode === 'ok') return realOpen(...args)
      return {} as IDBOpenDBRequest // never answers
    })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  /** leave unsent work behind, then load the page again with a silent database */
  const reloaded = async () => {
    expect(await idbSet('ws', { dirty: true })).toBe(true)
    __resetIdbForTests()
    mode = 'silent'
    opens = 0
    vi.useFakeTimers()
    const read = idbRead('ws')
    await vi.advanceTimersByTimeAsync(5_000)
    return read
  }

  it('reports a failed read, never «nothing stored», and leaves the stored work alone', async () => {
    expect(await reloaded()).toMatchObject({ ok: false })
    expect(await idbKeys('ws')).toMatchObject({ ok: false })
    const change = vi.fn(() => ({ dirty: false }))
    expect(await idbUpdate('ws', change)).toBe(false)
    expect(change).not.toHaveBeenCalled()
    expect(localStorage.getItem('kp-idb-fb:ws')).toBeNull()

    // the next page load finds the database well, and the work in it
    vi.useRealTimers()
    __resetIdbForTests()
    mode = 'ok'
    expect(await idbRead('ws')).toEqual({ ok: true, value: { dirty: true } })
  })

  it('…also on a device last used with a build that did not note that it opened', async () => {
    expect(await idbSet('ws', { dirty: true })).toBe(true)
    localStorage.removeItem('kp-idb-opened')
    __resetIdbForTests()
    mode = 'silent'
    vi.useFakeTimers()
    const read = idbRead('ws')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await read).toMatchObject({ ok: false })
  })

  it('fails the next calls at once, then opens again after the pause', async () => {
    await reloaded()
    expect(await idbRead('ws')).toMatchObject({ ok: false }) // no second 5 s behind the splash
    expect(opens).toBe(1)
    mode = 'ok'
    await vi.advanceTimersByTimeAsync(10_000)
    vi.useRealTimers()
    expect(await idbRead('ws')).toEqual({ ok: true, value: { dirty: true } })
    expect(opens).toBe(2)
  })

  it('keeps what is written meanwhile, and it is the newest copy on the next page load', async () => {
    await reloaded()
    expect(await idbSet('ws', { dirty: true, edit: 2 })).toBe(true)
    vi.useRealTimers()
    __resetIdbForTests()
    mode = 'ok'
    expect(await idbRead('ws')).toEqual({ ok: true, value: { dirty: true, edit: 2 } })
  })
})

describe('idb localStorage fallback when IndexedDB is unavailable', () => {
  beforeEach(() => {
    // Shim localStorage for the node env, then make indexedDB.open throw so every call has to
    // fall back — the Safari-private-mode / locked-down-WebView path.
    const store = new Map<string, string>()
    ;(globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() { return store.size },
    } as Storage
    ;(globalThis as { indexedDB?: unknown }).indexedDB = { open() { throw new Error('no idb') } }
    __resetIdbForTests()
  })

  it('reads and writes through localStorage (JSON) instead', async () => {
    await idbSet('k', { x: 1 })
    expect(await idbGet('k')).toEqual({ x: 1 })
    // All new fallbacks use one namespace, independently of why IDB failed. The plain key is
    // retained only as a read path for data written by older app versions.
    expect(localStorage.getItem('kp-idb-fb:k')).toBe(JSON.stringify({ x: 1 }))
    expect(localStorage.getItem('k')).toBeNull()

    // If IndexedDB is available on the next launch, the namespaced fallback remains canonical;
    // changing browser modes must not strand the value written during the failed launch.
    globalThis.indexedDB = new IDBFactory()
    __resetIdbForTests()
    expect(await idbGet('k')).toEqual({ x: 1 })
  })

  // The first write and the first read of a session can start in one task, before either has
  // seen the open fail. The write then counted its transaction with `.finally()` and reached the
  // fallback after the read had looked there (lib/tafelPages lost its page across a reload).
  it('a read started beside the first write finds that write', async () => {
    const written = idbSet('k', 'fm-ef')
    const read = idbGet('k')
    expect(await read).toBe('fm-ef')
    expect(await written).toBe(true)
  })

  it('hides an acknowledged fallback deletion even while its old native key still exists', async () => {
    globalThis.indexedDB = new IDBFactory()
    __resetIdbForTests()
    await idbSet('recovery', ['old draft'])
    const blocked = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(() => {
      throw new DOMException('native delete unavailable', 'AbortError')
    })
    try {
      expect(await idbUpdate<string[]>('recovery', () => null)).toBe(true)
    } finally { blocked.mockRestore() }
    expect(await idbGet('recovery')).toBeNull()
    expect(await idbKeys('recovery')).toEqual({ ok: true, value: [] })
    await idbSet('recovery', ['new draft'])
    expect(await idbKeys('recovery')).toEqual({ ok: true, value: ['recovery'] })
  })

  it('updates the canonical JSON fallback and keeps its deletion on a later native open', async () => {
    await idbSet('recovery', ['one'])
    expect(await idbUpdate<string[]>('recovery', (rows) => [...(rows ?? []), 'two'])).toBe(true)
    expect(await idbGet('recovery')).toEqual(['one', 'two'])
    expect(await idbUpdate<string[]>('recovery', () => null)).toBe(true)
    // The foreign-work banner only enumerates keys. A fallback deletion must disappear there too.
    expect(await idbKeys('recovery')).toEqual({ ok: true, value: [] })
    globalThis.indexedDB = new IDBFactory()
    __resetIdbForTests()
    expect(await idbGet('recovery')).toBeNull()
    expect(await idbKeys('recovery')).toEqual({ ok: true, value: [] })
    await idbSet('recovery', ['new edit'])
    expect(await idbKeys('recovery')).toEqual({ ok: true, value: ['recovery'] })
  })

  it('round-trips delete via the fallback', async () => {
    await idbSet('kp-front-ws-a', 1)
    await idbDel('kp-front-ws-a')
    expect(await idbGet('kp-front-ws-a')).toBeNull()
  })
})

// WebKit can leave a transaction accepted and then silent – no complete, no error, no abort. The
// outline picker awaited such a read before it ever asked the server, so «Gebäudeumrisse werden
// geladen …» stayed up for good and «Erneut versuchen» ran into the same wedge (sweep 30.10.2026, #11).
describe('idb · a read that never settles', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('reports a failed read after the bound, and the next call opens a fresh connection', async () => {
    const real = globalThis.indexedDB
    const conns: IDBDatabase[] = []
    const realOpen = real.open.bind(real)
    vi.spyOn(real, 'open').mockImplementation((...args: Parameters<IDBFactory['open']>) => {
      const req = realOpen(...args)
      req.addEventListener('success', () => conns.push(req.result))
      return req
    })
    await idbSet('k', { x: 1 })
    // the wedge: a transaction object whose events never fire
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => (
      { objectStore: () => ({ get: () => ({}) }) } as unknown as IDBTransaction
    ))
    vi.useFakeTimers()
    const read = idbRead('k')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await read).toMatchObject({ ok: false })
    vi.useRealTimers()
    spy.mockRestore()
    expect(await idbRead('k')).toEqual({ ok: true, value: { x: 1 } })
    expect(conns).toHaveLength(2)
  })
})

describe('idb open that never answers', () => {
  // WebKit after a page restore, Chromium on a corrupt LevelDB: `indexedDB.open()` fires
  // neither onsuccess nor onerror. Every caller awaits the same cached open, so this used to
  // hold the whole boot path behind the static splash — kill and relaunch repeated it.
  beforeEach(() => {
    const store = new Map<string, string>()
    ;(globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() { return store.size },
    } as Storage
    // a request object that never fires anything
    ;(globalThis as { indexedDB?: unknown }).indexedDB = { open: () => ({}) }
    __resetIdbForTests()
    vi.useFakeTimers()
  })
  afterEach(() => { vi.useRealTimers() })

  it('gives up after the bound and falls back to localStorage', async () => {
    const pending = idbSet('k', { x: 1 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await pending).toBe(true)
    expect(localStorage.getItem('kp-idb-fb:k')).toBe(JSON.stringify({ x: 1 }))
    // and the decision sticks: the next call does not wait another five seconds
    const read = idbGet('k')
    await vi.advanceTimersByTimeAsync(0)
    expect(await read).toEqual({ x: 1 })
  })
})

// The read-through cache: one implementation of «fetch → vet → cache → on failure serve the
// last copy», so the offline predicate cannot drift between call sites again.
describe('readThrough', () => {
  const KEY = 'rt'

  /** Wait for the fire-and-forget cache write. `readThrough` deliberately does not await it
   *  (a wedged IDB open must not delay the value), so the test does. */
  const settled = async <T>(read: () => Promise<T | null>): Promise<T | null> => {
    for (let i = 0; i < 50; i++) {
      const v = await read()
      if (v != null) return v
      await new Promise((r) => setTimeout(r, 0))
    }
    return null
  }

  it('serves a fresh fetch and caches it', async () => {
    const res = await readThrough(KEY, async () => ({ n: 1 }))
    expect(res).toEqual({ value: { n: 1 }, source: 'network' })
    expect(await settled(() => idbGet(KEY))).toEqual({ n: 1 })
  })

  it('falls back to the cache when the server could not be asked', async () => {
    await idbSet(KEY, { n: 7 })
    const res = await readThrough(KEY, () => Promise.reject(new ApiError(503, 'restarting')))
    expect(res).toEqual({ value: { n: 7 }, source: 'cache', error: expect.any(ApiError) })
  })

  it('rethrows a refusal — that is an answer, not silence', async () => {
    await idbSet(KEY, { n: 7 })
    await expect(readThrough(KEY, () => Promise.reject(new ApiError(403, 'nope')))).rejects.toThrow(ApiError)
  })

  it('uses the fallback when neither network nor cache has an answer', async () => {
    const res = await readThrough(KEY, () => Promise.reject(new ApiError(0, 'offline')), { fallback: () => ({ n: 0 }) })
    expect(res).toEqual({ value: { n: 0 }, source: 'fallback', error: expect.any(ApiError) })
  })

  it('treats a fetched value that fails validation as a miss, and never caches it', async () => {
    const res = await readThrough<number[]>(KEY, async () => [], {
      validate: (v): v is number[] => Array.isArray(v) && v.length > 0,
      fallback: () => [-1],
    })
    expect(res).toEqual({ value: [-1], source: 'fallback', error: expect.any(Error) })
    await new Promise((r) => setTimeout(r, 0))
    expect(await idbGet(KEY)).toBeNull()
  })
})
