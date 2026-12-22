// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { closeUp, findTools, loadInventory, resetInventory, useInventory, worthCloseUp, type LoadedInventory } from './inventory'
import { apiGet } from './api'
import { idbGet } from './idb'

vi.mock('./api', async (orig) => ({ ...(await orig<typeof import('./api')>()), apiGet: vi.fn() }))

const side = { id: 'links', label: 'Links', w: 2000, h: 1000, url: '/api/reference/inventory:rw:links?v=1' }
const rw: LoadedInventory = {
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
    expect(findTools([rw], 'z')).toEqual([])
  })
})

describe('closeUp', () => {
  const frame = rw.places[1].frame!
  it('shows the whole compartment without a spot', () => {
    const [x, y, w, h] = closeUp(side, frame, null, 4 / 3)
    expect(x).toBeLessThanOrEqual(frame[0])
    expect(y).toBeLessThanOrEqual(frame[1])
    expect(x + w).toBeGreaterThanOrEqual(frame[0] + frame[2])
    expect(y + h).toBeGreaterThanOrEqual(frame[1] + frame[3])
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
  it('is left out for a closed roof box without a spot', () => {
    expect(worthCloseUp([0.1, 0.05, 0.5, 0.06])).toBe(false)
    expect(worthCloseUp([0.1, 0.05, 0.5, 0.06], [0.2, 0.07])).toBe(true)
  })
})

describe('loadInventory', () => {
  beforeEach(() => { resetInventory(); vi.mocked(apiGet).mockReset() })
  const doc = { ...rw, sides: [{ id: 'links', label: 'Links', w: 2000, h: 1000 }, { id: 'heck', label: 'Heck', w: 9, h: 9 }] }
  const serve = (answer: unknown) => vi.mocked(apiGet).mockImplementation(async (path: string) =>
    (path === '/api/reference'
      ? [{ id: 'inventory:rw', current_version: 4 }, { id: 'inventory:rw:links', current_version: 2 }, { id: 'tafel:x', current_version: 1 }]
      : answer) as never)

  it('gives each photo its versioned address and drops one that is not stored', async () => {
    serve(doc)
    const [v] = await loadInventory()
    expect(v.sides.map((s) => s.url)).toEqual(['/api/reference/inventory%3Arw%3Alinks?v=2'])
  })
  it('answers from the last set when a list does not arrive whole', async () => {
    serve(doc)
    await loadInventory()
    await vi.waitFor(async () => expect(await idbGet('kp-front-inventory')).toBeTruthy())
    serve({ broken: true })
    expect((await loadInventory())[0]?.id).toBe('rw')
  })
  it('shows the device’s own copy before the registry has answered', async () => {
    serve(doc)
    await loadInventory()
    await vi.waitFor(async () => expect(await idbGet('kp-front-inventory')).toBeTruthy())
    vi.mocked(apiGet).mockReturnValue(new Promise(() => {})) // a connection that hangs
    const { result } = renderHook(() => useInventory())
    expect(result.current).toEqual([])
    await waitFor(() => expect(result.current[0]?.id).toBe('rw'))
  })
})
