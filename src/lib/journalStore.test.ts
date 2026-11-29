import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Mock the HTTP layer (same pattern as incidents.test.ts): the store calls apiGet/apiPost.
const { apiGet, apiPost, apiBeacon } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiBeacon: vi.fn() }))
// this device's name (lib/deviceName reads a cookie this environment has not got)
const device = vi.hoisted(() => ({ name: undefined as string | undefined }))
vi.mock('./deviceName', () => ({ deviceName: () => device.name }))
vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof import('./api')>('./api')
  return { ...actual, apiGet, apiPost, apiBeacon }
})

import { ApiError } from './api'
import { __resetIdbForTests } from './idb'
import * as idb from './idb'
import { chronological, JournalStore, persistedPendingRows } from './journalStore'
import { onIncidentClosed } from './incidentClosed'
import { simulatedDevice } from './devices.test-utils'
import { resolvePhotoUrl } from './photoGeo'
import type { Entity, TimelineEvent } from '../types'

const INC = 'inc-1'
const row = (id: string, over: Partial<TimelineEvent> = {}): TimelineEvent =>
  ({ id, t: '14:00', at: '2026-07-02T14:00:00Z', icon: 'flag', text: `Zeile ${id}`, ...over })

// server double: accepts batches idempotently, serves since_seq pages
function fakeServer(initial: TimelineEvent[] = []) {
  const rows: { seq: number; row: TimelineEvent }[] = initial.map((r, i) => ({ seq: i + 1, row: r }))
  apiPost.mockImplementation(async (_path: string, body: { entries: TimelineEvent[] }) => {
    const have = new Set(rows.map((r) => r.row.id))
    const accepted: { seq: number; row: TimelineEvent }[] = []
    for (const e of body.entries) {
      if (have.has(e.id)) continue
      have.add(e.id)
      const entry = { seq: rows.length + 1, row: e }
      rows.push(entry)
      accepted.push(entry)
    }
    return { entries: accepted, latest_seq: rows.length ? rows[rows.length - 1].seq : 0 }
  })
  apiGet.mockImplementation(async (path: string) => {
    const since = Number(/since_seq=(\d+)/.exec(path)?.[1] ?? 0)
    const page = rows.filter((r) => r.seq > since)
    return { entries: page, latest_seq: page.length ? page[page.length - 1].seq : since }
  })
  return { rows }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  __resetIdbForTests()
  apiGet.mockReset()
  apiPost.mockReset()
  apiBeacon.mockReset()
})

describe('JournalStore — append/flush/pull', () => {
  // ⚠️ A failed IndexedDB read is not an empty cache: read as one, the store's first snapshot
  // replaced the stored outbox — undelivered rows of the previous session (23.09.2026).
  it('a failed cache read writes nothing over the stored outbox, says so, and re-reads later', async () => {
    fakeServer()
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    await idb.idbSet(`kp-journal-${INC}`, { rows: [], latestSeq: 0, outbox: [row('offline-last-session')] })
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const read = vi.spyOn(idb, 'idbRead').mockResolvedValueOnce({ ok: false, error: new Error('io') })
    const write = vi.spyOn(idb, 'idbSetMany')
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      store.append(row('new'))
      await Promise.resolve()
      expect(write).not.toHaveBeenCalled()
      expect(store.syncStatus).toBe('storage')

      await vi.advanceTimersByTimeAsync(5_000) // the re-read answers this time
      vi.useRealTimers()
      await settle(); await settle()
      const stored = await idb.idbGet<{ outbox: TimelineEvent[] }>(`kp-journal-${INC}`)
      expect(stored?.outbox.map((r) => r.id).sort()).toEqual(['new', 'offline-last-session'])
      expect(store.syncStatus).toBe('offline')
    } finally { vi.useRealTimers(); read.mockRestore(); write.mockRestore(); store.dispose() }
  })

  it('reports refused journal storage and preserves a recoverable copy until retry succeeds', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const write = vi.spyOn(idb, 'idbSetMany').mockResolvedValue(false)
    try {
      const store = new JournalStore(INC, false)
      await store.init([])
      store.append(row('unsaved'))
      await settle(); await settle()
      expect(store.syncStatus).toBe('storage')
      expect(store.recoveryData().entries.map((r) => r.id)).toEqual(['unsaved'])
      write.mockResolvedValue(true)
      fakeServer()
      await store.retry()
      await settle()
      expect(store.syncStatus).toBe('synced')
    } finally { write.mockRestore() }
  })

  it('does not report synced for a rejected row, and retries it with its original ID', async () => {
    apiGet.mockResolvedValue({ entries: [], latest_seq: 0 })
    apiPost.mockRejectedValue(new ApiError(422, 'refused'))
    const store = new JournalStore(INC, false)
    await store.init([])
    store.append(row('rejected'))
    await settle(); await settle()
    expect(store.pendingCount).toBe(0)
    expect(store.rejectedCount).toBe(1)
    await vi.waitFor(() => expect(store.syncStatus).toBe('error'))
    const server = fakeServer()
    await store.retry()
    await settle()
    expect(server.rows.map((r) => r.row.id)).toEqual(['rejected'])
    expect(store.rejectedCount).toBe(0)
    expect(store.syncStatus).toBe('synced')
  })

  // owner pick UX journeys B2·37: one entry is ONE waiting row – its correction counts as it
  it('names the rows still only on this device, a patch by the row it corrects', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const store = new JournalStore(INC, false)
    await store.init([])
    store.append(row('a'))
    store.appendPatch('a', { textEdit: 'Zeile a, korrigiert' })
    await settle(); await settle()
    expect([...store.unsentRowIds()]).toEqual(['a'])
    fakeServer()
    await store.retry()
    await settle()
    expect(store.unsentRowIds().size).toBe(0)
    store.dispose()
  })

  it('persists the union when an offline row is added while the old cache is loading', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    let finishRead!: (value: unknown) => void
    const read = vi.spyOn(idb, 'idbRead').mockImplementationOnce(() => new Promise((resolve) => { finishRead = (value) => resolve({ ok: true, value } as never) }))
    const store = new JournalStore(INC, false)
    const initializing = store.init([])
    store.append(row('new'))
    await settle()
    finishRead({ rows: [], latestSeq: 0, outbox: [row('old')] })
    await initializing
    await settle(); await settle()
    read.mockRestore()
    const reopened = new JournalStore(INC, false)
    await reopened.init([])
    expect(reopened.display().map((r) => r.id).sort()).toEqual(['new', 'old'])
  })

  it('a disposed store finishing hydration cannot overwrite its replacement’s outbox', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const cached = { rows: [], latestSeq: 0, outbox: [row('old')] }
    await idb.idbSet(`kp-journal-${INC}`, cached)
    let finishRead!: (value: unknown) => void
    const read = vi.spyOn(idb, 'idbRead').mockImplementationOnce(() => new Promise((resolve) => { finishRead = (value) => resolve({ ok: true, value } as never) }))
    const old = new JournalStore(INC, false)
    const replacement = new JournalStore(INC, false)
    try {
      const opening = old.init([])
      old.dispose()
      await replacement.init([])
      replacement.append(row('new'))
      await replacement.retry()

      finishRead(cached)
      await opening
      const reopened = new JournalStore(INC, true)
      await reopened.init([])
      expect(reopened.display().map((r) => r.id).sort()).toEqual(['new', 'old'])
      reopened.dispose()
    } finally { read.mockRestore(); old.dispose(); replacement.dispose() }
  })

  it.each([false, true])('hands a pre-hydration append to its replacement (demoted before disposal: %s)', async (demoted) => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const cached = { rows: [], latestSeq: 0, outbox: [row('cached')] }
    await idb.idbSet(`kp-journal-${INC}`, cached)
    let finishRead!: (value: unknown) => void
    const read = vi.spyOn(idb, 'idbRead').mockImplementationOnce(() => new Promise((resolve) => { finishRead = (value) => resolve({ ok: true, value } as never) }))
    const old = new JournalStore(INC, false)
    const replacement = new JournalStore(INC, false)
    try {
      const opening = old.init([])
      old.append(row('before-dispose'))
      expect(old.syncStatus).toBe('storage')
      if (demoted) old.setReadOnly(true)
      old.dispose()
      const viewer = new JournalStore(INC, true)
      await viewer.init([])
      expect(viewer.display().map((r) => r.id)).toEqual(['cached'])
      viewer.dispose()
      const replacing = replacement.init([])
      replacement.append(row('replacement'))
      await replacing
      finishRead(cached)
      await opening
      const reopened = new JournalStore(INC, true)
      await reopened.init([])
      expect(reopened.display().map((r) => r.id).sort()).toEqual(['before-dispose', 'cached', 'replacement'])
      reopened.dispose()
    } finally { read.mockRestore(); old.dispose(); replacement.dispose() }
  })

  it('StrictMode revival keeps a pre-hydration handoff once, without duplicating its row', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    let finishRead!: (value: null) => void
    const read = vi.spyOn(idb, 'idbRead').mockImplementationOnce(() => new Promise((resolve) => { finishRead = (value) => resolve({ ok: true, value } as never) }))
    const store = new JournalStore(INC, false)
    try {
      const opening = store.init([])
      store.append(row('strict-mode'))
      store.dispose()
      store.revive()
      const revived = store.init([])
      finishRead(null)
      await Promise.all([opening, revived])
      expect(store.recoveryData().entries.map((r) => r.id)).toEqual(['strict-mode'])
      const reopened = new JournalStore(INC, true)
      await reopened.init([])
      expect(reopened.display().map((r) => r.id)).toEqual(['strict-mode'])
      reopened.dispose()
    } finally { read.mockRestore(); store.dispose() }
  })

  it('disposal still lets an already-issued write preserve the last genuine append', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const store = new JournalStore(INC, false)
    await store.init([])
    let finishWrite!: () => void
    const acknowledgement = new Promise<void>((resolve) => { finishWrite = resolve })
    const realWrite = idb.idbSetMany
    const write = vi.spyOn(idb, 'idbSetMany').mockImplementationOnce(async (entries) => {
      const writing = realWrite(entries)
      await acknowledgement
      return writing
    })
    try {
      store.append(row('last-before-close'))
      store.dispose()
      finishWrite()
      await settle()
      const reopened = new JournalStore(INC, true)
      await reopened.init([])
      expect(reopened.display().map((r) => r.id)).toEqual(['last-before-close'])
      reopened.dispose()
    } finally { write.mockRestore(); store.dispose() }
  })

  it('rehydrates a promoted tab before writing so another tab’s offline rows survive', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const follower = new JournalStore(INC, true)
    await follower.init([])
    const writer = new JournalStore(INC, false)
    await writer.init([])
    writer.append(row('other-tab'))
    await settle(); await settle()
    writer.setReadOnly(true)
    follower.setReadOnly(false)
    await settle(); await settle()
    const reopened = new JournalStore(INC, false)
    await reopened.init([])
    expect(reopened.display().map((r) => r.id)).toContain('other-tab')
  })

  it('marks late upload patches after demotion as undurable and keeps them for recovery', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const store = new JournalStore(INC, false)
    await store.init([])
    store.setReadOnly(true)
    store.appendPatch('photo-row', { photoUrl: '/api/media/uploaded' })
    expect(store.syncStatus).toBe('storage')
    expect(store.recoveryData().entries[0].patchOf).toBe('photo-row')
    const reopened = new JournalStore(INC, true)
    await reopened.init([])
    expect(reopened.pendingCount).toBe(0)
    store.setReadOnly(false)
    await vi.waitFor(() => expect(store.syncStatus).toBe('offline'))
    const promoted = new JournalStore(INC, true)
    await promoted.init([])
    expect(promoted.pendingCount).toBe(1)
  })

  it('promotes and persists new work while the initial server pull is still pending', async () => {
    let finishPull!: (value: { entries: []; latest_seq: number }) => void
    apiGet.mockImplementationOnce(() => new Promise((resolve) => { finishPull = resolve }))
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const follower = new JournalStore(INC, true)
    const opening = follower.init([])
    await vi.waitFor(() => expect(apiGet).toHaveBeenCalledOnce())
    follower.setReadOnly(false)
    follower.append(row('promoted'))
    await vi.waitFor(async () => {
      const cached = await idb.idbGet<{ outbox: TimelineEvent[] }>(`kp-journal-${INC}`)
      expect(cached?.outbox.map((r) => r.id)).toContain('promoted')
    })
    finishPull({ entries: [], latest_seq: 0 })
    await opening
    const server = fakeServer()
    await follower.retry()
    expect(server.rows.map((r) => r.row.id)).toEqual(['promoted'])
  })

  it('appends rows, flushes them to the server, displays newest-first', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a'))
    s.append(row('b'))
    await settle(); await settle()

    expect(s.pendingCount).toBe(0)
    expect(s.display().map((r) => r.id)).toEqual(['b', 'a'])
  })

  it('keeps rows in the outbox while offline and drains them on the next flush', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a'))
    await settle()
    expect(s.pendingCount).toBe(1)
    expect(s.display().map((r) => r.id)).toEqual(['a'])

    fakeServer()
    await s.flush()
    expect(s.pendingCount).toBe(0)
  })

  // e2e «offline journal entries survive reload and reconnect» (24.09.2026): the `online` event
  // arrived while the last offline POST was still settling, its flush merely awaited that doomed
  // attempt, and the row waited ~20 s for the next live-follow round.
  it('a flush asked for while a failing attempt is in flight gets its own attempt', async () => {
    apiGet.mockResolvedValue({ entries: [], latest_seq: 0 })
    let failInFlight!: () => void
    apiPost.mockImplementationOnce(() => new Promise((_, reject) => { failInFlight = () => reject(new ApiError(0, 'offline')) }))
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a')) // starts the POST that is about to fail
    await settle()
    const srv = fakeServer() // the link is back…
    const reconnect = s.flush() // …and the `online` handler asks for a flush meanwhile
    failInFlight()
    await reconnect

    expect(s.pendingCount).toBe(0)
    expect(srv.rows.map((r) => r.row.id)).toEqual(['a'])
    expect(apiPost).toHaveBeenCalledTimes(2)
  })

  it('a failing attempt nobody asked to repeat is not repeated (an offline device does not spin)', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a'))
    await s.flush()
    await settle()
    const before = apiPost.mock.calls.length
    await s.flush()
    expect(apiPost.mock.calls.length).toBe(before + 1)
    expect(s.pendingCount).toBe(1)
  })

  it('a flush NEVER advances the pull cursor — rows other devices appended in between still arrive', async () => {
    const srv = fakeServer([row('x')]) // seq 1
    const s = new JournalStore(INC, false)
    await s.init([]) // cursor at 1
    // another device appends seq 2 …
    srv.rows.push({ seq: 2, row: row('y') })
    // … then WE flush a row (server assigns seq 3, response says latest_seq=3)
    s.append(row('mine'))
    await settle(); await settle(); await settle()
    // if flush had jumped the cursor to 3, 'y' would be unreachable; it must still arrive
    await s.pull()
    expect(s.display().some((r) => r.id === 'y')).toBe(true)
  })

  it('a lost-response retry (idempotent skip) still converges — the rows arrive via pull', async () => {
    const srv = fakeServer()
    // first POST: server applies the write but the response is lost
    apiPost.mockImplementationOnce(async (_p: string, body: { entries: TimelineEvent[] }) => {
      for (const e of body.entries) srv.rows.push({ seq: srv.rows.length + 1, row: e })
      throw new ApiError(0, 'response lost')
    })
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a'))
    await settle()
    expect(s.pendingCount).toBe(1) // network error → still queued

    await s.flush() // retry hits the idempotent skip (accepted=[])
    await settle()
    expect(s.pendingCount).toBe(0)
    await s.pull() // cursor never moved past the row, so pull fetches it
    expect(s.display().map((r) => r.id)).toEqual(['a'])
  })

  it('a row the server rejects (422) is dead-lettered; the rest of the journal keeps flowing', async () => {
    const srv = fakeServer()
    const good = apiPost.getMockImplementation()!
    apiPost.mockImplementation(async (p: string, body: { entries: TimelineEvent[] }) => {
      if (body.entries.some((e) => e.id === 'poison')) throw new ApiError(422, 'Zeile zu gross')
      return good(p, body)
    })
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('ok1'))
    s.append(row('poison'))
    s.append(row('ok2'))
    await settle()
    await s.flush() // batch fails → single mode
    await s.flush() // ok1 accepted
    await s.flush() // poison alone → dead-lettered
    await s.flush() // ok2 accepted
    await settle()

    expect(s.pendingCount).toBe(0)
    expect(srv.rows.map((r) => r.row.id)).toEqual(['ok1', 'ok2'])
    expect(s.display().some((r) => r.id === 'poison')).toBe(true) // still visible locally
  })
})

describe('JournalStore — rows the server hands over', () => {
  it('a pulled row without a string id is skipped, and text/t are coerced — the Verlauf trims them in render', async () => {
    fakeServer([row('a'), { id: 7 } as unknown as TimelineEvent, { id: 'b', icon: 'flag' } as TimelineEvent])
    const s = new JournalStore(INC, false)
    await s.init([])
    expect(s.display().map((r) => r.id)).toEqual(['b', 'a'])
    expect(s.display()[0]).toMatchObject({ text: '', t: '' })
  })
})

describe('JournalStore — legacy blob rows', () => {
  it('queues legacy rows chronologically and keeps echoing them into the blob (never [])', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    // blob timelines are newest-first: t2 is the newest
    await s.init([row('t2'), row('t1')])
    await settle(); await settle()

    // pushed oldest-first so server seqs preserve chronology
    expect(apiPost.mock.calls[0][1].entries.map((e: TimelineEvent) => e.id)).toEqual(['t1', 't2'])
    // the echo stays FOREVER: an empty timeline would merge as deletions and wipe the
    // Verlauf display on old-app devices still in the incident
    expect(s.blobTimeline().map((r) => r.id)).toEqual(['t2', 't1'])
    expect(s.display().map((r) => r.id)).toEqual(['t2', 't1'])
  })

  it('blobTimeline keeps a stable identity across journal appends (no save-loop retrigger)', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([row('t1')])
    const ref = s.blobTimeline()
    s.append(row('new'))
    await settle()
    expect(s.blobTimeline()).toBe(ref) // same reference → buildPayload memo doesn't re-fire
  })

  it('a viewer displays legacy rows but never queues, pushes, or persists', async () => {
    fakeServer()
    const s = new JournalStore(INC, true)
    await s.init([row('t1')])
    expect(s.display().map((r) => r.id)).toEqual(['t1'])
    expect(apiPost).not.toHaveBeenCalled()
    expect(s.pendingCount).toBe(0)
  })

  it('a read-only (demoted) store never clobbers the editing tab’s persisted outbox', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const editor = new JournalStore(INC, false)
    await editor.init([])
    editor.append(row('queued'))
    await settle(); await settle() // IDB put commits

    const demoted = new JournalStore(INC, true) // second tab, read-only
    await demoted.init([])
    await settle()

    const fresh = new JournalStore(INC, false) // “reload” of the editing tab
    await fresh.init([])
    expect(fresh.pendingCount).toBe(1) // the queued row survived the demoted tab
  })

  it('init merges the IDB snapshot — a row appended during the load window survives', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const s = new JournalStore(INC, false)
    const initP = s.init([])
    s.append(row('early')) // lands while idbGet is in flight
    await initP
    await settle()
    expect(s.display().some((r) => r.id === 'early')).toBe(true)
    expect(s.pendingCount).toBe(1)
  })
})

describe('JournalStore — enrichment patches + session overlay', () => {
  it('folds transcript/media patches onto their target and hides the patch row', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a', { kind: 'audio' }))
    s.appendPatch('a', { transcript: 'Hallo' })
    s.appendPatch('a', { audioUrl: '/api/media/123' })
    await settle(); await settle()

    const d = s.display()
    expect(d).toHaveLength(1)
    expect(d[0]).toMatchObject({ id: 'a', transcript: 'Hallo', audioUrl: '/api/media/123' })
  })

  // owner pick UX journeys B3·47: every row this device writes says which device – never a patch
  it('stamps this device\'s name on the rows it writes, not on their patches', async () => {
    device.name = 'Tablet 2'
    try {
      const server = fakeServer()
      const s = new JournalStore(INC, false)
      await s.init([])
      s.append(row('a'))
      s.append(row('b', { device: 'KP-Laptop' }))
      s.appendPatch('a', { textEdit: 'Zeile a, korrigiert' })
      await settle(); await settle()
      const sent = new Map(server.rows.map((r) => [r.row.id, r.row]))
      expect(sent.get('a')?.device).toBe('Tablet 2')
      expect(sent.get('b')?.device).toBe('KP-Laptop')
      expect([...sent.values()].find((r) => r.patchOf)?.device).toBeUndefined()
    } finally { device.name = undefined }
  })

  it('a textEdit patch corrects the target text (rows stay append-only)', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a', { text: 'Trupp 1 an Font' }))
    s.appendPatch('a', { textEdit: 'Trupp 1 an Front' })
    await settle(); await settle()

    const d = s.display()
    expect(d).toHaveLength(1)
    expect(d[0].text).toBe('Trupp 1 an Front')
    // …and the fold says WHEN, so the Verlauf can mark the line «korrigiert HH:MM» instead of
    // letting the new words pass for the ones written at the time
    expect(d[0].correctedAt).toBeTruthy()
    // …and keeps the FIRST wording through further corrections — the print shows original +
    // latest, the intermediate stays in the record without being surfaced
    expect(d[0].textOriginal).toBe('Trupp 1 an Font')
    s.appendPatch('a', { textEdit: 'Trupp 1 an Front, 2 Rohre' })
    await settle(); await settle()
    expect(s.display()[0].text).toBe('Trupp 1 an Front, 2 Rohre')
    expect(s.display()[0].textOriginal).toBe('Trupp 1 an Font')
    // an empty correction is a no-op, never a blanked row
    s.appendPatch('a', { textEdit: undefined })
    await settle(); await settle()
    expect(s.display()[0].text).toBe('Trupp 1 an Front, 2 Rohre')
  })

  // owner pick UX journeys B2·6: a late entry moves to when it happened; the written time stays
  it('an atEdit patch moves the row to its real time and keeps the written one', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('b', { at: '2026-11-25T00:41:00.000Z' }))
    s.append(row('a', { at: '2026-11-25T00:44:00.000Z' }))
    expect(s.display().map((r) => r.id)).toEqual(['a', 'b'])
    s.appendPatch('a', { atEdit: '2026-11-25T00:40:00.000Z' })
    s.appendPatch('a', { atEdit: '2026-11-25T00:39:00.000Z' })
    await settle(); await settle()

    const d = s.display()
    expect(d.map((r) => r.id)).toEqual(['b', 'a'])
    expect(d[1]).toMatchObject({ at: '2026-11-25T00:39:00.000Z', atOriginal: '2026-11-25T00:44:00.000Z' })
    expect(d[1].timeCorrectedAt).toBeTruthy()
    // a malformed time is no correction
    s.appendPatch('b', { atEdit: 'gestern' })
    await settle(); await settle()
    expect(s.display()[0]).toMatchObject({ id: 'b', at: '2026-11-25T00:41:00.000Z' })
    expect(s.display()[0].atOriginal).toBeUndefined()
  })

  it('transcriptSection patches accumulate into a subtitle list sorted by offset', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a', { text: 'Audionotiz (8s)', kind: 'audio' }))
    s.appendPatch('a', { transcriptSection: { at: 5, text: 'Rückzug eingeleitet' } })
    s.appendPatch('a', { transcriptSection: { at: 1, text: 'Trupp 2 meldet Wasser halt' } })
    await settle(); await settle()

    const d = s.display()
    expect(d).toHaveLength(1)
    expect(d[0].transcriptSections?.map(({ at, text }) => ({ at, text }))).toEqual([
      { at: 1, text: 'Trupp 2 meldet Wasser halt' },
      { at: 5, text: 'Rückzug eingeleitet' },
    ])

    // fixing a section replaces its words IN PLACE — no correctedAt, no extra display row —
    // and clearing the words removes the section (the recording stays the original)
    const secId = d[0].transcriptSections![1].id
    s.appendPatch('a', { transcriptSectionEdit: { id: secId, text: 'Rückzug Treppenhaus' } })
    await settle(); await settle()
    expect(s.display()[0].transcriptSections?.map((x) => x.text)).toEqual(
      ['Trupp 2 meldet Wasser halt', 'Rückzug Treppenhaus'])
    expect(s.display()[0].correctedAt).toBeUndefined()
    s.appendPatch('a', { transcriptSectionEdit: { id: secId, text: '' } })
    await settle(); await settle()
    expect(s.display()[0].transcriptSections?.map((x) => x.text)).toEqual(['Trupp 2 meldet Wasser halt'])
  })

  it('a retraction patch folds the row out of display; a later un-retract restores it', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a', { text: 'versehentlich übernommen' }))
    s.appendPatch('a', { retracted: true })
    await settle(); await settle()
    expect(s.display().some((r) => r.id === 'a')).toBe(false)
    // undo: a later patch wins (append-only lifecycle, nothing destroyed)
    s.appendPatch('a', { retracted: false })
    await settle(); await settle()
    expect(s.display().some((r) => r.id === 'a')).toBe(true)
  })

  // a late upload must tell a retracted row from one that has not loaded (review of F06)
  it('rowShown: unknown until the cache is read and a pull answered, then shown or not — retracted too', async () => {
    fakeServer([row('a'), row('b')])
    const store = new JournalStore(INC, false)
    expect(store.rowShown('a')).toBeUndefined()
    await store.init([])
    expect(store.rowShown('a')).toBe(true)
    store.appendPatch('a', { retracted: true })
    expect(store.rowShown('a')).toBe(false)
    expect(store.rowShown('never')).toBe(false)
  })

  // …and the first answered pull says so even when it brings nothing, or a receipt waiting on
  // «unknown» never replays (Codex review r2, 26.10.2026)
  it('rowShown: an EMPTY first pull still turns «unknown» into an answer, and tells the listeners', async () => {
    fakeServer([])
    const store = new JournalStore(INC, false)
    // what a listener SEES when told: the hydration's notice comes before the pull answered
    const seen: (boolean | undefined)[] = []
    store.onChange = () => { seen.push(store.rowShown('gone')) }
    await store.init([])
    expect(store.rowShown('gone')).toBe(false)
    expect(seen[seen.length - 1]).toBe(false)
  })

  it('clearing a transcript persists as "" (undefined would vanish in JSON and un-apply)', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a', { transcript: 'alt' }))
    s.appendPatch('a', { transcript: undefined })
    await settle(); await settle()

    const sentPatch = apiPost.mock.calls.flatMap((c) => c[1].entries).find((e: TimelineEvent) => e.patchOf === 'a')
    expect(sentPatch.transcript).toBe('')
    expect(s.display()[0].transcript).toBe('')
  })

  it('blob: URLs never persist — stripped from the stored row, shown via the overlay', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a', { kind: 'photo', photoUrl: 'blob:session-123' }))
    await settle(); await settle()

    const sent = apiPost.mock.calls[0][1].entries[0]
    expect(sent.photoUrl).toBeUndefined()
    expect(s.display()[0].photoUrl).toBe('blob:session-123')
  })

  it('a photo LIST keeps its blob: entries out of the record and on screen', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a', { kind: 'photo', photoUrls: ['blob:one', 'blob:two'] }))
    await settle(); await settle()

    const sent = apiPost.mock.calls[0][1].entries[0]
    expect(sent.photoUrls).toBeUndefined()
    expect(s.display()[0].photoUrls).toEqual(['blob:one', 'blob:two'])
  })

  it('a row of several photos keeps them all as they upload one by one', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a', { kind: 'photo', photoUrls: ['blob:one', 'blob:two', 'blob:three'] }))
    await settle(); await settle()

    // uploads land out of order, as they do in the field
    s.swapPhoto('a', 'blob:two', '/api/media/2')
    await settle(); await settle()
    expect(s.display()[0].photoUrls).toEqual(['blob:one', '/api/media/2', 'blob:three'])

    s.swapPhoto('a', 'blob:one', '/api/media/1')
    s.swapPhoto('a', 'blob:three', '/api/media/3')
    await settle(); await settle()
    // all three survived — folding a one-element patch used to leave only the last upload
    expect(s.display()[0].photoUrls).toEqual(['/api/media/1', '/api/media/2', '/api/media/3'])

    // and the record carries only persistent URLs, never a session blob:
    const persisted = apiPost.mock.calls.flatMap((c) => c[1].entries).flatMap((e: TimelineEvent) => e.photoUrls ?? [])
    expect(persisted.some((u: string) => u.startsWith('blob:'))).toBe(false)
  })

  // offline-sync F3 (hunt 24.11.2026): photo 2 uploaded, photo 1 still queued, then a reload —
  // the restore used to append photo 1 behind photo 2, and the Karte marker of photo 1 (aligned
  // by its captured index, lib/photoGeo) showed photo 2, and so did the record once both landed
  it('a picture restored after a reload goes back to its own place in the row', async () => {
    fakeServer()
    const geo = [{ lat: 47.5, lng: 7.5, source: 'exif' as const }, { lat: 47.6, lng: 7.6, source: 'exif' as const }]
    const first = new JournalStore(INC, false)
    await first.init([])
    first.append(row('a', { kind: 'photo', photoUrls: ['blob:one', 'blob:two'], photoGeo: geo }))
    first.swapPhoto('a', 'blob:two', '/api/media/2', { slot: 1 })
    await settle(); await settle()

    const second = new JournalStore(INC, false)
    await second.init([])
    expect(second.display()[0].photoUrls).toEqual(['/api/media/2'])
    second.swapPhoto('a', 'blob:one', 'blob:restored', { slot: 0 }) // useMediaQueue's restore
    const marker = { id: 'ph-a-0', kind: 'photo', layer: 'l', coord: [7.5, 47.5], photoOf: { row: 'a', i: 0 } } as unknown as Entity
    expect(resolvePhotoUrl(marker, new Map(second.display().map((r) => [r.id, r])))).toBe('blob:restored')
    second.swapPhoto('a', 'blob:restored', '/api/media/1', { slot: 0 }) // its upload lands
    await settle(); await settle()
    expect(second.display()[0].photoUrls).toEqual(['/api/media/1', '/api/media/2'])
  })

  it('a voice memo\'s server URL replaces its session blob: on screen', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a', { kind: 'audio' }))
    s.overlaySession('a', { audioUrl: 'blob:restored' }) // useMediaQueue's restore after a reload
    s.appendPatch('a', { audioUrl: '/api/media/memo' })
    expect(s.display()[0].audioUrl).toBe('/api/media/memo')
  })

  it('once every picture has uploaded the session overlay stops winning', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a', { kind: 'photo', photoUrls: ['blob:one'] }))
    await settle(); await settle()
    s.swapPhoto('a', 'blob:one', '/api/media/1')
    await settle(); await settle()

    // a stale overlay here would pin the dead blob: URL over the patch forever
    expect(s.display()[0].photoUrls).toEqual(['/api/media/1'])
  })

  it('flushKeepalive beacons the pending outbox at teardown', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a'))
    await settle()
    s.flushKeepalive()
    expect(apiBeacon).toHaveBeenCalledWith(`/api/incidents/${INC}/journal`, { entries: [expect.objectContaining({ id: 'a' })] })
  })

  it('survives a reload: outbox + rows come back from IndexedDB', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const first = new JournalStore(INC, false)
    await first.init([])
    first.append(row('a'))
    await settle(); await settle()

    const second = new JournalStore(INC, false)
    await second.init([])
    expect(second.display().map((r) => r.id)).toEqual(['a'])
    expect(second.pendingCount).toBe(1)
  })
  // The demo is a real deployment, not a sandbox: a visitor's Verlauf is pushed and survives a
  // reload exactly as a station's does (the nightly demo_reset is what clears it, nothing else).
  // Locked in because "demo = don't persist" is a tempting shortcut to add later, and it would
  // silently make the public demo lie about what the Verlauf is.
  it('persists on a demo deployment just like anywhere else', async () => {
    const deploymentConfig = await import('./deploymentConfig')
    vi.spyOn(deploymentConfig, 'isDemoMode').mockReturnValue(true)
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a'))
    await settle(); await settle()
    expect(apiPost).toHaveBeenCalledWith(`/api/incidents/${INC}/journal`, { entries: [expect.objectContaining({ id: 'a' })] })
    expect(s.pendingCount).toBe(0)

    // …and a reload reads it straight back off the server
    const second = new JournalStore(INC, false)
    await second.init([])
    await settle()
    expect(second.display().map((r) => r.id)).toEqual(['a'])
  })
})

describe('JournalStore — the long-poll round', () => {
  it('asks the server to hold the request, and reports what the round achieved', async () => {
    const server = fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    apiGet.mockClear()

    // nothing there → 'none', and the request said it may be held
    expect(await s.pull({ wait: true, signal: new AbortController().signal })).toBe('none')
    const [path, opts] = apiGet.mock.calls[0]
    expect(path).toContain('&wait=1')
    expect(opts.signal).toBeInstanceOf(AbortSignal)
    // the client bound must sit ABOVE the server's hold, or every quiet round self-times-out
    expect(opts.timeoutMs).toBeGreaterThan(20_000)

    // another device appended → 'new'
    server.rows.push({ seq: 1, row: row('x') })
    expect(await s.pull({ wait: true })).toBe('new')
    expect(s.display().map((r) => r.id)).toEqual(['x'])

    // no wait asked for (hidden tab) → plain conditional read
    apiGet.mockClear()
    await s.pull()
    expect(apiGet.mock.calls[0][0]).not.toContain('wait=1')

    // the server never answered → 'failed', which is what makes the loop ease off
    apiGet.mockRejectedValueOnce(new ApiError(0, 'offline'))
    expect(await s.pull({ wait: true })).toBe('failed')
  })
})


describe('JournalStore — display ordering', () => {
  // rows print HH:MM only, so the written stamp is the only thing that can order them
  const at = (hhmm: string) => ({ t: hhmm, at: `2026-07-02T${hhmm}:00.000Z` })

  it('a row written offline lands at the time it was WRITTEN, not the time it flushed', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('offline', at('15:01')))
    await settle()

    // back online: two rows written on another device arrive first, ours flushes last (highest seq)
    fakeServer([row('frueh', at('15:00')), row('spaet', at('15:05'))])
    await s.pull()
    await s.flush()
    await settle(); await settle()

    expect(s.pendingCount).toBe(0)
    // acceptance order would print ['offline', 'spaet', 'frueh'] — it belongs at 15:01
    expect(s.display().map((r) => r.id)).toEqual(['spaet', 'offline', 'frueh'])
  })

  it('a pending row sorts by its own time, not after every server row', async () => {
    fakeServer([row('server', at('15:06'))])
    const s = new JournalStore(INC, false)
    await s.init([])
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    s.append(row('pending', at('15:02')))
    await settle()

    expect(s.pendingCount).toBe(1)
    // the outbox is concatenated last, which used to make every unsent row the newest one
    expect(s.display().map((r) => r.id)).toEqual(['server', 'pending'])
  })

  it('two rows written in the same millisecond keep their seq order', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    s.append(row('a', at('15:02')))
    s.append(row('b', at('15:02'))) // same stamp: only seq can tell them apart
    await settle(); await settle()

    expect(s.display().map((r) => r.id)).toEqual(['b', 'a']) // stable sort → newest-first by seq
  })

  it('a row without a parseable `at` stays put between its neighbours', () => {
    // legacy blob rows may carry only `t`; sorting those as 0 would dump them at the bottom
    const undated: TimelineEvent = { ...row('alt'), at: undefined }
    expect(chronological([row('neu', at('15:05')), undated, row('aelter', at('15:00'))]).map((r) => r.id))
      .toEqual(['neu', 'alt', 'aelter'])
    // an unparseable stamp behaves exactly like a missing one
    expect(chronological([row('neu', at('15:05')), row('alt', { at: 'kaputt' }), row('aelter', at('15:00'))]).map((r) => r.id))
      .toEqual(['neu', 'alt', 'aelter'])
  })
})


describe('JournalStore — one IndexedDB write per task', () => {
  it('a burst of appends in one task is ONE snapshot, carrying every row', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const store = new JournalStore(INC, false)
    await store.init([])
    await settle()
    const write = vi.spyOn(idb, 'idbSetMany')
    try {
      for (let n = 0; n < 50; n++) store.append(row(`burst-${n}`))
      expect(write).not.toHaveBeenCalled() // taken at the end of the task, not per row
      await settle()
      expect(write).toHaveBeenCalledTimes(1)
      const [[key, snapshot]] = write.mock.calls[0][0] as [string, { outbox: TimelineEvent[] }][]
      expect(key).toBe(`kp-journal-${INC}`) // no server rows yet: the slot alone
      expect(snapshot.outbox.map((r) => r.id)).toEqual(Array.from({ length: 50 }, (_, n) => `burst-${n}`))
      // …and a later task gets its own write
      store.append(row('later'))
      await settle()
      expect(write).toHaveBeenCalledTimes(2)
    } finally { write.mockRestore(); store.dispose() }
  })

  it('never claims durability before the write carrying the row has landed', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const store = new JournalStore(INC, false)
    await store.init([])
    await settle()
    let answer!: (durable: boolean) => void
    const write = vi.spyOn(idb, 'idbSetMany').mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve }))
    try {
      store.append(row('owed'))
      // owed but not yet issued: already 'pending', never a durable-looking status
      expect(store.syncStatus).toBe('pending')
      await settle()
      expect(write).toHaveBeenCalledTimes(1)
      expect(store.syncStatus).toBe('pending') // issued, not landed
      answer(false)                            // the device refused it
      await settle()
      expect(store.syncStatus).toBe('storage')
    } finally { write.mockRestore(); store.dispose() }
  })

  it('a demotion in the same task still writes what was appended while this tab owned it', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const store = new JournalStore(INC, false)
    await store.init([])
    store.append(row('before-handover'))
    store.setReadOnly(true) // the tab lock moved on before the task ended
    await settle(); await settle()
    const reopened = new JournalStore(INC, true)
    await reopened.init([])
    expect(reopened.display().map((r) => r.id)).toEqual(['before-handover'])
    reopened.dispose(); store.dispose()
  })
})

describe('JournalStore – awaited manual retry', () => {
  it('waits for an in-flight POST and every successful follow-on batch', async () => {
    const write = vi.spyOn(idb, 'idbSetMany').mockResolvedValue(true)
    try {
      apiGet.mockResolvedValue({ entries: [], latest_seq: 0 })
      const store = new JournalStore(INC, false)
      await store.init([])
      let releaseFirst!: () => void
      let releaseSecond!: () => void
      let secondStarted!: () => void
      const first = new Promise<void>((resolve) => { releaseFirst = resolve })
      const second = new Promise<void>((resolve) => { releaseSecond = resolve })
      const enteredSecond = new Promise<void>((resolve) => { secondStarted = resolve })
      apiPost.mockImplementationOnce(async () => { await first; return { entries: [], latest_seq: 1 } })
        .mockImplementationOnce(async () => { secondStarted(); await second; return { entries: [], latest_seq: 401 } })
      store.append(row('first')) // starts the first POST immediately
      for (let n = 0; n < 400; n++) store.append(row(`next-${n}`))
      let completed = false
      const retry = store.retry().then(() => { completed = true })
      await settle()
      releaseFirst()
      await enteredSecond
      await settle()
      expect(completed).toBe(false)
      releaseSecond()
      await retry
      expect(store.pendingCount).toBe(0)
      expect(store.syncStatus).toBe('synced')
      expect(apiPost.mock.calls.map((call) => call[1].entries.length)).toEqual([1, 400])
      store.dispose()
    } finally { write.mockRestore() }
  })
})

// Post-mortem 23.09.2026: one editor login on three tablets, and the server journal is idempotent
// BY row id — a second device's row that happened to share an id was dropped without a word.
describe('JournalStore — two devices, one millisecond', () => {
  it('the server keeps both devices’ rows and both patches, and each device sees them all', async () => {
    const server = fakeServer([row('e1758038400123-0', { text: 'Alarm' })])
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-23T19:04:05.123Z'))
    try {
      // each device: its own module graph (counters at 0), its own IndexedDB, its own Math.random
      const device = async (seed: number) => {
        globalThis.indexedDB = new IDBFactory()
        const d = await simulatedDevice(seed, async () => ({ ...(await import('./journalStore')), ...(await import('./ids')) }))
        const store = new d.mod.JournalStore(INC, false)
        await store.init([])
        return { ...d, store }
      }
      const a = await device(1)
      const b = await device(2)
      const at = new Date().toISOString()
      a.run(() => a.store.append(row(a.mod.newRowId(), { at, text: 'Trupp 1 drinnen' })))
      b.run(() => b.store.append(row(b.mod.newRowId(), { at, text: 'Trupp 2 drinnen' })))
      // …and both annotate the same row in the same millisecond
      a.run(() => a.store.appendPatch('e1758038400123-0', { transcriptSection: { at: 1, text: 'von A' } }))
      b.run(() => b.store.appendPatch('e1758038400123-0', { transcriptSection: { at: 2, text: 'von B' } }))
      await a.store.flush(); await b.store.flush()
      await a.store.pull(); await b.store.pull()

      expect(server.rows).toHaveLength(5)
      expect(new Set(server.rows.map((r) => r.row.id)).size).toBe(5)
      for (const store of [a.store, b.store]) {
        const shown = store.display()
        expect(shown.map((r) => r.text).sort()).toEqual(['Alarm', 'Trupp 1 drinnen', 'Trupp 2 drinnen'])
        expect(shown.find((r) => r.text === 'Alarm')?.transcriptSections?.map((s) => s.text)).toEqual(['von A', 'von B'])
      }
      a.store.dispose(); b.store.dispose()
    } finally { vi.useRealTimers() }
  })
})

describe('persistedPendingRows — the launcher\'s «Abmelden» count', () => {
  it('sums the outbox and the rejected rows of every incident, and counts a missing slot as 0', async () => {
    await idb.idbSet('kp-journal-a', { rows: [], latestSeq: 0, outbox: [row('a1'), row('a2')], dead: [row('a3')] })
    await idb.idbSet('kp-journal-b', { rows: [], latestSeq: 3, outbox: [row('b1')] })
    expect(await persistedPendingRows(['a', 'b', 'never-opened'])).toBe(4)
    expect(await persistedPendingRows([])).toBe(0)
  })

  it('counts every identity\'s slot of an Einsatz, not only the legacy one', async () => {
    await idb.idbSet('kp-journal-a:u1:login', { rows: [], latestSeq: 0, outbox: [row('a1')] })
    await idb.idbSet('kp-journal-a:lk1:atemschutz', { rows: [], latestSeq: 0, outbox: [row('a2')] })
    expect(await persistedPendingRows(['a'])).toBe(2)
  })
})

// RBAC audit S5 (22.10.2026): one outbox slot per Einsatz was shared by every identity on the
// device. An Atemschutz-Link opened on the FU's own phone hydrated the FU's unsent Meldung and
// sent it AS THE LINK — a 403 that froze the board as «Link widerrufen», and the FU's Trupp rows
// went in stamped `via: atemschutz-link`.
describe('JournalStore — one outbox per identity (RBAC S5)', () => {
  const login = { key: 'u1:login', adoptsLegacy: true }
  const asLink = { key: 'lk1:atemschutz', adoptsLegacy: false }

  it('a link store on the same device never sends the login\'s unsent rows', async () => {
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    const fu = new JournalStore(INC, false, login)
    await fu.init([])
    fu.append(row('fu-meldung'))
    await settle()
    fu.dispose()

    fakeServer()
    apiPost.mockClear() // the offline attempt above
    const link = new JournalStore(INC, false, asLink)
    await link.init([])
    expect(apiPost).not.toHaveBeenCalled()
    expect(link.pendingCount).toBe(0)
    link.dispose()

    const back = new JournalStore(INC, false, login)
    await back.init([])
    expect(apiPost).toHaveBeenCalledWith(`/api/incidents/${INC}/journal`, { entries: [expect.objectContaining({ id: 'fu-meldung' })] })
    back.dispose()
  })

  it('the device login adopts the shared pre-owner slot once; a link leaves it alone', async () => {
    await idb.idbSet(`kp-journal-${INC}`, { rows: [], latestSeq: 0, outbox: [row('before-the-update')] })
    fakeServer()
    const link = new JournalStore(INC, false, asLink)
    await link.init([])
    expect(apiPost).not.toHaveBeenCalled()
    expect(await idb.idbGet(`kp-journal-${INC}`)).not.toBeNull()
    link.dispose()

    const fu = new JournalStore(INC, false, login)
    await fu.init([])
    expect(apiPost).toHaveBeenCalledWith(`/api/incidents/${INC}/journal`, { entries: [expect.objectContaining({ id: 'before-the-update' })] })
    expect(await idb.idbGet(`kp-journal-${INC}`)).toBeNull()
    fu.dispose()
  })
})

// N3, 25.09.2026
describe('JournalStore — a CLOSED Einsatz refuses the live rows', () => {
  // The other phone had a «Kontakt» and the alarm clock's «Überfällig» on the way when the
  // Einsatz was closed elsewhere. The server refuses them by name (409 incident_closed): they are
  // parked as REFUSED — kept, exported, never re-sent, not a red lamp, not in the Verlauf — and
  // the Meldung beside them still goes through as a Nachtrag.
  const closed = () => {
    const e = new ApiError(409, 'Einsatz ist abgeschlossen – nicht mehr übernommen')
    e.code = 'incident_closed'
    e.data = { code: 'incident_closed', closed_at: '2026-09-25T12:45:00Z' }
    return e
  }

  it('parks the refused rows, lets the record rows through, and says the Einsatz is closed', async () => {
    const heard: unknown[] = []
    const off = onIncidentClosed((s) => heard.push(s))
    const srv = fakeServer()
    const good = apiPost.getMockImplementation()!
    apiPost.mockImplementation(async (p: string, body: { entries: TimelineEvent[] }) => {
      if (body.entries.some((e) => e.kind === 'team')) throw closed()
      return good(p, body)
    })
    const s = new JournalStore(INC, false)
    try {
      await s.init([])
      s.append(row('kontakt', { kind: 'team' }))
      s.append(row('meldung', { kind: 'journal' }))
      s.append(row('azal-tr1-3', { kind: 'team' }))
      await settle()
      for (let i = 0; i < 5; i++) await s.flush()
      await settle()

      expect(srv.rows.map((r) => r.row.id)).toEqual(['meldung'])
      expect(s.pendingCount).toBe(0)
      expect(s.rejectedCount).toBe(0)
      expect(s.refusedCount).toBe(2)
      expect(s.syncStatus).toBe('synced') // not owed — no red lamp
      expect(s.display().map((r) => r.id)).toEqual(['meldung']) // the closed record, as it is
      expect(s.recoveryData().refused.map((r) => r.id).sort()).toEqual(['azal-tr1-3', 'kontakt'])
      expect(heard).toContainEqual({ incidentId: INC, closedAt: '2026-09-25T12:45:00Z', source: 'refusal' })

      // «Erneut versuchen» does not re-send them into the same refusal
      apiPost.mockClear()
      await s.retry()
      expect(apiPost).not.toHaveBeenCalled()

      // …and a reload finds them parked, not pending
      s.dispose()
      const reopened = new JournalStore(INC, false)
      await reopened.init([])
      expect(reopened.refusedCount).toBe(2)
      expect(reopened.pendingCount).toBe(0)
      reopened.dispose()
    } finally { off(); s.dispose() }
  })
})

it('does not fold client corrections or retractions onto server lifecycle rows', async () => {
  fakeServer([
    row('sys-closed', { lifecycle: 'closed', text: 'Einsatz abgeschlossen' }),
    row('patch', { patchOf: 'sys-closed', lifecycle: 'reopened', retracted: true }),
  ])
  const store = new JournalStore(INC, false)
  try {
    await store.init([])
    expect(store.display()).toEqual([expect.objectContaining({ id: 'sys-closed', lifecycle: 'closed', text: 'Einsatz abgeschlossen' })])
  } finally { store.dispose() }
})

// A pull that brings back only rows this device holds (the drain's pull, a long-poll wake) has
// nothing to keep or show – but a held row can still advance the cursor (perf sweep 26.11.2026).
describe('a pull of rows already held', () => {
  const storedCursor = async () => { const read = await idb.idbRead<{ cursor: number }>(`kp-journal-${INC}`); return read.ok ? read.value?.cursor : undefined }
  it('writes and announces nothing when it changes nothing', async () => {
    fakeServer([row('a')])
    const store = new JournalStore(INC, false)
    try {
      const write = vi.spyOn(idb, 'idbSetMany')
      await store.init([])
      // init's own write has landed, and announced that it did, before anything is counted
      await vi.waitFor(() => expect(write).toHaveBeenCalled())
      for (let seen = -1; seen !== write.mock.results.length;) {
        seen = write.mock.results.length
        await Promise.all(write.mock.results.map((r) => r.value))
        await settle()
      }
      write.mockClear()
      const changes = vi.fn()
      store.onChange = changes
      const view = store.view()
      apiGet.mockResolvedValueOnce({ entries: [{ seq: 1, row: row('a') }], latest_seq: 1 })
      expect(await store.pull()).toBe('new')
      await settle()
      expect(write).not.toHaveBeenCalled()
      expect(changes).not.toHaveBeenCalled()
      expect(store.view()).toBe(view)
    } finally { store.dispose() }
  })

  it('still writes the cursor a held row advances, so a reload does not pull from the old one', async () => {
    const server = fakeServer()
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      store.append(row('m1'))
      apiGet.mockImplementation(async () => ({ entries: [], latest_seq: 0 })) // the drain's pull finds nothing yet
      await store.flush()
      await settle()
      expect(await storedCursor()).toBe(0)
      // the long-poll wake brings back m1, held since the POST answer, at its seq
      apiGet.mockResolvedValueOnce({ entries: [...server.rows], latest_seq: 1 })
      await store.pull()
      await settle()
      expect(await storedCursor()).toBe(1)
      expect(store.display().map((r) => r.id)).toEqual(['m1'])
    } finally { store.dispose() }
  })
})

it('a legacy row changed under its id rebuilds the rows a viewer shows', async () => {
  fakeServer()
  const store = new JournalStore(INC, true)
  try {
    await store.init([row('old', { text: 'vorher' })])
    const before = store.view().rowsKey
    store.ingestLegacy([row('old', { text: 'vorher' })])
    expect(store.view().rowsKey).toBe(before) // the same content again: nothing to rebuild
    store.ingestLegacy([row('old', { text: 'nachher' })])
    expect(store.view().rowsKey).not.toBe(before)
    expect(store.display().map((r) => r.text)).toEqual(['nachher'])
  } finally { store.dispose() }
})

// A row the server took but whose answer did not carry it (a retry after a lost answer is
// answered «nothing new») left the outbox and was in no pulled row: the Verlauf showed it nowhere
// until a pull answered (owner pick, perf sweep 27.11.2026). The store keeps such a row on
// display – as sent, not as owed – until a pull holds it.
describe('JournalStore – a sent row stays on display until a pull holds it', () => {
  const offline = () => new ApiError(0, 'offline')
  const storedSlot = async () => {
    const read = await idb.idbRead<{ outbox: TimelineEvent[]; sent?: unknown[] }>(`kp-journal-${INC}`)
    return read.ok ? read.value : null
  }
  /** The server takes `a`, its answer is lost; the retry is answered «nothing new»; every pull
   *  fails. Returns the store after the retry. */
  async function lostAnswerThenRetry(server: ReturnType<typeof fakeServer>, over: Partial<TimelineEvent> = {}) {
    apiPost.mockImplementationOnce(async (_p: string, body: { entries: TimelineEvent[] }) => {
      for (const e of body.entries) server.rows.push({ seq: server.rows.length + 1, row: e })
      throw offline()
    })
    const store = new JournalStore(INC, false)
    await store.init([])
    apiGet.mockRejectedValue(offline())
    store.append(row('a', over))
    await settle()
    expect(store.pendingCount).toBe(1)
    await store.flush()
    await settle()
    expect(apiPost).toHaveBeenCalledTimes(2)
    await expect(apiPost.mock.results[1]?.value).resolves.toEqual({ entries: [], latest_seq: server.rows.length })
    return store
  }

  it('a retry answered «nothing new», the pull failed: shown, as sent', async () => {
    const server = fakeServer()
    const store = await lostAnswerThenRetry(server)
    try {
      expect(store.display().map((r) => r.id)).toEqual(['a'])
      expect(store.pendingCount).toBe(0)
      expect(store.unsentRowIds().size).toBe(0)
      expect(store.syncStatus).toBe('synced')
      expect(store.rowShown('a')).toBe(true)
      // kept, not owed: nothing is sent again
      apiPost.mockClear()
      store.append(row('b', { at: '2026-07-02T14:01:00Z' }))
      await settle()
      expect(apiPost.mock.calls.map(([, b]) => (b as { entries: TimelineEvent[] }).entries.map((e) => e.id))).toEqual([['b']])
      expect(server.rows.map((r) => r.row.id)).toEqual(['a', 'b'])
    } finally { store.dispose() }
  })

  it('a POST answered with the row, the pull failed: shown – the answer\'s own rows', async () => {
    fakeServer()
    apiGet.mockRejectedValue(offline())
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      store.append(row('a'))
      await settle()
      expect(store.pendingCount).toBe(0)
      expect(store.display().map((r) => r.id)).toEqual(['a'])
      expect((await storedSlot())?.sent ?? []).toEqual([]) // nothing to keep: the answer held it
    } finally { store.dispose() }
  })

  it('the pull brings the server\'s copy: shown once, the server\'s version, and the kept row goes', async () => {
    const server = fakeServer()
    const store = await lostAnswerThenRetry(server)
    try {
      apiGet.mockResolvedValueOnce({ entries: [{ seq: 1, row: { ...server.rows[0].row, text: 'wie der Server sie hält' } }], latest_seq: 1 })
      expect(await store.pull()).toBe('new')
      await settle()
      expect(store.display().map((r) => [r.id, r.text])).toEqual([['a', 'wie der Server sie hält']])
      await vi.waitFor(async () => expect((await storedSlot())?.sent).toEqual([]))
    } finally { store.dispose() }
  })

  it('survives a restart before the pull: shown, as sent, nothing re-sent', async () => {
    const server = fakeServer()
    const first = await lostAnswerThenRetry(server)
    await vi.waitFor(async () => expect((await storedSlot())?.outbox).toEqual([]))
    first.dispose()
    apiPost.mockClear()
    const restarted = new JournalStore(INC, false)
    try {
      await restarted.init([])
      expect(restarted.display().map((r) => r.id)).toEqual(['a'])
      expect(restarted.unsentRowIds().size).toBe(0)
      expect(restarted.syncStatus).toBe('synced')
      expect(apiPost).not.toHaveBeenCalled()
    } finally { restarted.dispose() }
  })

  it('keeps the store\'s order: a kept row sorts by its written time among the server rows', async () => {
    const server = fakeServer([row('earlier', { at: '2026-07-02T14:00:00Z' }), row('later', { at: '2026-07-02T14:01:00Z' })])
    const store = await lostAnswerThenRetry(server, { at: '2026-07-02T14:00:30Z' })
    try {
      expect(store.display().map((r) => r.id)).toEqual(['later', 'a', 'earlier'])
    } finally { store.dispose() }
  })

  it('a row the server answered for but does not hold goes once a pull has read past it', async () => {
    // the server acknowledges and drops a row only it may write (journal.py · observed_by_server)
    fakeServer()
    apiPost.mockResolvedValue({ entries: [], latest_seq: 0 })
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      apiGet.mockRejectedValueOnce(offline())
      store.append(row('vp-1-scene-x'))
      await settle()
      expect(store.display().map((r) => r.id)).toEqual(['vp-1-scene-x']) // the drain's pull failed
      apiGet.mockResolvedValueOnce({ entries: [], latest_seq: 0 })
      expect(await store.pull()).toBe('none')
      expect(store.display()).toEqual([])
      await vi.waitFor(async () => expect((await storedSlot())?.sent).toEqual([]))
    } finally { store.dispose() }
  })

  it('a kept correction folds before a later one the same answer took: the later wording shows', async () => {
    const server = fakeServer()
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      store.append(row('a'))
      await settle()
      apiGet.mockRejectedValue(offline())
      apiPost.mockImplementationOnce(async (_p: string, body: { entries: TimelineEvent[] }) => {
        for (const e of body.entries) server.rows.push({ seq: server.rows.length + 1, row: e })
        throw offline()
      })
      store.appendPatch('a', { textEdit: 'eins' })
      await settle()
      expect(store.pendingCount).toBe(1)
      store.appendPatch('a', { textEdit: 'zwei' }) // the retry carries both; its answer only «zwei»
      await settle()
      expect(store.pendingCount).toBe(0)
      expect(store.display().map((r) => r.text)).toEqual(['zwei'])
    } finally { store.dispose() }
  })

  it('a promoted tab whose old copy still queues a row the writer has since kept as sent does not owe it', async () => {
    fakeServer()
    apiGet.mockRejectedValue(offline())
    apiPost.mockRejectedValue(offline())
    await idb.idbSet(`kp-journal-${INC}`, { rows: [], latestSeq: 0, outbox: [row('a')] })
    const follower = new JournalStore(INC, true)
    try {
      await follower.init([])
      expect([...follower.unsentRowIds()]).toEqual(['a'])
      // meanwhile the writer's retry was answered «nothing new»
      await idb.idbSet(`kp-journal-${INC}`, { rows: [], latestSeq: 0, outbox: [], sent: [{ row: row('a'), upTo: 1 }] })
      follower.setReadOnly(false)
      await vi.waitFor(() => expect(follower.unsentRowIds().size).toBe(0))
      expect(follower.display().map((r) => r.id)).toEqual(['a'])
      expect(follower.syncStatus).toBe('synced')
      expect(apiPost).not.toHaveBeenCalled()
    } finally { follower.dispose() }
  })

  it('a cache stored before kept rows existed loads unchanged', async () => {
    await idb.idbSet(`kp-journal-${INC}`, { rows: [{ seq: 1, row: row('s') }], latestSeq: 1, outbox: [row('o', { at: '2026-07-02T14:01:00Z' })] })
    apiGet.mockRejectedValue(offline())
    apiPost.mockRejectedValue(offline())
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      expect(store.display().map((r) => r.id)).toEqual(['o', 's'])
      expect([...store.unsentRowIds()]).toEqual(['o'])
      expect(store.syncStatus).toBe('offline')
    } finally { store.dispose() }
  })
})

// Every write used to put the WHOLE Verlauf – cloned twice – on every Meldung, flush answer and
// pulled page: ≈ 20 ms per Kontakt on a phone in a 24 h Einsatz (perf sweep 29.11.2026, J1). The
// server rows now persist in chunks of 128 seqs apart from the slot, and a write puts only the
// chunks that grew.
describe('JournalStore – the server rows persist in chunks', () => {
  // an incident per test: a store an earlier test left running writes into the same spies, and
  // a disposed store hands its unread rows to the next store of its slot (hydrationHandoffs)
  let INC = ''
  let SLOT = ''
  let tests = 0
  /** server rows each of this incident's writes put, per write */
  const rowsPerWrite = (write: { mock: { calls: unknown[][] } }) =>
    write.mock.calls.map(([entries]) => entries as [string, unknown[]][])
      .filter((entries) => entries[entries.length - 1]?.[0] === SLOT)
      .map((entries) => entries.filter(([key]) => key.startsWith('kp-jrows:')).reduce((n, [, part]) => n + part.length, 0))
  // an earlier test may have left the same spy in place, with its calls
  beforeEach(() => {
    vi.restoreAllMocks()
    INC = `inc-chunks-${++tests}`
    SLOT = `kp-journal-${INC}`
  })
  /** fakeServer for this incident alone – a store an earlier test left running is offline here */
  function server(initial: TimelineEvent[] = []) {
    const srv = fakeServer(initial)
    for (const api of [apiGet, apiPost]) {
      const answer = api.getMockImplementation()!
      api.mockImplementation(async (path: string, body?: unknown) => {
        if (!path.includes(INC)) throw new ApiError(0, 'offline')
        return answer(path, body)
      })
    }
    return srv
  }
  const pulledSince = () => apiGet.mock.calls.map(([path]) => String(path))
    .filter((path) => path.includes(INC)).map((path) => Number(/since_seq=(\d+)/.exec(path)?.[1]))

  it('a reload gets every row and the cursor back; a Meldung then writes one chunk, not the Verlauf', async () => {
    const srv = server(Array.from({ length: 300 }, (_, n) => row(`r${n}`)))
    const first = new JournalStore(INC, false)
    await first.init([])
    await settle()
    first.dispose()
    // a build from before the split reads this slot as «no rows, cursor 0» and pulls again
    const slot = await idb.idbGet<Record<string, unknown>>(SLOT)
    expect(slot).toMatchObject({ cursor: 300, chunks: { 0: 127, 1: 128, 2: 45 } })
    expect(slot).not.toHaveProperty('rows')
    expect(slot).not.toHaveProperty('latestSeq')

    apiGet.mockClear()
    const write = vi.spyOn(idb, 'idbSetMany')
    // a pull answers once the writes issued before it have landed – a round trip outlasts a put; a
    // write issued while an earlier one is pending carries that one's chunks again
    const answer = apiGet.getMockImplementation()!
    apiGet.mockImplementation(async (path: string) => {
      await Promise.all(write.mock.results.map((r) => r.value))
      return answer(path)
    })
    const second = new JournalStore(INC, false)
    try {
      await second.init([])
      expect(second.display()).toHaveLength(300)
      expect(pulledSince()).toEqual([300]) // the cursor came back with its rows
      second.append(row('meldung'))
      await vi.waitFor(() => expect(srv.rows).toHaveLength(301))
      await settle(); await settle()
      // the hydration's write and the append (the slot alone), the flush answer (chunk 2 – on
      // main every one of these put all 300 rows), the drain's pull moving the cursor
      expect(rowsPerWrite(write)).toEqual([0, 0, 46, 0])
    } finally { write.mockRestore(); second.dispose() }
  })

  it('a slot from before the split loads as it is and is rewritten split', async () => {
    await idb.idbSet(SLOT, { rows: [{ seq: 1, row: row('s1') }, { seq: 2, row: row('s2') }], latestSeq: 2, outbox: [row('o')] })
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      await settle()
      expect(store.display().map((r) => r.id).sort()).toEqual(['o', 's1', 's2'])
      expect(pulledSince()).toEqual([2])
      expect(await idb.idbGet(SLOT)).toMatchObject({ cursor: 2, chunks: { 0: 2 }, outbox: [expect.objectContaining({ id: 'o' })] })
      expect(await idb.idbGet(`kp-jrows:${SLOT}:0`)).toEqual([{ seq: 1, row: row('s1') }, { seq: 2, row: row('s2') }])
    } finally { store.dispose() }
  })

  // ⚠️ rows the cursor has passed are never pulled again: a cursor without them hid them for good
  it('a chunk shorter than the slot counts keeps its rows, but the Verlauf is pulled from the start', async () => {
    await idb.idbSet(SLOT, { cursor: 3, chunks: { 0: 3 }, outbox: [] })
    await idb.idbSet(`kp-jrows:${SLOT}:0`, [{ seq: 1, row: row('s1') }])
    server([row('s1'), row('s2'), row('s3')])
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      expect(pulledSince()[0]).toBe(0)
      expect(store.display()).toHaveLength(3)
      await settle()
      expect(await idb.idbGet(`kp-jrows:${SLOT}:0`)).toHaveLength(3)
    } finally { store.dispose() }
  })

  it('a chunk that cannot be read is a failed read: nothing is written over the slot', async () => {
    await idb.idbSet(SLOT, { cursor: 1, chunks: { 0: 1 }, outbox: [row('offline-last-session')] })
    await idb.idbSet(`kp-jrows:${SLOT}:0`, [{ seq: 1, row: row('s1') }])
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const realRead = idb.idbRead
    const read = vi.spyOn(idb, 'idbRead').mockImplementation(async (key) =>
      key.startsWith('kp-jrows:') ? { ok: false, error: new Error('io') } : realRead(key))
    const write = vi.spyOn(idb, 'idbSetMany')
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      store.append(row('new'))
      await settle()
      expect(write).not.toHaveBeenCalled()
      expect(store.syncStatus).toBe('storage')
    } finally { read.mockRestore(); write.mockRestore(); store.dispose() }
  })

  it('a write that did not land puts its chunks again with the next one', async () => {
    const srv = server([row('s1')])
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      await settle()
      const write = vi.spyOn(idb, 'idbSetMany').mockResolvedValueOnce(false)
      srv.rows.push({ seq: 2, row: row('s2') })
      await store.pull()
      await settle()
      store.append(row('later'))
      await settle()
      expect(rowsPerWrite(write).slice(0, 2)).toEqual([2, 2])
      write.mockRestore()
    } finally { store.dispose() }
  })

  it('the device login adopts a split pre-owner slot whole and then deletes all of it', async () => {
    server(Array.from({ length: 200 }, (_, n) => row(`r${n}`)))
    const shared = new JournalStore(INC, false) // no identity settled: the pre-owner slot
    await shared.init([])
    await settle()
    shared.dispose()
    expect(await idb.idbGet(`kp-jrows:${SLOT}:1`)).toHaveLength(73)
    apiGet.mockReset()
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    const fu = new JournalStore(INC, false, { key: 'u1:login', adoptsLegacy: true })
    try {
      await fu.init([])
      expect(fu.display()).toHaveLength(200)
      await vi.waitFor(async () => expect(await idb.idbGet(SLOT)).toBeNull())
      expect(await idb.idbGet(`kp-jrows:${SLOT}:0`)).toBeNull()
      expect(await idb.idbGet(`kp-jrows:${SLOT}:1`)).toBeNull()
    } finally { fu.dispose() }
  })

  // the storage faults below are from a review of the split (29.11.2026)
  const offline = () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
  }
  const shownIds = (store: JournalStore) => store.display().map((r) => r.id).sort()

  // ⚠️ the append's write left out the chunks the migration's write had only ISSUED; that one
  // failed, and the slot that landed counted rows no chunk held – offline, the history was gone
  it('a write issued while an earlier one is pending carries its chunks too, so the earlier one may fail', async () => {
    await idb.idbSet(SLOT, { rows: [{ seq: 1, row: row('s1') }, { seq: 2, row: row('s2') }], latestSeq: 2, outbox: [] })
    offline()
    let migrated!: (durable: boolean) => void
    const write = vi.spyOn(idb, 'idbSetMany').mockImplementationOnce(() => new Promise((resolve) => { migrated = resolve }))
    const store = new JournalStore(INC, false)
    try {
      const opening = store.init([])
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1))
      store.append(row('meldung'))
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2))
      migrated(false)
      await opening
    } finally { write.mockRestore(); store.dispose() }
    const reloaded = new JournalStore(INC, false)
    try {
      await reloaded.init([])
      expect(shownIds(reloaded)).toEqual(['meldung', 's1', 's2'])
    } finally { reloaded.dispose() }
  })

  // ⚠️ the append's write, issued after the adoption's, decided the status: the adoption's failure
  // went unseen, and the shared slot – the only copy of its unsent row – was deleted
  it('the device login keeps the shared slot when its own write did not land, whatever came after', async () => {
    await idb.idbSet(SLOT, { rows: [], latestSeq: 0, outbox: [row('unsent-shared')] })
    offline()
    let adopted!: (durable: boolean) => void
    const write = vi.spyOn(idb, 'idbSetMany')
      .mockImplementationOnce(() => new Promise((resolve) => { adopted = resolve }))
      .mockResolvedValueOnce(false)
    const fu = new JournalStore(INC, false, { key: 'u1:login', adoptsLegacy: true })
    try {
      const opening = fu.init([])
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1))
      fu.append(row('meldung'))
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2))
      adopted(false)
      await opening
      await settle()
      expect(await idb.idbGet(SLOT)).toMatchObject({ outbox: [expect.objectContaining({ id: 'unsent-shared' })] })
    } finally { write.mockRestore(); fu.dispose() }
  })

  // ⚠️ a launch without IndexedDB read the chunks there as missing and wrote the slot without
  // them; the fallback slot outranks IndexedDB, so the rows stayed hidden once it was back
  it('chunk references the store could not read survive its write, and the rows return with IndexedDB', async () => {
    const realIdb = globalThis.indexedDB
    const hadStorage = 'localStorage' in globalThis
    const priorStorage = (globalThis as { localStorage?: Storage }).localStorage
    const ls = new Map<string, string>()
    ;(globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (k: string) => ls.get(k) ?? null,
      setItem: (k: string, v: string) => void ls.set(k, String(v)),
      removeItem: (k: string) => void ls.delete(k),
      clear: () => ls.clear(),
      key: (i: number) => [...ls.keys()][i] ?? null,
      get length() { return ls.size },
    }
    try {
      // the chunk in IndexedDB, the slot in the fallback: its last write could not commit there
      await idb.idbSet(`kp-jrows:${SLOT}:0`, [{ seq: 1, row: row('s1') }, { seq: 2, row: row('s2') }])
      ls.set(`kp-idb-fb:${SLOT}`, JSON.stringify({ cursor: 2, chunks: { 0: 2 }, outbox: [] }))
      offline()
      globalThis.indexedDB = { open() { throw new Error('no idb') } } as unknown as IDBFactory
      __resetIdbForTests()
      const blind = new JournalStore(INC, false)
      await blind.init([])
      blind.append(row('meldung'))
      await settle(); await settle()
      blind.dispose()

      globalThis.indexedDB = realIdb
      __resetIdbForTests()
      const back = new JournalStore(INC, false)
      try {
        await back.init([])
        expect(shownIds(back)).toEqual(['meldung', 's1', 's2'])
      } finally { back.dispose() }
    } finally {
      globalThis.indexedDB = realIdb
      if (hadStorage) (globalThis as { localStorage?: Storage }).localStorage = priorStorage
      else delete (globalThis as { localStorage?: Storage }).localStorage
    }
  })

  // a build from before the split rewrites the slot as it knows it, without the chunk references
  it('chunks no slot refers to any more go with the next write that lands – not another identity\'s', async () => {
    const chunk = [{ seq: 1, row: row('s1') }]
    for (const key of [`kp-jrows:${SLOT}:0`, `kp-jrows:${SLOT}:3`, `kp-jrows:${SLOT}:u1:login:0`]) await idb.idbSet(key, chunk)
    await idb.idbSet(SLOT, { rows: chunk, latestSeq: 1, outbox: [row('o')] })
    offline()
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      await vi.waitFor(async () => expect(await idb.idbGet(`kp-jrows:${SLOT}:3`)).toBeNull())
      expect(await idb.idbGet(`kp-jrows:${SLOT}:0`)).toEqual(chunk)
      expect(await idb.idbGet(`kp-jrows:${SLOT}:u1:login:0`)).toEqual(chunk)
    } finally { store.dispose() }
  })
})
