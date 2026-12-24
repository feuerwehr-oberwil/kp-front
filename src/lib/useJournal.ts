import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { JournalStore, type JournalOwner } from './journalStore'
import { QUICK_EMPTY_ANSWER_MS } from './pollBackoff'
import { useLongPoll } from './useLongPoll'
import type { TimelineEvent } from '../types'
import type { PhotoSlot } from './verlauf'

/**
 * React binding for the JournalStore — one store per incident mount (IncidentWorkspace is
 * keyed by incident id upstream). Pulls new rows + retries the outbox on the same long-poll
 * loop as the workspace live-follow (useLongPoll), and flushes on reconnect. It renders from the
 * store's compared snapshot (JournalStore.view): only a change of what it returns renders the
 * workspace, and the rows are rebuilt only when their inputs changed.
 */
export function useJournal({ incidentId, readOnly, legacy, slowFollow = false, owner = null }: {
  incidentId: string
  readOnly: boolean
  /** whose outbox this is (journalStore · JournalOwner) — read once, at the store's creation */
  owner?: JournalOwner | null
  /** follow once a minute (the Atemschutz-Link of a closed Einsatz — see useIncidentSync) */
  slowFollow?: boolean
  /** the blob's timeline at open (newest-first) — legacy display + migration input */
  legacy: TimelineEvent[]
}) {
  const storeRef = useRef<JournalStore | null>(null)
  if (!storeRef.current) storeRef.current = new JournalStore(incidentId, readOnly, owner)
  const store = storeRef.current
  const subscribe = useCallback((notify: () => void) => {
    store.onChange = notify
    return () => { if (store.onChange === notify) store.onChange = undefined }
  }, [store])
  const view = useSyncExternalStore(subscribe, () => store.view())

  // Same live-follow loop as the workspace sync — literally the same one (useLongPoll), so only
  // the round differs. Before the store's effect, so a teardown stops the loop (and aborts the
  // held pull) before the store is disposed. A VISIBLE tab long-polls (`wait: true` —
  // the server holds the request until a row is appended, see backend app/live_wait), so a
  // Verlaufszeile dictated on the tablet is on the phone as soon as it commits, and the rounds
  // run back-to-back with only a spacing floor between them. A HIDDEN tab keeps the flat 60 s
  // no-wait poll: nothing on screen to keep fresh, and a backgrounded PWA holding a connection
  // open only spends radio (see pollBackoff).
  useLongPoll({
    slowFollow,
    round: async ({ hidden, signal }) => {
      // Push BEFORE the pull, not only after it: a visible tab's pull is a long poll the server
      // holds ~20 s when nothing is new, so an outbox flushed only on its answer waited that
      // long after every recovery the `online` event did not announce — a backend restart, a
      // WLAN that was up but routed nowhere (navigator.onLine never went false), or a missed
      // event (e2e «offline journal entries survive reload and reconnect», 24.09.2026). A round
      // with an empty outbox costs nothing here: flush() returns at once.
      void store.flush()
      const askedAt = Date.now()
      const result = await store.pull({ wait: !hidden, signal })
      void store.flush()
      // 'failed' (offline, aborted, backend down) → the loop eases off so a dead server isn't
      // hammered. So does a held poll that came back at once with nothing new: it was not held
      // (QUICK_EMPTY_ANSWER_MS, the workspace round's rule). Anything else answered, and a visible
      // tab goes straight into the next round.
      if (result === 'none' && !hidden && Date.now() - askedAt < QUICK_EMPTY_ANSWER_MS) return false
      return result !== 'failed'
    },
    // the outbox retries as soon as the link is back — the loop restarts the PULL on its own
    onOnline: () => void store.flush(),
    // page teardown (iOS PWA backgrounded / swiped away): a normal fetch is aborted with the
    // document, so pending rows ride a keepalive beacon — the coverage timeline rows had via
    // the workspace blob beacon before the extraction.
    onSuspend: () => store.flushKeepalive(),
  }, [])

  useEffect(() => {
    // ⚠️ React StrictMode (dev) mounts this effect, tears it down and mounts it AGAIN. The store
    // lives in a ref, so it survives that — but the first teardown disposed it, and a disposed
    // store drops every `append` on the floor without a word. In dev that meant: the composer
    // closed, the toast said «gespeichert», and no Verlaufszeile ever reached the server.
    if (store.isDisposed) store.revive()
    void store.init(legacy)

    return () => { store.dispose() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // the tab lock can flip read-only at runtime; a promoted tab starts flushing
  useEffect(() => { store.setReadOnly(readOnly) }, [readOnly, store])

  // eslint-disable-next-line react-hooks/exhaustive-deps -- rowsKey stands for everything display() reads
  const rows = useMemo(() => store.display(), [view.rowsKey])

  const append = useCallback((row: TimelineEvent) => store.append(row), [store])
  const appendPatch = useCallback(
    (id: string, fields: Partial<Pick<TimelineEvent, 'transcript' | 'transcriptSection' | 'transcriptSectionEdit' | 'audioUrl' | 'photoUrl' | 'photoUrls' | 'photoGeo' | 'textEdit' | 'atEdit' | 'retracted'>>) =>
      store.appendPatch(id, fields),
    [store],
  )
  const overlaySession = useCallback((id: string, fields: Partial<TimelineEvent>) => store.overlaySession(id, fields), [store])
  // stable identity: callers hang upload callbacks off this, and reading a row's photos from
  // the store (not from a captured `rows`) is what keeps a multi-photo row intact
  const swapPhoto = useCallback((id: string, from: string, to: string, place?: PhotoSlot) => store.swapPhoto(id, from, to, place), [store])
  const swapFile = useCallback((id: string, from: string, to: string, name: string, place?: PhotoSlot) => store.swapFile(id, from, to, name, place), [store])
  const ingestLegacy = useCallback((tl: TimelineEvent[]) => store.ingestLegacy(tl), [store])

  const retry = useCallback(() => store.retry(), [store])
  const flush = useCallback(() => store.flush(), [store])
  const requeueRefused = useCallback(() => store.requeueRefused(), [store])
  const recoveryData = useCallback(() => store.recoveryData(), [store])
  const getStatus = useCallback(() => store.syncStatus, [store])
  const rowShown = useCallback((id: string) => store.rowShown(id), [store])

  // refusedCount: rows the CLOSED Einsatz refused (journalStore · refused) — for the notice that
  // says why; loaded: the first pull is over (the opening cover waits for it); unsentIds: the rows still only on this device — the delivery notice counts them,
  // the Verlauf marks them
  const { blobTimeline, syncStatus, pendingCount, rejectedCount, refusedCount, unsentIds, loaded } = view
  return { rows, blobTimeline, append, appendPatch, overlaySession, swapPhoto, swapFile, ingestLegacy,
    retry, flush, requeueRefused, recoveryData, getStatus, rowShown, syncStatus,
    pendingCount, rejectedCount, refusedCount, unsentIds, loaded }
}
