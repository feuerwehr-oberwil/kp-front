// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, apiGet } from '../api'
import { noteAnswered, noteUnreached } from '../connectivity'
import { idbDel } from '../idb'
import { ADDRESSES_CACHE, storedAddresses } from './stationAddresses'
import { BUILDINGS_CACHE, storedBuildings } from './stationBuildings'
import { useRegisterWarmup, warmRegisters } from './stationRegisterWarmup'

vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), apiGet: vi.fn() }))

/** the server did not answer, and now it does – no `online` event comes for that */
const recover = () => { noteUnreached(); noteAnswered() }
const asked = () => vi.mocked(apiGet).mock.calls.map(([url]) => url)
const both = ['/api/reference/addresses?form=c1', '/api/reference/gwr?form=c1']
const isGwr = (url: string) => url.startsWith('/api/reference/gwr')
const answers = async (url: string) => (isGwr(url)
  ? { generatedAt: 'today', plantsAt: null, maxDistance: 60, rows: {} }
  : { generatedAt: 'today', rows: [] })

let now = Date.parse('2026-12-24T12:00:00Z')
beforeEach(() => {
  now += 3 * 86_400_000 // each test starts with lists that are out of date
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.mocked(apiGet).mockReset().mockImplementation(answers)
})
afterEach(() => { vi.restoreAllMocks() })

it('stores both lists at session start and asks again a day later, not at every start or gap', async () => {
  const { rerender, unmount } = renderHook((account: string | null) => useRegisterWarmup(account), { initialProps: null as string | null })
  try {
    await settle()
    expect(asked()).toEqual([])
    rerender('account')
    await warmRegisters()
    expect(asked()).toEqual(both)
    await vi.waitFor(async () => expect([await storedAddresses(), await storedBuildings()]).not.toContain(null))

    recover()
    await warmRegisters()
    expect(asked()).toEqual(both)

    now += 25 * 3_600_000
    recover()
    await warmRegisters()
    expect(asked()).toEqual([...both, ...both])
  } finally { unmount() }
  now += 25 * 3_600_000
  recover()
  await settle()
  expect(asked()).toHaveLength(4)
})

it('asks again for the one list that did not come or left the device', async () => {
  vi.mocked(apiGet).mockImplementation(async url => { if (isGwr(url)) throw new Error('no answer'); return answers(url) })
  await warmRegisters()
  vi.mocked(apiGet).mockImplementation(answers)
  await warmRegisters()
  expect(asked()).toEqual([...both, both[1]])
  await idbDel(ADDRESSES_CACHE)
  now += 2 * 3_600_000
  await warmRegisters()
  expect(asked().slice(3)).toEqual([both[0]])
})

// a station without GPS answers 503 for the positions, which reads as a gap in the network
it('takes «this station has no list» for an answer, for an hour', async () => {
  await Promise.all([ADDRESSES_CACHE, BUILDINGS_CACHE].map(idbDel))
  vi.mocked(apiGet).mockRejectedValue(new ApiError(404, 'none'))
  await warmRegisters()
  await warmRegisters()
  expect(asked()).toEqual(both)
  now += 2 * 3_600_000
  await warmRegisters()
  expect(asked()).toHaveLength(4)
})

it('stores nothing on an Einsatz-Link that was opened on a signed-in device', async () => {
  history.pushState(null, '', '/l/abcdefgh.ijklmnop')
  try {
    const { unmount } = renderHook(() => useRegisterWarmup('account'))
    await settle()
    expect(asked()).toEqual([])
    unmount()
  } finally { history.pushState(null, '', '/') }
})

/** time for a run that should not have started */
const settle = () => new Promise(resolve => setTimeout(resolve, 30))
