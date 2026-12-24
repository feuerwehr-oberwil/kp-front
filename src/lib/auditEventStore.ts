import { ApiError, isUnverifiable } from './api'
import { ingestEvents, ingestEventsBeacon, type ClientEvent } from './api/events'
import { idbRead, idbSet } from './idb'
import { ALL_EVENTS, type EventScope } from './eventScope'
import type { SyncStatus } from './api/workspaceSync'
import { isIncidentClosedRefusal, refusalClosedAt, reportIncidentClosed } from './incidentClosed'

export const auditSlot = (id: string, owner: string) => `kp-audit-${id}:${owner}`
export type PendingAuditEvent = ClientEvent & { client_id: string }
/**
 * `refused` (24.09.2026) is the third bucket beside pending and rejected: events the server
 * answered 403 for AND that this session's role can never write (`eventScope`). They are not
 * owed — no retry can ever deliver them, and holding the shared sync status red for them told
 * an `el` phone for three hours that its record was not saved when it was. They are PARKED,
 * never dropped: persisted with the outbox and carried by `getRecoveryData` («Einträge
 * sichern»). A 403 for an op the role SHOULD be able to write stays `rejected` — that is a
 * real mismatch somebody has to see. Absent in caches written before the bucket existed.
 * `closed` (25.09.2026, N3) is the same kind of bucket for what a CLOSED Einsatz refused — an
 * `atemschutz.contact` made after the Abschluss on a device that had not heard of it yet. Not
 * owed while it stays closed, never dropped — and, unlike a role refusal, owed again once the
 * Einsatz runs again (`requeueClosed`, «Wieder öffnen»), which is why the two are kept apart.
 */
export interface StoredAuditEvents { pending: PendingAuditEvent[]; rejected: PendingAuditEvent[]; refused?: PendingAuditEvent[]; closed?: PendingAuditEvent[] }
/** The values useAuditEvents renders from — one snapshot that keeps its identity until one of
 *  them changes (see AuditEventStore.view). */
export interface AuditView {
  pendingCount: number
  rejectedCount: number
  refusedCount: number
  closedCount: number
  cacheDurable: boolean
  status: SyncStatus
}
const BATCH_SIZE = 100
const RETRY_MS = 8_000

/** A per-incident, per-actor outbox. Only acknowledged events leave it; beacons are hints.
 *  The incident tab lock grants write ownership, and another login uses another cache key. */
export class AuditEventStore {
  private state: StoredAuditEvents = { pending: [], rejected: [], refused: [], closed: [] }
  private loaded: Promise<void> | null = null
  private hydrated = false
  private writeSeq = 0
  private writing: Promise<void> | null = null
  private flushing: Promise<void> | null = null
  /** somebody asked for a flush while one was in flight — see `flush` */
  private flushRequested = false
  /** the last attempt failed because the server could not be ASKED (api · isUnverifiable) */
  private unreached = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private generation = 0
  private singleMode = false
  private durable = true
  private failure: 'offline' | 'error' | null = null
  /** The last hydration could not READ the outbox (a failed IndexedDB read, not a miss): nothing
   *  is written over it and the read is retried every RETRY_MS. See load. */
  private readFailed = false
  private rereadTimer: ReturnType<typeof setTimeout> | null = null
  /** every subscriber: the save badge, the Verlauf and the reopen counter each follow the store
   *  (useAuditView). ONE slot let the last subscriber silently replace the others, and the badge
   *  could say «gespeichert» with audit events still queued (review of #896, 29.11.2026). */
  private listeners = new Set<() => void>()
  private onChange() { for (const l of [...this.listeners]) l() }
  private lastView: AuditView | null = null

  constructor(private incidentId: string, private ownerId: string, private readOnly: boolean, private scope: EventScope = ALL_EVENTS) {}

  /** The role may change under a live store (a role edit, a promotion); what it can never
   *  write moves out of the red bucket at once, and nothing moves back in by itself. */
  setScope(scope: EventScope) {
    if (this.scope === scope) return
    this.scope = scope
    if (this.park()) { this.onChange(); if (this.writable && this.hydrated) void this.persist() }
  }

  /** Move `rejected` events the scope says this session can never write into `refused` — the
   *  cache an `el` phone carried out of the 23.09.2026 Einsatz holds exactly those. */
  private park(): boolean {
    const refusedNow = this.state.rejected.filter((e) => !this.scope(e.op_type))
    if (!refusedNow.length) return false
    const moved = new Set(refusedNow.map((e) => e.client_id))
    this.state = {
      ...this.state,
      rejected: this.state.rejected.filter((e) => !moved.has(e.client_id)),
      refused: [...(this.state.refused ?? []), ...refusedNow],
    }
    return true
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** The counts and status as a `useSyncExternalStore` snapshot: the same object while they
   *  stay, so a notification that moved none of them (a write landing durable again) renders
   *  nothing. */
  view(): AuditView {
    const next: AuditView = {
      pendingCount: this.pendingCount, rejectedCount: this.rejectedCount, refusedCount: this.refusedCount,
      closedCount: this.closedCount, cacheDurable: this.durable, status: this.status,
    }
    const prev = this.lastView
    if (prev && (Object.keys(next) as (keyof AuditView)[]).every((k) => prev[k] === next[k])) return prev
    this.lastView = next
    return next
  }

  private get key() { return auditSlot(this.incidentId, this.ownerId) }
  private get writable() { return this.running && !this.readOnly }

  private load(): Promise<void> {
    if (!this.loaded) {
      const opening = idbRead<StoredAuditEvents>(this.key).then((read) => {
        // ⚠️ A failed read is not an empty outbox. Read as one, the store counted as hydrated and
        // its first snapshot replaced the predecessor's undelivered events (23.09.2026). Stay
        // unhydrated — writeSnapshot then writes nothing and the store reports not-durable —
        // and read again later; delivery of this store's own events carries on meanwhile.
        if (!read.ok) {
          if (this.loaded === opening) { this.readFailed = true; this.scheduleReread(opening) }
          this.onChange()
          return
        }
        if (this.loaded === opening) this.readFailed = false
        const cached = read.value
        if (cached) {
          const pending = new Map([...(cached.pending ?? []), ...this.state.pending].map((e) => [e.client_id, e]))
          const rejected = new Map([...(cached.rejected ?? []), ...this.state.rejected].map((e) => [e.client_id, e]))
          const refused = new Map([...(cached.refused ?? []), ...(this.state.refused ?? [])].map((e) => [e.client_id, e]))
          const closed = new Map([...(cached.closed ?? []), ...(this.state.closed ?? [])].map((e) => [e.client_id, e]))
          for (const key of [...refused.keys(), ...closed.keys()]) { pending.delete(key); rejected.delete(key) }
          for (const key of rejected.keys()) pending.delete(key)
          this.state = { pending: [...pending.values()], rejected: [...rejected.values()], refused: [...refused.values()], closed: [...closed.values()] }
        }
        const parked = this.park()
        if (this.loaded === opening) this.hydrated = true
        this.onChange()
        // land the reclassification, so an export or the next open reads the same buckets
        if (parked && this.writable) void this.persist()
      })
      this.loaded = opening
    }
    return this.loaded
  }

  private scheduleReread(failed: Promise<void>) {
    if (this.rereadTimer) clearTimeout(this.rereadTimer)
    this.rereadTimer = setTimeout(() => {
      this.rereadTimer = null
      if (this.loaded !== failed) return // a promotion already started a fresh read
      this.loaded = null
      void this.load().then(() => { if (this.writable && this.hydrated) void this.persist().then(() => this.run()) })
    }, RETRY_MS)
  }

  /** Promotion can replace a still-pending initial read; wait for the current owner’s read. */
  private async hydrate(): Promise<void> {
    let opening: Promise<void>
    do { opening = this.load(); await opening } while (opening !== this.loaded)
  }

  private writeSnapshot(): Promise<void> {
    if (!this.hydrated) {
      // the stored outbox was never read (see load): writing now would replace it blind
      this.durable = false
      this.onChange()
      return Promise.resolve()
    }
    const seq = ++this.writeSeq
    // Enqueue the IDB transaction now, while still holding ownership. IDB orders it
    // before the next owner's read; a deferred callback could run after the handover.
    return idbSet(this.key, this.state).then((durable) => {
      if (seq !== this.writeSeq) return
      this.durable = durable
      this.onChange()
    })
  }

  private persistBeforeRelease() {
    if (!this.writable || (!this.pendingCount && !this.rejectedCount && !this.refusedCount)) return
    if (this.hydrated) void this.writeSnapshot()
    else {
      // Replacing an unread cache would lose the predecessor's work. Preserve the
      // new event in recovery data and say it is undurable instead of writing blind.
      this.durable = false
      this.onChange()
    }
  }

  start() {
    this.running = true
    // A read that failed before a stop() is never retried by the timer stop() cleared, so a
    // StrictMode remount (stop → start on the same store) kept the failed `loaded` promise and
    // never read the outbox again. Re-arm it: the next load() reads afresh.
    if (this.readFailed) this.loaded = null
    void this.load().then(() => { if (this.writable) void this.run() })
  }

  stop() {
    this.persistBeforeRelease()
    this.running = false
    this.generation++
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.rereadTimer) clearTimeout(this.rereadTimer)
    this.rereadTimer = null
  }

  setReadOnly(value: boolean) {
    if (this.readOnly === value) return
    if (value) this.persistBeforeRelease()
    this.readOnly = value
    this.generation++
    if (value) {
      if (this.timer) clearTimeout(this.timer)
      this.timer = null
    } else {
      // A promoted tab must first recover what its predecessor queued while it watched.
      this.loaded = null
      this.hydrated = false
      void this.load().then(() => { if (this.writable) void this.run() })
    }
  }

  append(event: PendingAuditEvent) {
    if (!this.writable) return
    // An op this session's role can never write is not queued at all (24.09.2026): it would
    // only 403. Nothing the record owes is lost — the act is the one that role could not
    // perform, and a system observation (the Atemschutz alarm) is recorded by the devices that
    // may write it, and in the Verlauf by this one.
    if (!this.scope(event.op_type)) return
    this.state = { ...this.state, pending: [...this.state.pending, structuredClone(event)] }
    this.onChange()
    void this.persist()
    this.schedule(4_000)
  }

  /** Serialize snapshots, loading the predecessor's outbox before the first write. */
  private persist(): Promise<void> {
    if (this.writing) return this.writing
    this.writing = Promise.resolve().then(async () => {
      await this.hydrate()
      // Coalesce a capture burst into the latest immutable snapshot; if another edit
      // arrives during its transaction, serialize one more write before resolving.
      while (this.writable) {
        const snapshot = this.state
        await this.writeSnapshot()
        if (snapshot === this.state) break
      }
    }).finally(() => { this.writing = null })
    return this.writing
  }

  private schedule(ms: number) {
    if (!this.writable) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = null; void this.run() }, ms)
  }

  /** ⚠️ A flush asked for WHILE an attempt is in flight is owed its own attempt if that one
   *  fails (the journal's rule, #209): the `online` handler and the reach signal
   *  (lib/connectivity) arrive exactly when a POST sent under the old conditions may still be
   *  settling, and merely joining it left the events for the next RETRY_MS tick. Only a
   *  failure to REACH the server is re-run, once per request, so an offline device does not
   *  spin. The store's own triggers (start, the retry timer) go through `run` and ask for
   *  nothing: they carry no news about the link. */
  flush(): Promise<void> {
    if (this.flushing) this.flushRequested = true
    return this.run()
  }

  private run(): Promise<void> {
    if (this.flushing) return this.flushing
    this.flushing = (async () => {
      do {
        this.flushRequested = false
        this.unreached = false
        await this.drain()
      } while (this.flushRequested && this.unreached && this.writable && this.state.pending.length)
    })().finally(() => {
      this.flushing = null
      if (this.state.pending.length) this.schedule(RETRY_MS)
    })
    return this.flushing
  }

  private async drain() {
    await this.hydrate()
    if (!this.writable || !this.state.pending.length) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const generation = this.generation
    while (this.writable && generation === this.generation && this.state.pending.length) {
      await this.persist() // land the IDs and contents before any request can be accepted
      if (!this.writable || generation !== this.generation) return
      const batch = this.state.pending.slice(0, this.singleMode ? 1 : BATCH_SIZE)
      try {
        await ingestEvents(this.incidentId, batch)
        if (!this.writable || generation !== this.generation) return
        const sent = new Set(batch.map((e) => e.client_id))
        this.state = { ...this.state, pending: this.state.pending.filter((e) => !sent.has(e.client_id)) }
        this.failure = null
        if (!this.state.pending.length) this.singleMode = false
      } catch (error) {
        if (!this.writable || generation !== this.generation) return
        const permanent = error instanceof ApiError && [400, 403, 409, 413, 422].includes(error.status)
        if (!permanent) {
          this.failure = error instanceof ApiError && error.status === 0 ? 'offline' : 'error'
          this.unreached = isUnverifiable(error)
          this.onChange()
          return
        }
        // Isolate a rejected event without wedging valid events behind it. Keep it for
        // diagnosis and expose rejectedCount; never silently trim an offline backlog.
        if (batch.length > 1) { this.singleMode = true; continue }
        // …and a 403 for an op this role can never write is parked, not held red (see
        // StoredAuditEvents · refused) — as is an op the CLOSED Einsatz no longer takes (N3).
        // Anything else refused stays a visible error.
        const closed = isIncidentClosedRefusal(error)
        if (closed) reportIncidentClosed({ incidentId: this.incidentId, closedAt: refusalClosedAt(error), source: 'refusal' })
        const notOwed = error instanceof ApiError && error.status === 403 && !this.scope(batch[0].op_type)
        this.state = {
          ...this.state,
          pending: this.state.pending.filter((e) => e.client_id !== batch[0].client_id),
          ...(closed
            ? { closed: [...(this.state.closed ?? []), batch[0]] }
            : notOwed
              ? { refused: [...(this.state.refused ?? []), batch[0]] }
              : { rejected: [...this.state.rejected, batch[0]] }),
        }
      }
      this.onChange()
      await this.persist()
    }
  }

  flushKeepalive() {
    if (!this.writable) return
    // Normal capture already queued durable writes. Teardown cannot await them, and an
    // unacknowledged keepalive never changes the outbox, even if the server accepted it.
    void this.persist()
    const batch: PendingAuditEvent[] = []
    for (const event of this.state.pending.slice(0, BATCH_SIZE)) {
      if (new TextEncoder().encode(JSON.stringify({ events: [...batch, event] })).byteLength > 48 * 1024) break
      batch.push(event)
    }
    if (batch.length) ingestEventsBeacon(this.incidentId, batch)
  }

  /** An explicit retry keeps the original identities; server deduplication still applies.
   *  `refused` events are NOT re-sent: the role cannot write them, so a retry could only
   *  collect the same 403 again (the 23.09.2026 «Erneut versuchen» loop). */
  async retry(): Promise<void> {
    await this.hydrate()
    if (!this.writable) return
    await this.flushing
    if (!this.writable) return
    this.state = { ...this.state, pending: [...this.state.pending, ...this.state.rejected], rejected: [] }
    this.failure = null
    this.onChange()
    await this.persist()
    await this.flush()
  }

  getRecoveryData() {
    return structuredClone({ incidentId: this.incidentId, ownerId: this.ownerId, ...this.state })
  }

  get pendingCount() { return this.state.pending.length }
  get rejectedCount() { return this.state.rejected.length }
  /** parked, not owed — reported for export, never part of the sync status */
  get refusedCount() { return this.state.refused?.length ?? 0 }
  /** what the CLOSED Einsatz refused — parked until it runs again (see StoredAuditEvents · closed) */
  get closedCount() { return this.state.closed?.length ?? 0 }

  /** The Einsatz runs again («Wieder öffnen»): what it refused while closed is owed again. */
  async requeueClosed(): Promise<void> {
    await this.hydrate()
    if (!this.writable || !this.state.closed?.length) return
    this.state = { ...this.state, pending: [...this.state.pending, ...this.state.closed], closed: [] }
    this.singleMode = false
    this.onChange()
    await this.persist()
    await this.flush()
  }
  get cacheDurable() { return this.durable }
  get status(): SyncStatus {
    // an unread outbox may hold undelivered events: nothing can be called acknowledged yet
    if (this.readFailed && !this.readOnly) return 'storage'
    // a refused event still lives only here, so an undurable cache holding one IS the storage
    // warning — parking it takes it out of «not delivered», not out of «not safely kept»
    if (!this.durable && (this.pendingCount || this.rejectedCount || this.refusedCount || this.closedCount)) return 'storage'
    if (this.rejectedCount) return 'error'
    return this.pendingCount ? (this.failure ?? 'pending') : 'synced'
  }
}
