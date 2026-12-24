// React binding for the offline media upload queue (see mediaQueue.ts). It keeps the queued
// items in state, restores pending captures onto their timeline rows after a reload (the blob
// lives in IndexedDB; the row's session-only blob: URL was dropped on save), and re-drains the
// queue whenever connectivity returns (the `online` event, or the server answering again –
// connectivity · onReachable) so nothing sits out a dead link's backoff once we're back online.
// `target: 'attachment'` keeps Rapport-Beilagen on that same durable/retrying path, with their
// restore/upload callbacks routed to attachment ids rather than append-only journal rows.
// Uploads land as RECEIPTS (mediaQueue header): `replay` hands each to `onUploaded` after every
// flush, on start and whenever the caller asks (`replayReceipts`), and retires it once
// `onUploaded` says the link is acknowledged — never after this hook has unmounted, when the
// store it links into may already be gone. Receipts keep their `target` for that call.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { JournalOwner } from './journalStore'
import { onReachable } from './connectivity'
import { uploadMedia } from './incidents'
import { forgetLocalThumb, localFileDownloads, mintLocalThumb } from './mediaUrl'
import {
  enqueueMedia,
  enqueueJournalFiles,
  type JournalFile,
  mediaQueueId,
  flushMediaQueue,
  isMediaQueueDurable,
  isReceipt,
  listMediaQueue,
  retireMediaReceipts,
  sameQueue,
  type MediaKind,
  type MediaQueueItem,
  type MediaReceipt,
  type MediaStatus,
  type MediaTarget,
} from './mediaQueue'
import type { SyncStatus } from './api/workspaceSync'
import { tabLockAnswers } from './tabLock'
import type { PhotoSlot } from './verlauf'

/**
 * The media queue's part of the shared sync status («Saved means every operational queue is
 * acknowledged», docs/sync-and-offline.md). A capture is not on the record until the server has it, so a queued
 * one is `pending`; one the server keeps refusing is `error`; one this device could not even
 * store is `storage` — the same three words the workspace, journal and audit outboxes use. A
 * receipt (uploaded, link not yet acknowledged) is `pending` too.
 */
export function mediaSyncStatus(items: MediaQueueItem[], durable: boolean): SyncStatus {
  if (!items.length) return 'synced'
  if (!durable) return 'storage'
  return items.some((i) => i.status === 'failed') ? 'error' : 'pending'
}

/** The entries that still count: all but the refused captures of a row that is gone (Opts · rowGone). */
const owed = (items: MediaQueueItem[], rowGone: Opts['rowGone']): MediaQueueItem[] =>
  items.filter((i) => !(i.status === 'failed' && !i.target && rowGone?.(i.rowId)))

/** The queue with each row's pictures in their captured order (mediaQueue · slot), rows in the
 *  order they first appear. Working a row in this order is what makes `placeOf` exact. */
function inSlotOrder<T extends MediaQueueItem>(items: readonly T[]): T[] {
  const firstOfRow = new Map<string, number>()
  items.forEach((item, i) => { if (!firstOfRow.has(item.rowId)) firstOfRow.set(item.rowId, i) })
  return [...items].sort((a, b) => (firstOfRow.get(a.rowId) ?? 0) - (firstOfRow.get(b.rowId) ?? 0) || (a.slot ?? 0) - (b.slot ?? 0))
}

/** Where `item` goes back into its row (verlauf · PhotoSlot): its captured slot, and the server
 *  URLs of the row's lower-slot receipts in `queue` — linked after it or not yet, so they may be
 *  missing from the list it is placed into. Undefined for an entry without a slot. */
function placeOf(item: MediaQueueItem, queue: readonly MediaQueueItem[]): PhotoSlot | undefined {
  const { slot } = item
  if (slot == null) return undefined
  const ahead = queue
    .filter((q): q is MediaReceipt => isReceipt(q) && q.rowId === item.rowId && q.kind === item.kind && q.slot != null && q.slot < slot)
    .map((q) => q.url)
  return { slot, ahead }
}

interface Opts {
  owner?: JournalOwner | null
  incidentId: string
  readOnly: boolean
  /** a receipt: the server has the bytes — link the row (or, with `target: 'attachment'`, the
   *  Beilage) to `url` (in place of `localUrl`: a row can carry several pictures, and the others
   *  must survive). Called again on every replay until it answers true («the link is
   *  acknowledged, retire the receipt»), across reloads too, so it MUST be idempotent: a link
   *  already made is not made twice. */
  onUploaded: (rowId: string, kind: MediaKind, url: string, localUrl?: string, target?: MediaTarget, place?: PhotoSlot, filename?: string) => boolean
  /** a queued (not-yet-uploaded) capture was found — reattach it to its row for display, at
   *  `place` (verlauf · swapUrl) when its old URL is gone */
  onRestore: (rowId: string, kind: MediaKind, localUrl: string, replaces?: string, target?: MediaTarget, place?: PhotoSlot, filename?: string) => void
  /** the Verlauf shows this row no longer (retracted). A capture of it that the server refused then
   *  counts for nothing: removing the entry is the way out of a file that can never be sent. Its
   *  bytes stay queued, so ↶ brings the row and its warning back. */
  rowGone?: (rowId: string) => boolean
}

export interface MediaQueueApi {
  /** in-queue status for a timeline row, or undefined if the row's media is fully uploaded */
  statusOf: (rowId: string) => MediaStatus | undefined
  /** Prepared image bytes for a camera Tafel page on this device. */
  photoBlob: (rowId: string) => Blob | undefined
  /** number of captures not yet on the server (pending + failed) — receipts are not counted */
  pendingCount: number
  /** uploads whose link is not acknowledged yet (receipts) */
  receiptCount: number
  /** hand every receipt to `onUploaded` again and retire the acknowledged ones */
  replayReceipts: () => Promise<void>
  /** persist a capture before its upload (journal media and Beilagen alike).
   *  Resolves false when it could only be held in memory (see mediaQueue · enqueueMedia). */
  enqueueFiles: (rowId: string, files: JournalFile[], createdAt: string) => Promise<boolean>
  enqueue: (rowId: string, kind: MediaKind, blob: Blob | null, filename: string, createdAt: string, localUrl?: string, target?: MediaTarget, uploadId?: string, slot?: number) => Promise<boolean>
  /** attempt to upload everything queued for this incident (best-effort, never throws) */
  flush: (options?: { retry?: boolean }) => Promise<void>
  /** this queue's part of the shared sync status (mediaSyncStatus) */
  syncStatus: SyncStatus
  /** the same, current as of the last queue operation — for a caller that just awaited flush() */
  getStatus: () => SyncStatus
}

export function useMediaQueue({ incidentId, owner = null, readOnly, onUploaded, onRestore, rowGone }: Opts): MediaQueueApi {
  const [items, setItems] = useState<MediaQueueItem[]>([])
  const [durable, setDurable] = useState(true)
  const [reconnected, setReconnected] = useState(0)
  /** when a recovery signal held back by the early-try spacing gets its try (FlushOutcome · deferredUntil) */
  const [earlyAt, setEarlyAt] = useState<number>()
  const status = useRef<SyncStatus>('synced')
  // keep callbacks in refs so the window/online listeners always call the fresh versions
  const cb = useRef({ onUploaded, onRestore, rowGone })
  cb.current = { onUploaded, onRestore, rowGone }
  // object URLs we minted for restored rows, so we can revoke them once uploaded/cleared
  const restoredUrls = useRef(new Map<string, string>())

  const refresh = useCallback(async () => {
    const next = await listMediaQueue(incidentId, owner)
    const stored = isMediaQueueDurable(incidentId)
    status.current = mediaSyncStatus(owed(next, cb.current.rowGone), stored)
    setDurable(stored)
    // IDENTITY-PRESERVING when nothing changed (the common case: empty queue, no uploads).
    // setItems(fresh array) unconditionally was one half of an App-wide re-render loop:
    // render → flush effect (unstable `media` dep) → IDB roundtrips → setItems(new []) →
    // render → … at ~900 commits/s — the "phone gets hot" battery drain. With a stable
    // identity React bails out and the loop settles.
    setItems((prev) => (sameQueue(prev, next) ? prev : next))
  }, [incidentId, owner])

  // mounted? A replay after unmount would link into a disposed store, which drops the
  // link without a word — and then retire the receipt. Declared before the mount effect below.
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  // A replay waits for the start-up restore to put every queued capture back on its row: a
  // receipt placed first would miss a lower slot that is still coming back (verlauf · swapUrl).
  const restored = useRef<Promise<void>>(Promise.resolve())

  // Hand every receipt to its row (or Beilage) and retire the ones whose link is acknowledged.
  const replay = useCallback(async () => {
    if (readOnly || !mounted.current) return
    if (tabLockAnswers.anotherTabHolds(incidentId)) return // never behind the edit lock's holder (lib/tabLock)
    await restored.current
    if (!mounted.current) return
    const receipts = inSlotOrder((await listMediaQueue(incidentId, owner)).filter(isReceipt))
    if (!mounted.current || tabLockAnswers.anotherTabHolds(incidentId)) return
    // after a reload the row shows the object URL we minted at restore, not the one the
    // capture was queued with — that is the picture the server URL has to replace
    const done = receipts.filter((r) => cb.current.onUploaded(r.rowId, r.kind, r.url, restoredUrls.current.get(r.id) ?? r.localUrl, r.target, placeOf(r, receipts), r.filename))
    if (!done.length) return
    await retireMediaReceipts(incidentId, done)
    for (const r of done) {
      // linked for good: its session thumbnail (restored OR minted at the capture) and the
      // restored object URL have nothing left to show
      const old = restoredUrls.current.get(r.id)
      const local = old ?? r.localUrl
      if (local) forgetLocalThumb(local)
      if (old) { localFileDownloads.delete(old); URL.revokeObjectURL(old); restoredUrls.current.delete(r.id) }
    }
  }, [incidentId, owner, readOnly])

  /** One pass over the queue. `hold`: a recovery signal that the early-try spacing held back
   *  arms its one later try (earlyAt). That later try runs with `hold` off: taken as a fresh
   *  signal it would arm the next one, and two waiting captures would hand each other a try a
   *  minute for ever on a link that answers nothing. */
  const run = useCallback(async (options: { retry?: boolean; due?: 'online' | 'reachable' } | undefined, hold: boolean) => {
    if (readOnly) return
    if (tabLockAnswers.anotherTabHolds(incidentId)) return // see replay
    const stop = () => !mounted.current || tabLockAnswers.anotherTabHolds(incidentId)
    const { deferredUntil } = await flushMediaQueue(incidentId, uploadMedia, { ...options, stop, owner })
    if (hold && deferredUntil != null) setEarlyAt(deferredUntil)
    await replay()
    await refresh()
  }, [incidentId, owner, readOnly, refresh, replay])
  const flush = useCallback((options?: { retry?: boolean; due?: 'online' | 'reachable' }) => run(options, true), [run])

  const replayReceipts = useCallback(async () => {
    await replay()
    await refresh()
  }, [replay, refresh])

  // On mount / incident switch: reattach any queued captures to their rows, then try to drain.
  useEffect(() => {
    let alive = true
    let done = () => {}
    restored.current = new Promise<void>((resolve) => { done = resolve })
    void (async () => {
      const q = await listMediaQueue(incidentId, owner)
      if (!alive) { done(); return }
      // a row's pictures in their captured order, each back at exactly its own place (placeOf)
      for (const item of inSlotOrder(q)) {
        // a receipt has no bytes left to show — the replay links its server copy instead
        if (isReceipt(item)) continue
        if (!(item.blob instanceof Blob)) continue // retain corrupt legacy metadata, without throwing on restore
        const url = URL.createObjectURL(item.blob)
        restoredUrls.current.set(item.id, url)
        if (item.kind === 'file') localFileDownloads.add(url)
        // ⚠️ The chip reads a session THUMBNAIL of the queued file (lib/mediaUrl); the full
        // object URL is only for the viewer. Minted before the row shows it, one picture at a
        // time: every pending photo re-minted at full size on every launch is what killed the
        // tab of an offline phone, again on each reopen for as long as it stayed offline.
        if (item.kind === 'photo') await mintLocalThumb(url, item.blob)
        if (!alive) { forgetLocalThumb(url); URL.revokeObjectURL(url); done(); return }
        // the queued-with URL died with the previous session; hand it over so the restore
        // replaces that dead entry instead of appending a duplicate picture to the row
        cb.current.onRestore(item.rowId, item.kind, url, item.localUrl, item.target, placeOf(item, q), item.filename)
      }
      done()
      status.current = mediaSyncStatus(owed(q, cb.current.rowGone), isMediaQueueDurable(incidentId))
      setDurable(isMediaQueueDurable(incidentId))
      setItems(q)
      void flush()
    })().catch(() => done()) // a restore that failed must not hold every later replay
    return () => {
      alive = false
      for (const url of restoredUrls.current.values()) { localFileDownloads.delete(url); forgetLocalThumb(url); URL.revokeObjectURL(url) }
      restoredUrls.current.clear()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incidentId, owner])

  // Retry the moment connectivity is back – the browser's `online` event, or the server answering
  // again after a dead link (which the browser never announces). The pauses that dead link grew
  // are over: every waiting capture is due (mediaQueue · flushMediaQueue `due`).
  useEffect(() => {
    const onOnline = () => { setReconnected((n) => n + 1); void flush({ due: 'online' }) }
    window.addEventListener('online', onOnline)
    const offReachable = onReachable(() => { void flush({ due: 'reachable' }) })
    return () => { window.removeEventListener('online', onOnline); offReachable() }
  }, [flush])

  // A recovery signal that came while a capture's last early try was too recent: try it once
  // the spacing is over (its stored pause, if shorter, has its own timer below). Once per
  // signal – this try arms no further one (run · hold).
  useEffect(() => {
    if (earlyAt == null) return
    const timer = setTimeout(() => { setEarlyAt(undefined); void run({ due: 'reachable' }, false) }, Math.max(0, earlyAt - Date.now()))
    return () => clearTimeout(timer)
  }, [earlyAt, run])

  // Retry only pending captures, at their persisted deadline. Updating attempts must never
  // cause an immediate render → upload → render loop; permanently failed items need a tap.
  useEffect(() => {
    if (readOnly || !navigator.onLine) return
    const pending = items.filter((item) => item.status === 'pending')
    if (!pending.length) return
    const at = Math.min(...pending.map((item) => item.retryAt ?? 0))
    const timer = setTimeout(() => { void flush() }, Math.max(0, at - Date.now()))
    return () => clearTimeout(timer)
  }, [items, flush, readOnly, reconnected])

  const enqueue = useCallback(async (rowId: string, kind: MediaKind, blob: Blob | null, filename: string, createdAt: string, localUrl?: string, target?: MediaTarget, uploadId?: string, slot?: number) => {
    if (kind === 'file' && localUrl) {
      localFileDownloads.add(localUrl)
      restoredUrls.current.set(mediaQueueId(rowId, kind, localUrl), localUrl)
    }
    const stored = await enqueueMedia(incidentId, rowId, kind, blob, filename, createdAt, localUrl, target, uploadId, slot, owner?.key)
    await refresh()
    return stored
  }, [incidentId, owner, refresh])

  const enqueueFiles = useCallback(async (rowId: string, files: JournalFile[], createdAt: string) => {
    for (const { url } of files) {
      localFileDownloads.add(url)
      restoredUrls.current.set(mediaQueueId(rowId, 'file', url), url)
    }
    const stored = await enqueueJournalFiles(incidentId, rowId, files, createdAt, owner?.key)
    void refresh()
    return stored
  }, [incidentId, owner, refresh])

  const statusOf = useCallback((rowId: string): MediaStatus | undefined => {
    // a row can carry both photo and audio; surface the more urgent state. A receipt is
    // uploaded — nothing for the row to wait for.
    const forRow = items.filter((i) => i.rowId === rowId && !isReceipt(i))
    if (forRow.some((i) => i.status === 'failed')) return 'failed'
    return forRow.length ? 'pending' : undefined
  }, [items])
  const photoBlob = useCallback((rowId: string) => {
    const item = items.find(i => i.incidentId === incidentId && i.rowId === rowId && i.kind === 'photo' && !i.target)
    return item && !isReceipt(item) && item.blob instanceof Blob ? item.blob : undefined
  }, [items, incidentId])
  const counted = useMemo(() => owed(items, rowGone), [items, rowGone])
  const receiptCount = counted.filter(isReceipt).length
  const pendingCount = counted.length - receiptCount

  // stable API object — consumers hang effects off `media`, and a fresh object per render
  // (the other half of the re-render loop above) re-fired them on every commit
  // A read-only tab uploads nothing and re-lists nothing: the tab that owns the incident reports
  // the queue, and a watcher repeating its stale copy would only contradict it.
  const syncStatus: SyncStatus = readOnly ? 'synced' : mediaSyncStatus(counted, durable)
  const getStatus = useCallback((): SyncStatus => (readOnly ? 'synced' : status.current), [readOnly])
  return useMemo(() => ({ photoBlob, statusOf, pendingCount, receiptCount, replayReceipts, enqueue, enqueueFiles, flush, syncStatus, getStatus }),
    [photoBlob, statusOf, pendingCount, receiptCount, replayReceipts, enqueue, enqueueFiles, flush, syncStatus, getStatus])
}
