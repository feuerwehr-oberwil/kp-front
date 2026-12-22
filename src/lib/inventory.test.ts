// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { closeUp, findTools, loadInventory, resetInventory, useInventory, warmInventory, type Frame, type InventorySide, type VehicleInventory } from './inventory'
import { apiGet } from './api'
import { idbGet } from './idb'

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
  const frame = rw.places[1].frame!
  it.each<[string, Pick<InventorySide, 'w' | 'h'>, Frame]>([
    ['a shutter', side, frame],
    ['a box along the whole roof', side, [0.02, 0.05, 0.96, 0.1]],
    ['a locker on an upright photo', { w: 1000, h: 2000 }, [0.1, 0.05, 0.3, 0.9]],
  ])('shows the whole compartment without a spot: %s', (_, of, box) => {
    const [x, y, w, h] = closeUp(of, box, null, 4 / 3)
    expect(x).toBeLessThanOrEqual(box[0])
    expect(y).toBeLessThanOrEqual(box[1])
    expect(x + w).toBeGreaterThanOrEqual(box[0] + box[2])
    expect(y + h).toBeGreaterThanOrEqual(box[1] + box[3])
    expect(Math.min(x, y)).toBeGreaterThanOrEqual(0)
    expect(Math.max(x + w, y + h)).toBeLessThanOrEqual(1.0001)
  })
  it('goes closer around a spot, keeps the shape and never leaves the photo', () => {
    const whole = closeUp(side, frame, null, 4 / 3)
    for (const at of [[0.2, 0.5], [0, 0], [1, 1]] as [number, number][]) {
      const [x, y, w, h] = closeUp(side, frame, at, 4 / 3)
      expect(h).toBeLessThan(whole[3])
      expect((w * side.w) / (h * side.h)).toBeCloseTo(4 / 3)
      expect(Math.min(x, y)).toBeGreaterThanOrEqual(0)
      expect(Math.max(x + w, y + h)).toBeLessThanOrEqual(1.0001)
      expect(at[0]).toBeGreaterThanOrEqual(x - 1e-9)
      expect(at[0]).toBeLessThanOrEqual(x + w + 1e-9)
    }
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
