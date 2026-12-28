// @vitest-environment jsdom
// A Beilage retires the offline queues only for an exact acknowledgement and an unchanged copy.
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, expect, it, vi } from 'vitest'
import * as idb from '../idb'
import { __resetIdbForTests, idbGet, idbSet } from '../idb'
import { journalSlot } from '../journalSlots'
import { holdCapture } from '../tabLock'
import { attachOriginal, createOrKeep, flushCreates, heldCreates, localIncidentList, publishSeparately, setCreateOwner } from './localIncidents'

const owner = 'editor'
const at = '2026-12-21T14:06:00Z'
const row = { id: 'r1', t: '15:06', at, icon: 'note', text: 'Wasserbezug' }
const journal = { rows: [], outbox: [row, { ...row, id: 'r2', patchOf: 'r1', text: '', textEdit: 'Hydrant 12' }], latestSeq: 0 }
const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()

async function held() {
  __resetIdbForTests()
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', fetch)
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  setCreateOwner(owner)
  const { id } = await createOrKeep({ title: 'Brand', started_at: at })
  const slot = journalSlot(id, owner + ':login')
  await idbSet(slot, journal)
  online.mockReturnValue(true)
  const matches = ['m1', 'm2'].map(id => ({ id, title: 'Alarm', started_at: at }))
  fetch.mockResolvedValueOnce(Response.json({ detail: { code: 'possible_duplicate', matches } }, { status: 409 }))
  await flushCreates()
  fetch.mockClear()
  return { id, slot, ack: () => Response.json({ source_id: id, incident_id: 'm1' }) }
}

afterEach(() => {
  setCreateOwner(null)
  fetch.mockReset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('sends the original and its corrected display to just the chosen target, across a lost reply and restart', async () => {
  const { id, slot, ack } = await held()
  const audit = 'kp-audit-' + id + ':' + owner + ':login'
  const someoneElse = journalSlot(id, 'other:login')
  const workspace = 'kp-front-ws-' + id
  await idbSet(someoneElse, { outbox: [{ ...row, text: 'privat' }] })
  await idbSet(audit, { pending: [{ client_id: 'op1' }], rejected: [] })
  await idbSet(workspace, { owner, dirty: true, workspace: { trupps: [], drawings: [] } })
  expect(await attachOriginal(id, 'unrelated')).toBe('refused')
  fetch.mockRejectedValueOnce(new TypeError('network'))
  expect(await attachOriginal(id, 'm1')).toBe('retry')
  expect(await idbGet(slot)).toEqual(journal)
  setCreateOwner(null)
  setCreateOwner(owner)
  expect(await localIncidentList()).toEqual([])
  expect(heldCreates()[0].attachingTo).toBe('m1')
  expect(await publishSeparately(id)).toBe('refused')
  expect(await attachOriginal(id, 'm2')).toBe('refused')
  await flushCreates()
  expect(fetch).toHaveBeenCalledTimes(1)
  fetch.mockResolvedValueOnce(ack())
  expect(await attachOriginal(id, 'm1')).toBe('attached')
  const payloads = fetch.mock.calls.map(([url, init]) => {
    expect(url).toBe('/api/incidents/m1/offline-attachment')
    expect(init.body).toBeInstanceOf(FormData)
    return JSON.parse(String((init.body as FormData).get('payload')))
  })
  expect(payloads[0]).toMatchObject({ owner, source: { id }, journal: journal.outbox,
    lines: [{ id: 'r1', text: 'Hydrant 12' }], workspace: { trupps: [] }, audit: { pending: [{ client_id: 'op1' }] } })
  expect(JSON.stringify(payloads[0])).not.toContain('privat')
  expect(payloads[0]).toEqual(payloads[1])
  expect(heldCreates()).toEqual([])
  for (const key of [slot, audit, workspace]) expect(await idbGet(key)).toBeNull()
  expect(await idbGet(someoneElse)).toBeTruthy()
})

it('restores the held draft with fresh matches when a retry finds the target closed', async () => {
  const { id, slot } = await held()
  fetch.mockRejectedValueOnce(new TypeError('network'))
  expect(await attachOriginal(id, 'm1')).toBe('retry')
  fetch.mockResolvedValueOnce(Response.json({ detail: 'Forbidden' }, { status: 403 }))
  expect(await attachOriginal(id, 'm1')).toBe('retry')
  expect(await localIncidentList()).toEqual([])
  const matches = [{ id: 'm3', title: 'Nachalarm', started_at: at }]
  fetch.mockResolvedValueOnce(Response.json({ detail: { code: 'stale_match', matches } }, { status: 409 }))
  expect(await attachOriginal(id, 'm1')).toBe('refused')
  setCreateOwner(null)
  setCreateOwner(owner)
  expect((await localIncidentList())[0].id).toBe(id)
  expect(await idbGet(slot)).toEqual(journal)
  expect(heldCreates()[0].matches).toEqual(matches)
  expect(await attachOriginal(id, 'm1')).toBe('refused')
  await flushCreates()
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('keeps an oversized record editable without starting an upload that cannot fit', async () => {
  const { id, slot } = await held()
  // The server limits the UTF-8 form field, not the number of characters.
  await idbSet('kp-front-ws-' + id, { owner, workspace: { note: 'ä'.repeat(8 * 1024 * 1024) } })
  expect(await attachOriginal(id, 'm1')).toBe('refused')
  expect(fetch).not.toHaveBeenCalled()
  expect((await localIncidentList())[0].id).toBe(id)
  expect(await idbGet(slot)).toEqual(journal)
})

it.each([413, 500])('restores the original only after the server confirms the %i refusal for this pair', async status => {
  const { id, slot } = await held()
  fetch.mockRejectedValueOnce(new TypeError('lost reply'))
  expect(await attachOriginal(id, 'm1')).toBe('retry')
  const detail = { code: 'offline_not_filed', source_id: id, incident_id: 'm1' }
  for (const other of ['proxy', { ...detail, source_id: 'different' }, { ...detail, incident_id: 'm2' }]) {
    fetch.mockResolvedValueOnce(Response.json({ detail: other }, { status }))
    expect(await attachOriginal(id, 'm1')).toBe('retry')
    expect(await localIncidentList()).toEqual([])
  }
  fetch.mockResolvedValueOnce(Response.json({ detail }, { status }))
  expect(await attachOriginal(id, 'm1')).toBe('refused')
  setCreateOwner(null)
  setCreateOwner(owner)
  expect((await localIncidentList())[0].id).toBe(id)
  expect(await idbGet(slot)).toEqual(journal)
  expect(heldCreates()[0].matches.map(m => m.id)).toEqual(['m1', 'm2'])
})

it('keeps the draft editable while still offline and ignores a late reply after sign-out', async () => {
  const { id, slot, ack } = await held()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  expect(await attachOriginal(id, 'm1')).toBe('offline')
  expect((await localIncidentList())[0].id).toBe(id)
  expect(fetch).not.toHaveBeenCalled()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fetch.mockImplementationOnce(async () => {
    setCreateOwner('someone-else')
    return ack()
  })
  expect(await attachOriginal(id, 'm1')).not.toBe('attached')
  expect(await localIncidentList()).toEqual([])
  setCreateOwner(owner)
  await localIncidentList()
  expect(heldCreates()[0].attachingTo).toBe('m1')
  expect(await idbGet(slot)).toEqual(journal)
})

it('reads the original only after every capture under way has reached its queue', async () => {
  const { id, slot, ack } = await held()
  const running = new Map<string, Promise<unknown>>()
  const request = async (name: string, opts: LockOptions, work: (lock: object) => unknown) => {
    if (opts.mode !== 'shared') await running.get(name)
    const job = Promise.resolve(work({}))
    if (opts.mode === 'shared') running.set(name, job)
    return job
  }
  vi.stubGlobal('navigator', { onLine: true, locks: { request } })
  // the operator left the Einsatz while a photo was still being made smaller. A journal row stands
  // in for the photo: this fake IndexedDB keeps no Blob.
  const late = { ...journal, outbox: [...journal.outbox, { ...row, id: 'late', text: 'Foto' }] }
  void holdCapture(id, async () => {
    await new Promise(done => setTimeout(done, 50))
    await idbSet(slot, late)
  })
  fetch.mockResolvedValueOnce(ack())
  expect(await attachOriginal(id, 'm1')).toBe('attached')
  const sent = JSON.parse(String((fetch.mock.calls[0][1].body as FormData).get('payload')))
  expect(sent.journal).toEqual(late.outbox)
})

it('leaves every slot intact when a writer lands during the upload', async () => {
  const { id, slot, ack } = await held()
  const changed = { ...journal, outbox: [...journal.outbox, { ...row, id: 'later' }] }
  fetch.mockImplementationOnce(async () => {
    await idbSet(slot, changed)
    return ack()
  })
  expect(await attachOriginal(id, 'm1')).not.toBe('attached')
  expect(await idbGet(slot)).toEqual(changed)
  expect(heldCreates()).toHaveLength(1)
})

it('keeps the original editable on a stale match and never accepts an acknowledgement for another Einsatz', async () => {
  const { id, slot } = await held()
  fetch.mockResolvedValueOnce(Response.json({ detail: 'closed' }, { status: 409 }))
  expect(await attachOriginal(id, 'm1')).toBe('refused')
  expect((await localIncidentList())[0].id).toBe(id)
  fetch.mockResolvedValueOnce(Response.json({ source_id: id, incident_id: 'm2' }))
  expect(await attachOriginal(id, 'm1')).toBe('retry')
  expect(await idbGet(slot)).toEqual(journal)
})

it('sends the photos the queue names and deletes their bytes with it', async () => {
  const { id, ack } = await held()
  const [queue, bytes] = ['kp-front-mediaq-' + id, `kp-front-mediab-${id}/r1:photo/mq1`]
  await idbSet(queue, [{ id: 'r1:photo', incidentId: id, owner: owner + ':login', rowId: 'r1', kind: 'photo', filename: 'keller.jpg', createdAt: at, attempts: 0, status: 'pending', rev: 'mq1' }])
  await idbSet(bytes, new Blob(['Keller']))
  // jsdom's Blob does not survive this fake IndexedDB
  const read = idb.idbRead
  vi.spyOn(idb, 'idbRead').mockImplementation(async <T,>(key: string) => key === bytes ? { ok: true, value: new Blob(['Keller']) as T } : read<T>(key))
  fetch.mockResolvedValueOnce(ack())
  expect(await attachOriginal(id, 'm1')).toBe('attached')
  const files = (fetch.mock.calls[0][1].body as FormData).getAll('files') as File[]
  expect(files.map(f => [f.name, f.size])).toEqual([['keller.jpg', 6]])
  expect((await idb.idbKeys('kp-front-media'))).toEqual({ ok: true, value: [] })
})

it('blocks an unreadable photo, another owner’s workspace and a second editing tab before sending', async () => {
  const { id } = await held()
  const media = 'kp-front-mediaq-' + id
  await idbSet(media, [{ incidentId: id, owner: owner + ':login', kind: 'photo', rowId: 'r1', blob: null }])
  expect(await attachOriginal(id, 'm1')).toBe('storage')
  await idbSet(media, [])
  await idbSet('kp-front-ws-' + id, { owner: 'other', workspace: {} })
  expect(await attachOriginal(id, 'm1')).toBe('storage')
  vi.stubGlobal('navigator', { onLine: true, locks: { request: (_: string, _opts: unknown, cb: (lock: null) => void) => cb(null) } })
  expect(await attachOriginal(id, 'm1')).toBe('locked')
  expect(fetch).not.toHaveBeenCalled()
})
