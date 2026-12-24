// The Einsatz's save state, as the chip in the top bar, the Atemschutz board's line and the
// «Speicher voll» row show it – one small store per open Einsatz, outside React.
//
// Why a store (perf sweep 2, KP phone, 29.11.2026): the workspace sync status and the audit
// outbox were React state in IncidentWorkspace, so every save rendered the whole surface twice
// more – «pending» a frame after the edit, «synced» ~650 ms later (a checklist tick 100 → 83 → 100
// components, 57 ms script at CPU ÷4; a Kontakt 6 commits). Now their writers set a part here and
// only the leaves that print it render. Parts the workspace renders for anyway (the Verlauf, the
// media queue) are copied in after those renders (IncidentWorkspace · useLayoutEffect).
//
// ⚠️ «gespeichert» means EVERY outbox is acknowledged (docs/sync-and-offline.md): `badge` folds all
// parts, and stays amber while entries the closed Einsatz refused are on this device only.
// ⚠️ One store per mount (IncidentWorkspace is keyed by the incident): a switch starts a new one,
// so no time of the previous Einsatz is ever shown.

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import type { SyncStatus } from './api/workspaceSync'
import { combinedSyncStatus } from './combinedSyncStatus'

/** What the writers set, each its own part. */
export interface SaveParts {
  /** the workspace blob (WorkspaceSync · onStatus, via useIncidentSync) */
  workspace: SyncStatus
  /** the last acknowledged workspace save (epoch ms) – «gespeichert HH:MM» */
  lastSyncedAt: number | null
  /** since when the Lage on screen may be old: the last read that got through, set only while the
   *  reads keep failing (lib/staleRead, via useIncidentSync) – «Lage vom HH:MM» in the menu */
  lageFrom: number | null
  /** the Verlauf outbox (useJournal) */
  journal: SyncStatus
  /** the audit outbox (useAuditEvents) */
  audit: SyncStatus
  /** the Foto / Sprachnotiz queue (useMediaQueue) */
  media: SyncStatus
  /** entries the CLOSED Einsatz refused that are not exported yet (useMediaOutbox) */
  closedRefusedUnexported: boolean
}

/** The parts and what the screens read off them. */
export interface SaveState extends SaveParts {
  /** the record outboxes alone (workspace · Verlauf · audit) – what the media drain waits for */
  records: SyncStatus
  /** records + media */
  base: SyncStatus
  /** the ONE status the chip shows: `base`, amber while closed-refused entries are unexported */
  badge: SyncStatus
  /** a Verlauf row or an audit event was refused – the chip names delivery, not the blob */
  deliveryFailed: boolean
}

export interface SaveStatusStore {
  get(): SaveState
  /** set some parts; listeners hear it only when one of them changed */
  set(parts: Partial<SaveParts>): void
  subscribe(onChange: () => void): () => void
  /** `fn(select(state))` on every change of that value (not now); returns the unsubscribe */
  watch<T>(select: (s: SaveState) => T, fn: (value: T) => void): () => void
}

function derive(p: SaveParts): SaveState {
  const records = combinedSyncStatus(p.workspace, p.journal, p.audit)
  const base = combinedSyncStatus(records, p.media)
  const badge = p.closedRefusedUnexported && base === 'synced' ? 'pending' : base
  return { ...p, records, base, badge, deliveryFailed: p.journal === 'error' || p.audit === 'error' }
}

/** The warning a screen reader hears from the head (components/SpokenWarning): what its chip shows,
 *  without a refused workspace save – a toast says that one. `null` = a save on its way, no news;
 *  '' = nothing to say. */
export function headWarning(s: SaveState, online: boolean): 'offline' | 'error' | 'storage' | '' | null {
  if (s.badge === 'pending') return null
  if (s.badge === 'storage') return 'storage'
  if (s.badge === 'offline' || (s.badge === 'synced' && !online)) return 'offline'
  return s.badge === 'error' && (s.workspace !== 'error' || s.deliveryFailed) ? 'error' : ''
}

/** A new store; parts not given start safe («synced», nothing refused). */
export function createSaveStatus(initial: Partial<SaveParts> = {}): SaveStatusStore {
  let state = derive({
    workspace: 'synced', lastSyncedAt: null, lageFrom: null, journal: 'synced', audit: 'synced', media: 'synced',
    closedRefusedUnexported: false, ...initial,
  })
  const listeners = new Set<() => void>()
  const subscribe = (onChange: () => void) => {
    listeners.add(onChange)
    return () => { listeners.delete(onChange) }
  }
  return {
    get: () => state,
    set(parts) {
      if ((Object.keys(parts) as (keyof SaveParts)[]).every((k) => parts[k] === state[k])) return
      state = derive({ ...state, ...parts })
      listeners.forEach((l) => l())
    },
    subscribe,
    watch(select, fn) {
      let last = select(state)
      return subscribe(() => {
        const next = select(state)
        if (Object.is(next, last)) return
        last = next
        fn(next)
      })
    },
  }
}

const whole = (s: SaveState) => s

/** Render on a change of `select(state)` – the whole state by default. A selector must return a
 *  primitive or a part of the state, never a fresh object. */
export function useSaveStatus<T = SaveState>(store: SaveStatusStore, select: (s: SaveState) => T = whole as (s: SaveState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.get()))
}

/** Copy parts the host renders for anyway (the Verlauf's status, the media queue's) into the store
 *  after each render, before paint – so the chip is never a frame behind. Cheap: `set` compares. */
export function useSaveStatusParts(store: SaveStatusStore, parts: Partial<SaveParts>): void {
  useLayoutEffect(() => { store.set(parts) })
}

/** Feed a part from an outside source without rendering the host: `read()` now and on every
 *  `subscribe` notice (the audit outbox). `read` is taken from the latest render. */
export function useSaveStatusFeed(store: SaveStatusStore, subscribe: (onChange: () => void) => () => void, read: () => Partial<SaveParts>): void {
  const latest = useRef(read)
  useLayoutEffect(() => { latest.current = read })
  useEffect(() => {
    const feed = () => store.set(latest.current())
    feed()
    return subscribe(feed)
  }, [store, subscribe])
}

/** `fn(select(state))` now and whenever that value changes – a side effect keyed on the status
 *  (the media drain, the ↶ caption's «✓ gespeichert») that renders nothing. `select` and `fn` are
 *  taken from the latest render. */
export function useSaveStatusWatch<T>(store: SaveStatusStore, select: (s: SaveState) => T, fn: (value: T) => void): void {
  const latest = useRef({ select, fn })
  useLayoutEffect(() => { latest.current = { select, fn } })
  useEffect(() => {
    latest.current.fn(latest.current.select(store.get()))
    return store.watch((s) => latest.current.select(s), (v) => latest.current.fn(v))
  }, [store])
}

/** A leaf that renders `children(state)` on every change – for a component that takes the
 *  status as props (AtemschutzView, the Offline sheet), so only it renders, not its parent. */
export function SaveStatusNow({ store, children }: { store: SaveStatusStore; children: (s: SaveState) => ReactNode }) {
  return children(useSaveStatus(store))
}
