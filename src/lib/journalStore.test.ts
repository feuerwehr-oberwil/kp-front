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

// the opening cover waits for it (lib/bootCover): lifted earlier, «n offen» landed on the bar late
describe('JournalStore — loaded', () => {
  it.each([
    ['answers with nothing', () => apiGet.mockResolvedValue({ entries: [], latest_seq: 0 })],
    ['fails', () => apiGet.mockRejectedValue(new ApiError(0, 'offline'))],
  ])('says so once the first pull %s', async (_how, answer) => {
    answer()
    const store = new JournalStore(INC, false)
    const seen: boolean[] = []
    store.onChange = () => { seen.push(store.view().loaded) }
    try {
      expect(store.view().loaded).toBe(false)
      await store.init([])
      await vi.waitFor(() => expect(store.view().loaded).toBe(true))
      expect(seen[seen.length - 1]).toBe(true) // …and told whoever waits
    } finally { store.dispose() }
  })

  it.each([
    ['rows the server sent', { rows: [{ seq: 1, row: row('held') }], latestSeq: 1, outbox: [] }],
    ['only a row it has not delivered', { rows: [], latestSeq: 0, outbox: [row('mine')] }],
  ])('a device that holds %s says so while the pull still hangs', async (_what, cached) => {
    await idb.idbSet(`kp-journal-${INC}`, cached)
    apiGet.mockReturnValue(new Promise(() => {}))
    const store = new JournalStore(INC, false)
    try {
      void store.init([])
      await vi.waitFor(() => expect(store.view().loaded).toBe(true))
    } finally { store.dispose() }
  })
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
    const write = vi.spyOn(idb, 'idbSet')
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

  it('calls a row stored only once this device or the server holds it', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const write = vi.spyOn(idb, 'idbSet').mockResolvedValue(false)
    const store = new JournalStore(INC, false)
    try {
      await store.init([])
      store.append(row('shared'))
      expect(await store.stored('shared')).toBe(false)
      expect(await store.stored('unknown')).toBe(false)
      write.mockResolvedValue(true)
      store.append(row('later'))
      expect(await store.stored('shared')).toBe(true)
      write.mockResolvedValue(false) // refused again, but the server takes it
      fakeServer()
      await store.retry()
      expect(await store.stored('shared')).toBe(true)
    } finally { write.mockRestore(); store.dispose() }
  })

  it('reports refused journal storage and preserves a recoverable copy until retry succeeds', async () => {
    apiGet.mockRejectedValue(new ApiError(0, 'offline'))
    apiPost.mockRejectedValue(new ApiError(0, 'offline'))
    const write = vi.spyOn(idb, 'idbSet').mockResolvedValue(false)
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

  it('a refused row stays «error» while another row is being written', async () => {
    apiGet.mockResolvedValue({ entries: [], latest_seq: 0 })
    apiPost.mockRejectedValue(new ApiError(422, 'refused'))
    const store = new JournalStore(INC, false)
    await store.init([])
    store.append(row('rejected'))
    await vi.waitFor(() => expect(store.syncStatus).toBe('error'))
    store.append(row('next')) // its local write is owed from here on
    expect(store.syncStatus).toBe('error')
    store.dispose()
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

  // a quick photo's row waits for its thumbnail; the Einsatz can be left in that second
  it('a row that arrives after its Einsatz was left is kept and sent when the Einsatz opens again', async () => {
    const server = fakeServer()
    const left = new JournalStore(INC, false)
    await left.init([])
    left.append(row('before'))
    await left.flush()
    left.dispose()
    left.append(row('photo', { photoUrls: ['blob:p1'] }))
    await vi.waitFor(async () => expect(await persistedPendingRows([INC])).toBe(1))

    const again = new JournalStore(INC, false)
    await again.init([])
    expect(again.display().map((r) => r.id).sort()).toEqual(['before', 'photo'])
    expect(server.rows.map((r) => r.row.id)).toEqual(['before', 'photo'])
    again.dispose()
  })

  it('a late row goes to the store that has the same Einsatz open again', async () => {
    const server = fakeServer()
    const left = new JournalStore(INC, false)
    await left.init([])
    left.dispose()
    const again = new JournalStore(INC, false)
    const opening = again.init([])
    left.append(row('while-opening'))
    await opening
    left.append(row('once-open'))
    await again.flush()
    expect(server.rows.map((r) => r.row.id)).toEqual(['while-opening', 'once-open'])
    again.dispose()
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
    const realWrite = idb.idbSet
    const write = vi.spyOn(idb, 'idbSet').mockImplementationOnce(async (key, value) => {
      const writing = realWrite(key, value)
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

  it('a row the server could not store goes through with the rows behind it once the server drops the character', async () => {
    fakeServer()
    apiPost.mockRejectedValue(new ApiError(500, 'Interner Fehler'))
    const before = new JournalStore(INC, false)
    await before.init([])
    before.append(row('unstorable', { text: 'Rauch\0 im \ud83dKeller' }))
    before.append(row('behind'))
    await before.flush()
    expect(before.pendingCount).toBe(2)
    await vi.waitFor(async () => expect(await persistedPendingRows([INC])).toBe(2))
    before.dispose()
    // the app is opened again after the update of the server, which answers with the row it stored
    const server = fakeServer()
    const store = apiPost.getMockImplementation()!
    apiPost.mockImplementation((path: string, body: { entries: TimelineEvent[] }) =>
      store(path, { entries: body.entries.map((e) => ({ ...e, text: e.text.replace(/\0|\p{Surrogate}/gu, '') })) }))
    const after = new JournalStore(INC, false)
    await after.init([])
    await after.flush()
    expect(after.pendingCount).toBe(0)
    expect(server.rows.map((r) => r.row.id)).toEqual(['unstorable', 'behind'])
    expect(after.display().map((r) => r.text)).toEqual(['Zeile behind', 'Rauch im Keller']) // newest first, the server's text
    after.dispose()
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

  it('keeps same-named files distinct and publishes only their server links', async () => {
    fakeServer()
    const store = new JournalStore(INC, false)
    await store.init([])
    const file = (url: string) => ({ url, name: 'plan.pdf' })
    store.append(row('a', { files: [file('blob:a'), file('blob:b')] }))
    store.swapFile('a', 'blob:b', '/api/media/b', 'plan.pdf', { slot: 1 })
    expect(store.display()[0].files).toEqual([file('blob:a'), file('/api/media/b')])
    store.swapFile('a', 'blob:a', '/api/media/a', 'plan.pdf', { slot: 0 })
    expect(store.display()[0].files).toEqual([file('/api/media/a'), file('/api/media/b')])
    await store.flush()
    expect(JSON.stringify(apiPost.mock.calls)).not.toContain('blob:')
    store.dispose()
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

  it('an own row under a held pull is read once, by that pull; without one it is asked for', async () => {
    const server = fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    const plain = apiGet.getMockImplementation()!
    let wake = () => {}
    apiGet.mockImplementation(async (path: string) => {
      if (path.includes('wait=1')) await new Promise<void>((resolve) => { wake = resolve })
      return plain(path)
    })
    apiGet.mockClear()

    const held = s.pull({ wait: true })
    s.append(row('a'))
    await settle()
    expect(server.rows.map((r) => r.row.id)).toEqual(['a'])
    wake() // the append answers it (backend · notify_after_commit)
    expect(await held).toBe('new')
    expect(apiGet).toHaveBeenCalledTimes(1)
    expect(s.display().map((r) => r.id)).toEqual(['a'])

    // no pull is held (a hidden tab, a loop that eases off): the store asks by itself, as before
    s.append(row('b'))
    await settle()
    expect(apiGet).toHaveBeenCalledTimes(2)

    // …and one that failed is not held any more
    apiGet.mockRejectedValueOnce(new ApiError(0, 'offline'))
    expect(await s.pull({ wait: true })).toBe('failed')
    s.append(row('c'))
    await settle()
    expect(apiGet).toHaveBeenCalledTimes(4)
  })

  it('a row the server acknowledges and does not store is gone at once, under a held pull too', async () => {
    fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    const plain = apiGet.getMockImplementation()!
    // nothing was stored, so nothing wakes the held pull
    apiGet.mockImplementation((path: string) => (path.includes('wait=1') ? new Promise(() => {}) : plain(path)))
    void s.pull({ wait: true })
    apiPost.mockResolvedValue({ entries: [], latest_seq: 0 }) // backend journal · observed_by_server
    s.append(row('vp-1-scene-x'))
    await settle()
    await settle()
    expect(s.display()).toEqual([])
  })

  it('another device\'s row that woke nobody is read as soon as an own answer shows the gap', async () => {
    const server = fakeServer()
    const s = new JournalStore(INC, false)
    await s.init([])
    const plain = apiGet.getMockImplementation()!
    // the pull is held by a server process the rows below do not go to (a deploy: two overlap)
    apiGet.mockImplementation((path: string) => (path.includes('wait=1') ? new Promise(() => {}) : plain(path)))
    void s.pull({ wait: true })
    server.rows.push({ seq: 1, row: row('von einem anderen Gerät') })
    s.append(row('eigene'))
    await settle()
    await settle()
    expect(s.display().map((r) => r.id).sort()).toEqual(['eigene', 'von einem anderen Gerät'])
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
    const write = vi.spyOn(idb, 'idbSet')
    try {
      for (let n = 0; n < 50; n++) store.append(row(`burst-${n}`))
      expect(write).not.toHaveBeenCalled() // taken at the end of the task, not per row
      await settle()
      expect(write).toHaveBeenCalledTimes(1)
      const snapshot = write.mock.calls[0][1] as { outbox: TimelineEvent[] }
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
    const write = vi.spyOn(idb, 'idbSet').mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve }))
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
    const write = vi.spyOn(idb, 'idbSet').mockResolvedValue(true)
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
  const storedCursor = async () => { const read = await idb.idbRead<{ latestSeq: number }>(`kp-journal-${INC}`); return read.ok ? read.value?.latestSeq : undefined }
  it('writes and announces nothing when it changes nothing', async () => {
    fakeServer([row('a')])
    const store = new JournalStore(INC, false)
    const write = vi.spyOn(idb, 'idbSet')
    try {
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
    } finally { write.mockRestore(); store.dispose() }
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
