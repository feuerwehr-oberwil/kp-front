// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { closeUp, findTools, loadInventory, resetInventory, useInventory, warmInventory, type Frame, type VehicleInventory } from './inventory'
import { ApiError, apiGet } from './api'
import { noteAnswered, noteUnreached } from './connectivity'
import { loadTemplates } from './checklists'
import { idbDel, idbGet } from './idb'

vi.mock('./api', async (orig) => ({ ...(await orig<typeof import('./api')>()), apiGet: vi.fn() }))

const side = { id: 'links', label: 'Links', w: 2000, h: 1000 }
const rw: VehicleInventory = {
  schema: 'vehicle-inventory/1', id: 'rw', label: 'Rüstwagen', sides: [side],
  places: [
    { label: 'Heck', items: [{ label: 'Ziehhaken' }] },
    { label: 'Rolladen vorne', side: 'links', frame: [0.1, 0.2, 0.2, 0.6], items: [
      { label: 'Elektr. Schraubenzieher' }, { label: 'Rako-Behälter mit: Ziehfix / Türkeile' }, { label: 'Hebekissen gross' },
    ] },
  ],
}

describe('findTools', () => {
  it('puts a word that begins with the query first, and a tool with a photo before one without', () => {
    expect(findTools([rw], 'zieh').map((h) => h.name)).toEqual(['Ziehfix', 'Ziehhaken', 'Elektr. Schraubenzieher'])
  })
  it('names the tool, not the box it lies in – unless the box is what was asked for', () => {
    expect(findTools([rw], 'türkeil')[0]).toMatchObject({ name: 'Türkeile', box: 'Rako-Behälter' })
    expect(findTools([rw], 'rako')[0]).toMatchObject({ name: 'Rako-Behälter mit: Ziehfix / Türkeile' })
    expect(findTools([rw], 'rako')[0].box).toBeUndefined()
  })
  it('forgives umlauts and one typo, and waits for two letters', () => {
    expect(findTools([rw], 'hebekisen').map((h) => h.item.label)).toEqual(['Hebekissen gross'])
    expect(findTools([rw], 'tuerkeile')).toHaveLength(1)
    // …and still names the tool, not the whole line of the box
    expect(findTools([rw], 'türkiel')[0]).toMatchObject({ name: 'Türkeile', box: 'Rako-Behälter' })
    expect(findTools([rw], 'z')).toEqual([])
  })
})

describe('closeUp', () => {
  it.each<[string, Frame, Frame]>([
    ['a shutter at the photo’s edge', [0.1, 0.2, 0.2, 0.6], [0, 0.17, 0.66, 0.66]],
    ['a box along the whole roof', [0.02, 0.05, 0.96, 0.1], [0, 0, 1, 1]],
    ['a small locker', [0.5, 0.4, 0.1, 0.2], [0.44, 0.39, 0.22, 0.22]],
  ])('shows the whole compartment and never leaves the photo: %s', (_, frame, part) => {
    closeUp(frame).forEach((v, k) => expect(v).toBeCloseTo(part[k]))
  })
})

describe('loadInventory', () => {
  beforeEach(() => { resetInventory(); vi.mocked(apiGet).mockReset() })
  const serve = (answer: unknown) => vi.mocked(apiGet).mockImplementation(async (path: string) =>
    (path === '/api/reference'
      ? [{ id: 'inventory:rw', current_version: 4, updated_at: '2026-12-22T14:00:00Z' }, { id: 'inventory:rw:links', current_version: 1 }, { id: 'tafel:x', current_version: 1 }]
      : answer) as never)

  it('asks for a list by its version and its time: a vehicle read in anew counts from 1 again', async () => {
    serve(rw)
    expect(await loadInventory()).toEqual([rw])
    expect(vi.mocked(apiGet).mock.calls.map(([path]) => path)).toEqual(['/api/reference', `/api/reference/inventory%3Arw?v=4&at=${Date.parse('2026-12-22T14:00:00Z')}`])
    // …which never changes: a later start reads it from the device, and only the list is asked
    expect(vi.mocked(apiGet).mock.calls.map(([, opts]) => opts)).toEqual([{ cache: 'no-cache' }, { cache: 'default' }])
  })
  it('shares the registry’s list with the checklists, but never a failed one', async () => {
    const asked = () => vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/api/reference').length
    vi.mocked(apiGet).mockRejectedValue(new Error('offline'))
    await loadTemplates()
    serve(rw)
    expect(await loadInventory()).toEqual([rw])
    expect(asked()).toBe(2)
    await loadTemplates()
    expect(asked()).toBe(2)
  })
  it('asks again as soon as the server answers when the first load found nothing', async () => {
    await idbDel('kp-front-inventory')
    vi.mocked(apiGet).mockRejectedValue(new ApiError(0, 'offline'))
    noteUnreached()
    const { result } = renderHook(() => useInventory())
    expect(await warmInventory()).toEqual([])
    serve(rw)
    noteAnswered()
    await waitFor(() => expect(result.current).toEqual([rw]))
  })
  it('asks for nothing on an Einsatz-Link, which may not read the lists', async () => {
    window.history.pushState({}, '', '/l/v0123456789abcdef0123456789abcdef')
    expect(await warmInventory()).toEqual([])
    window.history.pushState({}, '', '/')
    expect(apiGet).not.toHaveBeenCalled()
  })
  it('answers from the last set when a list does not arrive whole', async () => {
    serve(rw)
    await loadInventory()
    await vi.waitFor(async () => expect(await idbGet('kp-front-inventory')).toBeTruthy())
    serve({ broken: true })
    expect((await loadInventory())[0]?.id).toBe('rw')
  })
  it('shows the device’s own copy before the registry has answered', async () => {
    serve(rw)
    await loadInventory()
    await vi.waitFor(async () => expect(await idbGet('kp-front-inventory')).toBeTruthy())
    vi.mocked(apiGet).mockReturnValue(new Promise(() => {})) // a connection that hangs
    const { result } = renderHook(() => useInventory())
    expect(result.current).toEqual([])
    await waitFor(() => expect(result.current[0]?.id).toBe('rw'))
  })
})
