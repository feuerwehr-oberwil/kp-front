// Operational browser storage. Per the architecture decision: incident workspaces, the
// cached incident list, pending sync
// state, roster/config/identity caches, and map/outline caches live in IndexedDB — NOT
// localStorage, whose ~5 MB string-only budget is too small for a full offline incident
// workspace. localStorage stays only for tiny device prefs (the prefs cookie) and one-time
// migration flags.
//
// This is a deliberately tiny promise-wrapped key-value store over a single object store —
// no external dependency (the project keeps deps lean) and no schema/versioning ceremony,
// because callers already treat their values as opaque blobs keyed by string (mirroring the
// localStorage keys they replace). Values are stored by structured clone (native objects),
// so a large workspace isn't paying a JSON.stringify/parse round-trip on every save.
//
// Robustness for the field: if IndexedDB can't be opened at all (Safari private mode has
// historically disabled it; locked-down WebViews; disk-full), every call transparently
// falls back to localStorage with JSON serialization, so the app degrades instead of losing
// the offline cache entirely. ONLY where the database refuses to open on a device it never opened
// on before: elsewhere the data may be in there, and an open that fails is a failed operation
// (`idbRead` → `ok: false`), tried again later – see the catch in `openDb`.
//
// The fallback degrades quietly but NOT silently: `idbSet` resolves false when a value could not
// be stored durably anywhere, and `isStorageDegraded()`/`onStorageDegraded()` expose that so the
// UI can tell the operator. Writes that hold operator work must check — see the degraded-storage
// block below for why swallowing it was the dangerous option.

import { isUnverifiable } from './api'
import { jsonEqual } from './jsonEqual'

const DB_NAME = 'kp-front'
const DB_VERSION = 1
const STORE = 'kv'

// One shared open request. null until first use; a rejected promise means "IDB unavailable,
// use the localStorage fallback" — we cache that decision so we don't re-probe on every call.
let dbPromise: Promise<IDBDatabase> | null = null
/** the connection `dbPromise` resolved to — so a close event only forgets ITS OWN promise */
let dbConn: IDBDatabase | null = null
let idbUnavailable = false
/** Whether this session ever held a connection. */
let hadConnection = false
/** …and whether this DEVICE ever did (localStorage, so an earlier page load counts). A failed open
 *  is then a failed operation, not a database that cannot be opened: see the catch in `openDb`. */
const OPENED_BEFORE = 'kp-idb-opened'
const openedBefore = (): boolean => hadConnection || lsGet<boolean>(OPENED_BEFORE) === true

/** Drop a connection the browser closed under us, so the next operation opens a fresh one.
 *  ⚠️ Without this a cached promise kept handing out a dead connection for the rest of the
 *  session: WebKit closes IndexedDB connections on its own (a page restored from the back-forward
 *  cache, «Connection to Indexed Database server lost», storage pressure), and every later
 *  `db.transaction()` then threw InvalidStateError — reads came back empty and writes fell to the
 *  localStorage fallback until the tab was reloaded (23.09.2026). */
function forgetConnection(db: IDBDatabase) {
  if (dbConn !== db) return
  dbConn = null
  dbPromise = null
}

// --- Degraded storage -----------------------------------------------------------------
// Set when a write could not be stored durably ANYWHERE (realistically: the origin's quota is
// exhausted). This used to be invisible: idbSet swallowed the failure, `idbUnavailable` was only
// set when the database failed to OPEN — never on a failed transaction — so the store kept its
// PREVIOUS value and the next read served it as if current, including a stale `dirty` flag that
// tells WorkspaceSync there is nothing unsynced to preserve. A tablet with a full disk therefore
// kept accepting edits while quietly recording none of them, which for an incident record is
// worse than a visible crash. Callers now get a boolean and the UI can say so.
let degraded = false
const degradedListeners = new Set<(d: boolean) => void>()
function setDegraded(v: boolean) {
  if (degraded === v) return
  degraded = v
  degradedListeners.forEach((l) => l(v))
}

/** True when a write has failed with nowhere durable to put it. Sticky until a write succeeds. */
export function isStorageDegraded(): boolean {
  return degraded
}

/** Subscribe to degraded-storage transitions. Returns an unsubscribe. */
export function onStorageDegraded(cb: (degraded: boolean) => void): () => void {
  degradedListeners.add(cb)
  return () => degradedListeners.delete(cb)
}

/**
 * Ask the browser to make this origin's storage PERSISTENT (exempt from eviction).
 *
 * Without this the offline cache is "best-effort": the browser may drop the whole bucket under
 * disk pressure — the same loss as a quota failure, except it arrives with no error to catch and
 * nothing to report. For a tool whose premise is an offline-capable incident record on a tablet
 * that may sit unused for months between Einsätze, that is the more likely of the two.
 *
 * Best-effort and non-blocking by contract: callers must NOT await this on the boot path.
 * Resolves false when unsupported or refused.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    const s = navigator.storage
    if (!s?.persist || !s.persisted) return false
    return (await s.persisted()) || (await s.persist())
  } catch {
    return false
  }
}

/** How long `indexedDB.open()` may stay silent. It can — WebKit after a page restore or under
 *  storage pressure, Chromium on a corrupted LevelDB — fire neither `onsuccess` nor `onerror`,
 *  and `onblocked` only fires on a version change (never: DB_VERSION is 1). Every caller awaits
 *  the same cached promise, so one wedged open used to hang the whole boot path behind the
 *  static splash. Past this bound the open counts as failed, like a refused one. */
const OPEN_TIMEOUT_MS = 5_000
/** After a failed first open of a page load, how long every call fails at once instead of waiting
 *  for an open of its own: the boot reads its caches one after the other, and each would take the
 *  whole bound above. The next call after it opens again. */
const OPEN_PAUSE_MS = 10_000

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  let gaveUp = false
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    let req: IDBOpenDBRequest
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION)
    } catch (e) {
      reject(e)
      return
    }
    const timer = setTimeout(() => {
      gaveUp = true
      reject(new Error('IndexedDB open timed out'))
    }, OPEN_TIMEOUT_MS)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    req.onsuccess = () => {
      clearTimeout(timer)
      // A connection that arrives after we gave up is closed, not adopted: a device on the
      // fallback namespace must not switch backends mid-session. Elsewhere the next call after
      // the pause opens its own.
      if (gaveUp) { req.result.close(); return }
      const db = req.result
      dbConn = db
      hadConnection = true
      lsSet(OPENED_BEFORE, true)
      db.onclose = () => forgetConnection(db)
      // another tab wants a newer schema: step aside (never block its upgrade) and reopen later
      db.onversionchange = () => { db.close(); forgetConnection(db) }
      resolve(db)
    }
    req.onerror = () => { clearTimeout(timer); reject(req.error) }
    req.onblocked = () => { clearTimeout(timer); reject(new Error('idb blocked')) }
  })
  // Set this in the promise callers await, rather than a detached catch handler. The first
  // operation that observes the failed open must choose the same fallback namespace as every
  // subsequent operation.
  const settled: Promise<IDBDatabase> = opening.catch((error) => {
    // ⚠️ Only a REFUSAL on a device that never opened the database may latch the fallback. Silence
    // says nothing about what is stored (nor does a missing OPENED_BEFORE: older builds kept none),
    // and where it opened before, the data is in IndexedDB. Such an open must not flip every read to
    // localStorage, where the key is simply absent — `idbRead` would answer «ok, nothing», an
    // audit/journal re-read or a promoted tab would hydrate that empty queue and write its
    // snapshot to the fallback namespace, which outranks IndexedDB on the next load, hiding and
    // then overwriting a predecessor's undelivered rows (24.09.2026 for a reopen mid-session;
    // 22.12.2026 for the first open of a page load, which did the same to unsent edits). The
    // operation fails instead (`idbRead` → `ok: false`), and a later call tries the open again.
    const retry = () => { if (dbPromise === settled) dbPromise = null }
    if (hadConnection) retry()
    else if (gaveUp || openedBefore()) setTimeout(retry, OPEN_PAUSE_MS)
    else idbUnavailable = true
    throw error
  })
  dbPromise = settled
  return dbPromise
}

/** How long a READ transaction may stay silent. WebKit can accept one and then fire neither
 *  `complete` nor `error` nor `abort` — a connection gone bad without its `close` event. The
 *  Gebäude picker awaited such a read before it asked the server, so «Gebäudeumrisse werden
 *  geladen …» stayed up for good (sweep 30.10.2026, #11). Past the bound the read fails (`idbRead`
 *  → `ok: false`, the path every caller already has) and the connection is forgotten, so the
 *  next operation opens a fresh one.
 *  Twice the open bound: a read waits in line behind a running write on the same store, and a
 *  fat Einsatz's workspace write on an old iPad is the slow case that must not trip it.
 *  Writes are NOT bounded: a large workspace write may be slow and still commit, and a write
 *  given up on would fall to the localStorage fallback and report degraded storage for it. */
const READ_TIMEOUT_MS = 10_000

function txOnce<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then((db) => {
    const done = new Promise<T>((resolve, reject) => {
      let t: IDBTransaction
      try {
        t = db.transaction(STORE, mode)
      } catch (e) {
        // A closed connection throws here, synchronously. Forget it before rejecting so the
        // retry in `tx` (and every later caller) opens a fresh one.
        if (isInvalidState(e)) forgetConnection(db)
        reject(e)
        return
      }
      const req = run(t.objectStore(STORE))
      let result!: T
      let requestError: DOMException | null = null

      // A request succeeding only means it was accepted by the transaction. The transaction
      // can still abort afterwards (quota, I/O failure, another request), rolling the write
      // back. Resolve only from oncomplete so `idbSet(...).then(true)` means committed.
      req.onsuccess = () => { result = req.result }
      req.onerror = () => { requestError = req.error }
      t.oncomplete = () => requestError ? reject(requestError) : resolve(result)
      t.onerror = () => reject(t.error ?? requestError ?? new Error('IndexedDB transaction failed'))
      t.onabort = () => reject(t.error ?? requestError ?? new Error('IndexedDB transaction aborted'))
    })
    if (mode !== 'readonly') return done
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        forgetConnection(db)
        reject(new Error('IndexedDB read timed out'))
      }, READ_TIMEOUT_MS)
      done.then(
        (v) => { clearTimeout(timer); resolve(v) },
        (e: unknown) => { clearTimeout(timer); reject(e) },
      )
    })
  })
}

const isInvalidState = (e: unknown) => (e as { name?: unknown } | null)?.name === 'InvalidStateError'

let activeWrites = 0

/** Includes transactions waiting for the database to open or reconnect. */
export function hasUnsettledLocalWrite(): boolean {
  return activeWrites > 0 || isStorageDegraded()
}

/** One transaction, reopening the database ONCE when the cached connection turned out to be
 *  closed (see forgetConnection). Any other failure is the caller's to handle. */
function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const write = mode === 'readwrite'
  if (write) activeWrites++
  const transaction = txOnce(mode, run).catch((e) => {
    if (!isInvalidState(e) || idbUnavailable) throw e
    return txOnce(mode, run)
  })
  if (write) {
    // Observe settlement without inserting another microtask before the fallback write.
    const settled = () => { activeWrites-- }
    void transaction.then(settled, settled)
  }
  return transaction
}

// --- localStorage fallback (JSON, since localStorage is string-only) -----------------
//
// Every new fallback write uses one namespaced key, whether IndexedDB failed to open or a
// transaction aborted. Older versions used the plain key when IDB could not open; reads retain
// that path only as a legacy last resort. Keeping new writes in one namespace avoids a first-call
// race and makes the source of truth deterministic across reloads and changing browser modes.
const FB_PREFIX = 'kp-idb-fb:'
// Key-only listings must hide a fallback deletion without opening another operator's draft.
const FB_DELETED = 'kp-idb-deleted:'

type LocalValue<T> = { found: true; value: T } | { found: false }

const lsRead = <T>(key: string): LocalValue<T> => {
  try {
    const raw = localStorage.getItem(key)
    return raw == null ? { found: false } : { found: true, value: JSON.parse(raw) as T }
  } catch {
    return { found: false }
  }
}
const lsGet = <T>(key: string): T | null => {
  const read = lsRead<T>(key)
  return read.found ? read.value : null
}
/** Returns whether the value actually landed. A workspace blob normally will NOT fit (see the
 *  header: ~5 MB is too small for one), which is precisely why the caller must know. */
const lsSet = (key: string, value: unknown): boolean => {
  try {
    const encoded = JSON.stringify(value, (_key, item: unknown) => {
      // JSON would silently replace binary captures with {}. Returning success would make
      // their owner drop the only remaining Blob; refuse the fallback and keep it in memory.
      if (typeof Blob !== 'undefined' && item instanceof Blob) throw new Error('Binary data requires IndexedDB')
      return item
    })
    if (encoded === undefined) return false
    localStorage.setItem(key, encoded)
    return true
  } catch {
    return false
  }
}
const lsDel = (key: string): boolean => {
  try {
    localStorage.removeItem(key)
    return localStorage.getItem(key) == null
  } catch {
    // If localStorage is unavailable, it cannot outrank the committed IDB value on reads either.
    return true
  }
}

function clearFallback(key: string): boolean {
  return lsDel(FB_PREFIX + key) && lsDel(FB_DELETED + key)
}

function writeFallback(key: string, value: unknown, deleted = false): boolean {
  if (deleted) return lsSet(FB_PREFIX + key, null) && lsSet(FB_DELETED + key, true)
  return lsDel(FB_DELETED + key) && lsSet(FB_PREFIX + key, value)
}

// --- Public API: async, structured-clone values, transparent fallback ----------------

/** A read that says whether it READ. `ok: false` is «the store could not answer» — NOT «there is
 *  nothing»: the value may well be sitting in IndexedDB behind a failed transaction. */
export type IdbRead<T> = { ok: true; value: T | null } | { ok: false; error: unknown }

/**
 * Read a value, telling a miss (`{ ok: true, value: null }`) from a failed read (`{ ok: false }`).
 *
 * ⚠️ Anything that HYDRATES operator work and later writes it back must use this, not `idbGet`.
 * Read as «no cache», a failed read made the workspace adopt the server copy and write it over
 * the unsynced offline edits still in the slot, and the journal/audit outboxes write their
 * snapshot over the predecessor's queue the same way (23.09.2026). A failed read must leave the
 * stored value alone and report the local copy as not durable until a later read answers.
 *
 * A database that could never be OPENED on this device is not a failed read: localStorage is then
 * the store (see the header), and its miss is a real miss.
 */
export async function idbRead<T>(key: string): Promise<IdbRead<T>> {
  // A fallback write is canonical until a later IDB transaction commits and removes it. Check
  // it first even when IDB is available: a previous attempt may have committed its request and
  // then aborted, leaving an older IDB value that must never outrank the fallback.
  const fallback = lsRead<T>(FB_PREFIX + key)
  if (fallback.found) return { ok: true, value: fallback.value }
  if (idbUnavailable) return { ok: true, value: lsGet<T>(key) } // legacy failed-open namespace
  try {
    const v = await tx<T | undefined>('readonly', (s) => s.get(key) as IDBRequest<T | undefined>)
    const concurrentFallback = lsRead<T>(FB_PREFIX + key)
    if (concurrentFallback.found) return { ok: true, value: concurrentFallback.value }
    return { ok: true, value: v === undefined ? null : v }
  } catch (error) {
    // Re-read in case a concurrent failed write installed the canonical fallback while the IDB
    // read was in flight. The plain key is consulted only after a failed database open.
    const retryFallback = lsRead<T>(FB_PREFIX + key)
    if (retryFallback.found) return { ok: true, value: retryFallback.value }
    if (idbUnavailable) return { ok: true, value: lsGet<T>(key) }
    return { ok: false, error }
  }
}

/** Every key that starts with `prefix` — IndexedDB and the localStorage fallback namespace alike.
 *  `ok: false` when IndexedDB could not answer (then the fallback keys are not the whole truth).
 *  For a store that writes a slot per item when it could not read its main one (workspaceSync ·
 *  the refused slots), so a later read finds every one of them. */
export async function idbKeys(prefix: string): Promise<IdbRead<string[]>> {
  const found = new Set<string>()
  const deleted = new Set<string>()
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith(FB_PREFIX + prefix)) found.add(k.slice(FB_PREFIX.length))
      else if (k?.startsWith(FB_DELETED + prefix)) deleted.add(k.slice(FB_DELETED.length))
      else if (idbUnavailable && k?.startsWith(prefix)) found.add(k)
    }
  } catch { /* no localStorage — nothing can be in its namespace either */ }
  const visible = () => [...found].filter((key) => !deleted.has(key))
  if (idbUnavailable) return { ok: true, value: visible() }
  try {
    const keys = await tx<IDBValidKey[]>('readonly', (s) => s.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`)))
    for (const k of keys) found.add(String(k))
    return { ok: true, value: visible() }
  } catch (error) {
    return { ok: false, error }
  }
}

/** Read a value (structured-clone object), or null if absent. Never rejects — a storage
 *  failure resolves to null so callers degrade gracefully (the same shape as a cache miss).
 *  Fine for re-fetchable caches; a caller that writes back what it read uses `idbRead`. */
export async function idbGet<T>(key: string): Promise<T | null> {
  const read = await idbRead<T>(key)
  return read.ok ? read.value : null
}

/** Submit a standalone write before a reload can interrupt auto-commit. */
function putValue(key: string, value: unknown) {
  return tx('readwrite', (store) => {
    const request = store.put(value, key)
    // A reload can drop the request callback that triggers auto-commit. Start now and
    // still wait for txOnce's oncomplete. idbUpdate needs its read callback first.
    request.transaction?.commit?.()
    return request
  })
}

/**
 * Write a value (stored by structured clone). Resolves **true only if the value is durable**.
 *
 * Fire-and-forget remains fine for callers that genuinely don't care, but anything holding
 * operator work (the workspace cache) must check: a `false` means this edit exists only in page
 * memory and dies with the tab.
 */
export async function idbSet(key: string, value: unknown): Promise<boolean> {
  if (!idbUnavailable) {
    try {
      await putValue(key, value)
      // The commit is now the source of truth. Stale fallback data must not survive to outrank it
      // on this or a later page load. The plain key is an old failed-open fallback namespace.
      const clearedFallback = clearFallback(key)
      const clearedLegacy = lsDel(key)
      if (!clearedFallback || !clearedLegacy) {
        setDegraded(true)
        return false
      }
      setDegraded(false)
      return true
    } catch {
      // Fall through to the one canonical localStorage namespace. In particular, an individual
      // transaction failure does not make the entire database unavailable.
    }
  }

  if (!writeFallback(key, value)) {
    setDegraded(true)
    return false
  }
  setDegraded(false)
  return true
}

/** Change a single key against the value actually in storage. The read and mutation share
 *  one native readwrite transaction, including across tabs. Return undefined to keep the
 *  current value or null to delete it. A failed read is never treated as an empty record.
 *  As with idbSet, a failed commit can fall back to JSON; a fallback deletion leaves a null
 *  tombstone so a surviving older IndexedDB value cannot reappear on the next read. */
export async function idbUpdate<T>(key: string, update: (current: T | null) => T | null | undefined): Promise<boolean> {
  let readSucceeded = false
  let next: T | null | undefined
  if (!idbUnavailable) {
    try {
      await tx('readwrite', (store) => {
        const read = store.get(key)
        read.addEventListener('success', () => {
          try {
            const fallback = lsRead<T | null>(FB_PREFIX + key)
            next = update(fallback.found ? fallback.value : (read.result ?? null))
            readSucceeded = true
            if (next === null) store.delete(key)
            else if (next !== undefined) store.put(next, key)
          } catch {
            store.transaction.abort()
          }
        })
        return read
      })
      if (next === undefined) return true
      const cleared = clearFallback(key) && lsDel(key)
      setDegraded(!cleared)
      return cleared
    } catch { /* an answered read still permits the same JSON fallback as idbSet */ }
  }
  const fallback = lsRead<T | null>(FB_PREFIX + key)
  if (fallback.found || idbUnavailable) next = update(fallback.found ? fallback.value : lsGet<T>(key))
  else if (!readSucceeded) { setDegraded(true); return false }
  if (next === undefined) return true
  const stored = writeFallback(key, next, next === null)
  setDegraded(!stored)
  return stored
}

/**
 * Change a receipt only if its outboxes still hold the snapshot the operator accepted.
 * A successful upload retires them in the SAME transaction. The JSON snapshots include
 * each capture's revision, which changes whenever its bytes change (mediaQueue). Never
 * split this commit across IndexedDB and the localStorage fallback.
 */
export async function commitSnapshot<T>(
  key: string, slots: ReadonlyMap<string, unknown>, retire: boolean, update: (current: T) => T | undefined,
): Promise<T | undefined> {
  let next: T | undefined
  await tx('readwrite', store => {
    const receipt = store.get(key)
    const reads = Array.from(slots, ([slot, expected]) => ({ slot, expected, read: store.get(slot) }))
    const last = reads[reads.length - 1]?.read ?? receipt
    last.addEventListener('success', () => {
      if (!receipt.result || lsRead(FB_PREFIX + key).found) return
      if (reads.some(({ slot, read, expected }) =>
        lsRead(FB_PREFIX + slot).found || !jsonEqual(read.result ?? null, expected))) return
      next = update(receipt.result)
      if (!next) return
      store.put(next, key)
      if (retire) for (const { slot } of reads) store.delete(slot)
    })
    return last
  })
  return next
}

/**
 * Write a value to IndexedDB ONLY — never to the localStorage fallback. Resolves true only once the
 * transaction committed. For values the fallback cannot hold: a Blob serialises to `{}`, so the
 * fallback would report «durable» over a photo it has just thrown away (object visits ·
 * attachments). A false here means the value lives in page memory only, and the caller says so.
 */
export async function idbSetStrict(key: string, value: unknown): Promise<boolean> {
  if (idbUnavailable) { setDegraded(true); return false }
  try {
    await putValue(key, value)
    setDegraded(false)
    return true
  } catch {
    setDegraded(true)
    return false
  }
}

/**
 * Write several keys and delete others in ONE transaction: all of it, or nothing. IndexedDB only, like
 * `idbSetStrict` – for a Blob and the record that names it (mediaQueue). Resolves true once committed.
 */
export async function idbSetTogether(values: ReadonlyMap<string, unknown>, gone: readonly string[] = []): Promise<boolean> {
  // a JSON fallback would outrank what is committed here, and outlive what is deleted (idbSet, idbDel)
  const clear = (keys: Iterable<string>) => Array.from(keys, (key) => clearFallback(key) && lsDel(key)).every(Boolean)
  const dropped = clear(gone)
  if (idbUnavailable) { setDegraded(true); return false }
  try {
    await tx('readwrite', (store) => {
      try {
        const requests: IDBRequest[] = [
          ...gone.map((key) => store.delete(key)), ...Array.from(values, ([key, value]) => store.put(value, key)),
        ]
        store.transaction.commit?.() // before a reload can interrupt it (putValue)
        return requests[0]
      } catch (e) {
        store.transaction.abort() // a value that cannot be cloned must not leave the others behind
        throw e
      }
    })
    const cleared = clear(values.keys()) && dropped
    setDegraded(!cleared)
    return cleared
  } catch {
    setDegraded(true)
    return false
  }
}

/** Delete a key from every store it could be in. Clearing only IndexedDB would leave a quota
 *  fallback copy that `idbGet`'s empty-read path would then resurrect as if it were current. */
export async function idbDel(key: string): Promise<void> {
  clearFallback(key)     // quota fallback
  lsDel(key)             // IDB-unavailable store
  if (idbUnavailable) return
  try {
    await tx('readwrite', (s) => s.delete(key))
  } catch { /* already absent, or unreachable — the localStorage copy is gone either way */ }
}

// --- Read-through cache --------------------------------------------------------------
//
// Fetch → vet → cache → on failure serve the last copy. Half a dozen call sites hand-rolled
// this and drifted while doing so: some asked `isUnverifiable` (0/502/503/504 — the server
// could not be ASKED), others inlined `status === 0` only, so a Railway restart dropped the
// object listings while leaving the incident list intact. One implementation, one predicate.

/** Where a `readThrough` value came from — `cache` and `fallback` both mean «not fresh». */
export type ReadThroughSource = 'network' | 'cache' | 'fallback'

export interface ReadThroughOptions<T> {
  /** Vets BOTH the fetched value and the stored one. A fetched value that fails is treated as
   *  a miss (the cache, then the fallback, answer) and is never written to the cache — that is
   *  what keeps a corrupt entry from being served as if it were current on the next boot. */
  validate?: (value: unknown) => value is T
  /** Last resort when neither network nor cache produced a usable value. Without one, the
   *  original error is rethrown (or a miss throws), so «no answer at all» stays visible. */
  fallback?: () => T
  /** Which fetch errors may be answered from the cache. Defaults to `isUnverifiable`: silence
   *  falls back, a refusal (401, 404, 500) still throws. Loaders that must NEVER throw pass
   *  `() => true`. */
  shouldFallback?: (error: unknown) => boolean
}

export async function readThrough<T>(
  key: string,
  fetcher: () => Promise<T>,
  { validate, fallback, shouldFallback = isUnverifiable }: ReadThroughOptions<T> = {},
): Promise<{ value: T; source: ReadThroughSource; error?: unknown }> {
  const stale = async (error: unknown): Promise<{ value: T; source: ReadThroughSource; error?: unknown }> => {
    const cached = await idbGet<unknown>(key)
    if (cached != null && (validate ? validate(cached) : true)) return { value: cached as T, source: 'cache', error }
    if (fallback) return { value: fallback(), source: 'fallback', error }
    throw error
  }
  let fetched: T
  try {
    fetched = await fetcher()
  } catch (e) {
    if (!shouldFallback(e)) throw e
    return stale(e)
  }
  if (validate && !validate(fetched)) {
    return stale(new Error(`readThrough(${key}): fetched value failed validation`))
  }
  // fire-and-forget: the caller is waiting on the VALUE, and `idbSet` can sit behind a wedged
  // database open for seconds. A cache that could not be written costs nothing right now.
  void idbSet(key, fetched)
  return { value: fetched, source: 'network' }
}

/** Test-only: a new page load – drop the cached open promise so a fresh fake-indexeddb is picked
 *  up. What the device keeps (localStorage) stays. */
export function __resetIdbForTests(): void {
  dbPromise = null
  dbConn = null
  idbUnavailable = false
  hadConnection = false
  degraded = false
}
