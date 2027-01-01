import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// «Unterirdische Bauten» on the device (review round 4): the region's set is kept like the
// catalogue, asked with the set the device holds, and never shown to a session that was refused.

const { apiGet, ApiError } = vi.hoisted(() => {
  class ApiError extends Error {
    status: number
    detail: string
    constructor(status: number, detail: string) { super(detail); this.status = status; this.detail = detail }
  }
  return { apiGet: vi.fn(), ApiError }
})
vi.mock('../api', () => ({
  apiGet,
  ApiError,
  isUnverifiable: (e: unknown) => e instanceof ApiError && [0, 502, 503, 504].includes(e.status),
  isDenial: (e: unknown) => e instanceof ApiError && [401, 403].includes(e.status),
}))

import { __resetIdbForTests, idbRead } from '../idb'
import { COMPACT_REFERENCE as fixture } from '../../test/compactReference'
import { loadHouses, loadStationObjects, loadUnderground, outlineRings, storedStationObjects, type UndergroundSet } from './stationReference'

const sq = (lng: number, lat: number) => [[lng, lat], [lng + 0.001, lat], [lng + 0.001, lat + 0.001], [lng, lat + 0.001], [lng, lat]]
const SET: UndergroundSet = { fetchedAt: '2026-10-17T03:00:00+00:00', count: 2, geometry: { type: 'MultiPolygon', coordinates: [[sq(7.5, 47.5)], [sq(7.6, 47.6)]] } }
const answer = (over: Record<string, unknown> = {}) => ({ enabled: true, ...SET, ...over })
// the device copy is written and dropped fire-and-forget: wait until the store says so
const held = (key: string) => vi.waitFor(async () => { const r = await idbRead(key); expect(r.ok && r.value != null).toBe(true) })
const dropped = (key: string) => vi.waitFor(async () => { const r = await idbRead(key); expect(r.ok && r.value != null).toBe(false) })
const UG = 'kp-front-station-underground'

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  __resetIdbForTests()
  apiGet.mockReset()
})

describe('loadUnderground', () => {
  it('keeps the set on the device and asks with it next time', async () => {
    apiGet.mockResolvedValueOnce(answer())
    expect((await loadUnderground())?.count).toBe(2)
    expect(apiGet).toHaveBeenLastCalledWith('/api/reference/underground?form=c1')
    await held(UG)
    apiGet.mockResolvedValueOnce({ enabled: true, fetchedAt: SET.fetchedAt, count: 2, unchanged: true })
    expect(await loadUnderground()).toEqual(SET)
    expect(apiGet).toHaveBeenLastCalledWith(`/api/reference/underground?form=c1&have=${encodeURIComponent(SET.fetchedAt)}`)
  })

  it('offline: the device copy; never loaded: nothing', async () => {
    apiGet.mockRejectedValueOnce(new ApiError(0, 'offline'))
    expect(await loadUnderground()).toBeNull()
    apiGet.mockResolvedValueOnce(answer())
    await loadUnderground()
    await held(UG)
    apiGet.mockRejectedValueOnce(new ApiError(503, 'down'))
    expect(await loadUnderground()).toEqual(SET)
  })

  it('a refusal throws instead of showing the copy, and «switched off» forgets it', async () => {
    apiGet.mockResolvedValueOnce(answer())
    await loadUnderground()
    await held(UG)
    apiGet.mockRejectedValueOnce(new ApiError(403, 'link'))
    await expect(loadUnderground()).rejects.toBeInstanceOf(ApiError)
    apiGet.mockResolvedValueOnce({ enabled: false })
    expect(await loadUnderground()).toBeNull()
    await dropped(UG)
  })

  it('not asked by the server yet: nothing to draw', async () => {
    apiGet.mockResolvedValueOnce({ enabled: true, fetchedAt: null, count: 0 })
    expect(await loadUnderground()).toBeNull()
  })
})

describe('loadHouses', () => {
  it('is the same kind of set, asked at its own route and kept under its own key', async () => {
    apiGet.mockResolvedValueOnce(answer())
    expect((await loadHouses())?.count).toBe(2)
    expect(apiGet).toHaveBeenLastCalledWith('/api/reference/houses?form=c1')
    await held('kp-front-station-houses')
    const kept = await idbRead('kp-front-station-houses')
    expect(kept.ok && kept.value).toEqual(SET)
    const other = await idbRead(UG)
    expect(other.ok && other.value).toBeFalsy()
  })
})

describe('the copy on the device', () => {
  const OBJECT = { id: 'a', name: 'Schulhaus', kind: 'objekt', plans: [], footprint: null, underground: null }
  const CATALOGUE = { generatedAt: '2026-12-25T01:00:00Z', digest: 'd1', objects: [OBJECT] }
  /** a request nobody has answered yet */
  const asked = () => { let answer!: (v: unknown) => void, refuse!: (e: unknown) => void; apiGet.mockImplementationOnce(() => new Promise((res, rej) => { answer = res; refuse = rej })); return { answer: (v: unknown) => answer(v), refuse: (e: unknown) => refuse(e) } }

  it('is handed over before the server has answered; unchanged, the answer is that very set', async () => {
    apiGet.mockResolvedValueOnce(answer())
    await loadHouses()
    await held('kp-front-station-houses')
    const server = asked(), onHeld = vi.fn()
    const loaded = loadHouses(onHeld)
    await vi.waitFor(() => expect(onHeld).toHaveBeenCalledExactlyOnceWith(SET))
    server.answer({ enabled: true, fetchedAt: SET.fetchedAt, unchanged: true })
    expect(await loaded).toBe(onHeld.mock.calls[0][0])
  })

  it('of the catalogue likewise, and a refusal still throws', async () => {
    apiGet.mockResolvedValueOnce(CATALOGUE)
    await loadStationObjects()
    await held('kp-front-station-objects')
    const server = asked(), onHeld = vi.fn()
    const loaded = loadStationObjects(onHeld)
    await vi.waitFor(() => expect(onHeld).toHaveBeenCalledExactlyOnceWith(CATALOGUE))
    server.refuse(new ApiError(403, 'link'))
    await expect(loaded).rejects.toBeInstanceOf(ApiError)
  })

  it('is not handed over by a device that has none', async () => {
    apiGet.mockResolvedValueOnce(answer()).mockResolvedValueOnce(CATALOGUE)
    const onHeld = vi.fn()
    await loadHouses(onHeld); await loadStationObjects(onHeld)
    expect(onHeld).not.toHaveBeenCalled()
  })
})

describe('the outlines in columns', () => {
  const { plain, compact } = fixture.geometry

  it('a set is read back to what it is, and kept like that', async () => {
    apiGet.mockResolvedValueOnce(answer({ geometry: compact }))
    expect(await loadUnderground()).toEqual({ ...SET, geometry: plain })
    await held(UG)
    apiGet.mockRejectedValueOnce(new ApiError(0, 'offline'))
    expect(await loadUnderground()).toEqual({ ...SET, geometry: plain })
  })

  it('the catalogue likewise, and an unchanged one only brings the new time', async () => {
    const object = { id: 'a', name: 'Schulhaus', kind: 'objekt', plans: [], underground: null }
    apiGet.mockResolvedValueOnce({ generatedAt: '2026-12-25T01:00:00Z', digest: 'd1', objects: [{ ...object, footprint: compact }] })
    const first = await loadStationObjects()
    expect(apiGet).toHaveBeenLastCalledWith('/api/reference/objects?form=c1')
    expect(first.value.objects).toEqual([{ ...object, footprint: plain }])
    await held('kp-front-station-objects')

    apiGet.mockResolvedValueOnce({ generatedAt: '2026-12-25T02:00:00Z', digest: 'd1', unchanged: true })
    const again = await loadStationObjects()
    expect(apiGet).toHaveBeenLastCalledWith('/api/reference/objects?form=c1&have=d1')
    expect(again).toEqual({ source: 'network', value: { ...first.value, generatedAt: '2026-12-25T02:00:00Z' } })
    await vi.waitFor(async () => expect((await storedStationObjects())?.generatedAt).toBe('2026-12-25T02:00:00Z'))
    expect((await storedStationObjects())?.objects).toEqual(first.value.objects)
  })
})

describe('outlineRings', () => {
  it('hands the map open rings, one per building', () => {
    const rings = outlineRings(SET)
    expect(rings).toHaveLength(2)
    expect(rings[0]).toEqual([[7.5, 47.5], [7.501, 47.5], [7.501, 47.501], [7.5, 47.501]])
    expect(outlineRings(null)).toEqual([])
  })
})
