import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setWorkspaceCacheOwner } from './api/workspaceCacheOwner'
import * as idb from './idb'
import { sweepSignedOut } from './signOutSweep'

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
/** An Einsatz the server holds completely. */
const sent = (id: string): Record<string, unknown> => ({
  [`kp-front-ws-${id}`]: { workspace: { a: 1 }, baseRev: 3, dirty: false, owner: 'a', unanswered: undefined, requeuedRefused: [] },
  [`kp-journal-${id}:a:login`]: { rows: [{ seq: 1 }], latestSeq: 1, outbox: [], dead: [], refused: [], sent: [] },
  [`kp-audit-${id}:a:login`]: { pending: [], rejected: [], refused: [], closed: [] },
  [`kp-front-building-${id}`]: { registers: 'on' },
  [`kp-front-building-read:${id}`]: ['x'],
  [`kp-front-objects-${id}`]: [],
})
const station = { 'kp-front-station-objects': [1], 'kp-front-object-o1': { id: 'o1' }, 'kp-front-deployment-config': {}, 'kp-front-ov-1': { visit: 1 } }
const fill = async (values: Record<string, unknown>) => { for (const [k, v] of Object.entries(values)) await idb.idbSet(k, v) }
const keys = async () => { const r = await idb.idbKeys(''); return r.ok ? (r.value ?? []).sort() : [] }

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  idb.__resetIdbForTests()
  setWorkspaceCacheOwner(null)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('after «Abmelden»', () => {
  it('an Einsatz that is all on the server goes, with the lists; station data stays', async () => {
    await fill({ ...sent(ID), ...station, 'kp-front-incidents': [1], 'kp-front-roster': [1] })
    await sweepSignedOut()
    expect(await keys()).toEqual(Object.keys(station).sort())
  })

  // each of these is the only copy of somebody's work
  it.each<[string, Record<string, unknown>]>([
    ['Lage edits', { [`kp-front-ws-${ID}`]: { dirty: true } }],
    ['a save without an answer', { [`kp-front-ws-${ID}`]: { dirty: false, unanswered: { rev: 1, sent: [{}] } } }],
    ['work parked for another account', { [`kp-front-ws-${ID}::b`]: { dirty: true } }],
    ['a save a closed Einsatz refused', { [`kp-front-ws-${ID}::__refused__`]: [{}] }],
    ['a Verlauf row of another account', { [`kp-journal-${ID}:b:login`]: { rows: [], latestSeq: 0, outbox: [{ id: 'r' }] } }],
    ['a rejected row', { [`kp-journal-${ID}:a:login`]: { rows: [], latestSeq: 0, outbox: [], dead: [{ id: 'r' }] } }],
    ['a row a closed Einsatz refused', { [`kp-journal-${ID}`]: { rows: [], latestSeq: 0, outbox: [], refused: [{ id: 'r' }] } }],
    ['an audit event', { [`kp-audit-${ID}:a:login`]: { pending: [{ client_id: 'e' }], rejected: [] } }],
    ['a picture in the queue', { [`kp-front-mediaq-${ID}`]: [{ id: 'm' }] }],
    ['the bytes of a picture', { [`kp-front-mediab-${ID}/m/1`]: { bytes: 1 } }],
    ['an Einsatz made offline', { 'kp-front-create-a': [{ meta: { id: ID }, body: {} }] }],
  ])('%s keeps every copy of its Einsatz, and only of that one', async (_what, waiting) => {
    const kept = { ...sent(ID), ...waiting }
    await fill({ ...sent(OTHER), ...kept })
    await sweepSignedOut()
    expect(await keys()).toEqual(Object.keys(kept).sort())
    for (const [k, v] of Object.entries(kept)) expect(await idb.idbGet(k)).toEqual(v)
  })

  it('work that lands between the look and the delete stays', async () => {
    const key = `kp-front-ws-${ID}`
    await fill(sent(ID))
    const update = idb.idbUpdate
    vi.spyOn(idb, 'idbUpdate').mockImplementation(async (k, change) => {
      if (k === key) await idb.idbSet(key, { dirty: true, workspace: { late: 1 } })
      return update(k, change)
    })
    await sweepSignedOut()
    expect(await idb.idbGet(key)).toEqual({ dirty: true, workspace: { late: 1 } })
  })

  it('a copy that cannot be read counts as waiting', async () => {
    await fill(sent(ID))
    const read = idb.idbRead
    vi.spyOn(idb, 'idbRead').mockImplementation(async (k) => k.startsWith('kp-journal') ? { ok: false, error: new Error('x') } : read(k))
    await sweepSignedOut()
    expect(await keys()).toEqual(Object.keys(sent(ID)).sort())
  })

  it('an Einsatz another tab holds stays', async () => {
    await fill(sent(ID))
    vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new DOMException('x', 'TimeoutError')) } })
    await sweepSignedOut()
    expect(await keys()).toEqual(Object.keys(sent(ID)).sort())
  })

  it('deletes nothing once the next person is signed in', async () => {
    const all = { ...sent(ID), 'kp-front-incidents': [1] }
    await fill(all)
    vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, run: () => unknown) => { setWorkspaceCacheOwner('b'); return run() } } })
    await sweepSignedOut()
    expect(await keys()).toEqual(Object.keys(all).sort())
  })
})
