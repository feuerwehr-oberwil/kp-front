import { describe, expect, it, vi } from 'vitest'
import { deviceFree } from './native/areaNetwork'
import { PREFETCH_BUDGET_SHARE, RETINA_TILE_BYTES, TILE_BYTES, estimateStorage, fittedTileCap, prefetchFit, tileBytesFor } from './storageBudget'

vi.mock('./native/areaNetwork', () => ({ deviceFree: vi.fn(async () => undefined) }))

// Guards «Alles für offline laden» from filling the bucket the incident record has to write into.
// The important asymmetry: a device that WON'T report its quota must still be allowed to try —
// refusing to cache because we couldn't measure would be a worse failure than trying and losing
// some tiles.

const budget = (free: number) => ({ usage: 0, quota: free, free })

describe('prefetchFit', () => {
  it('permits a download that fits inside the allowed share', () => {
    const f = prefetchFit(budget(1000 * TILE_BYTES), 100)
    expect(f.fits).toBe(true)
    expect(f.needBytes).toBe(100 * TILE_BYTES)
  })

  it('refuses one that does not', () => {
    expect(prefetchFit(budget(100 * TILE_BYTES), 1000).fits).toBe(false)
  })

  it('reserves headroom — a download may not consume ALL free space', () => {
    const free = 1000 * TILE_BYTES
    // exactly the free space is refused; the allowance is the share of it
    expect(prefetchFit(budget(free), 1000).fits).toBe(false)
    expect(prefetchFit(budget(free), Math.floor(1000 * PREFETCH_BUDGET_SHARE)).fits).toBe(true)
  })

  it('counts plans/geodata bytes alongside the tiles', () => {
    const free = 100 * TILE_BYTES
    expect(prefetchFit(budget(free), 10).fits).toBe(true)
    expect(prefetchFit(budget(free), 10, free).fits).toBe(false)
  })

  it('permits everything when the budget is UNKNOWN (never refuse on ignorance)', () => {
    const f = prefetchFit(null, 1_000_000)
    expect(f.fits).toBe(true)
    expect(f.allowBytes).toBeNull()
    expect(f.needBytes).toBe(1_000_000 * TILE_BYTES) // still reported, for the copy
  })

  it('refuses on a genuinely full device', () => {
    expect(prefetchFit(budget(0), 1).fits).toBe(false)
  })
})

describe('estimateStorage', () => {
  const withNavigator = async (storage: unknown) => {
    const prev = globalThis.navigator
    Object.defineProperty(globalThis, 'navigator', { value: { storage }, configurable: true })
    try { return await estimateStorage() } finally {
      Object.defineProperty(globalThis, 'navigator', { value: prev, configurable: true })
    }
  }

  it('returns usage/quota/free when supported', async () => {
    expect(await withNavigator({ estimate: async () => ({ usage: 400, quota: 1000 }) }))
      .toEqual({ usage: 400, quota: 1000, free: 600 })
  })

  it('takes what the phone itself has free when that is less', async () => {
    vi.mocked(deviceFree).mockResolvedValueOnce(50)
    expect((await withNavigator({ estimate: async () => ({ usage: 400, quota: 1000 }) }))?.free).toBe(50)
  })

  it('floors free at 0 when usage somehow exceeds quota', async () => {
    expect((await withNavigator({ estimate: async () => ({ usage: 1200, quota: 1000 }) }))?.free).toBe(0)
  })

  it('returns null (unknown, not full) when unsupported, incomplete, or throwing', async () => {
    expect(await withNavigator(undefined)).toBeNull()
    expect(await withNavigator({ estimate: async () => ({}) })).toBeNull()
    expect(await withNavigator({ estimate: async () => ({ usage: 1, quota: 0 }) })).toBeNull()
    expect(await withNavigator({ estimate: async () => { throw new Error('no') } })).toBeNull()
  })
})

// The "load it reduced" path. Capping the tile list drops the FINEST zoom levels first (
// tilesForBounds walks coarse→fine), so the operator keeps the whole area at lower detail rather
// than a corner of it at full detail — the right thing to sacrifice for orientation at 3am.
describe('fittedTileCap', () => {
  it('returns the number of tiles that fit inside the allowance', () => {
    const free = 1000 * TILE_BYTES
    expect(fittedTileCap(budget(free), 5000)).toBe(Math.floor(1000 * PREFETCH_BUDGET_SHARE))
  })

  it('never exceeds the hard cap even on a roomy device', () => {
    expect(fittedTileCap(budget(1024 ** 4), 1200)).toBe(1200)
  })

  it('subtracts the warm payload (plans/geodata) before dividing', () => {
    const free = 1000 * TILE_BYTES
    const allow = Math.floor(free * PREFETCH_BUDGET_SHARE)
    expect(fittedTileCap(budget(free), 5000, allow - 10 * TILE_BYTES)).toBe(10)
  })

  it('returns 0 when not even the warm payload fits — nothing worth offering', () => {
    expect(fittedTileCap(budget(1000), 1200, 10 * 1024 ** 2)).toBe(0)
    expect(fittedTileCap(budget(0), 1200)).toBe(0)
  })

  it('allows the full cap when the budget is unknown', () => {
    expect(fittedTileCap(null, 1200, 999 * 1024 ** 2)).toBe(1200)
  })
})

// review round 4: a retina screen downloads CARTO's 2× tiles — the estimate follows the address
describe('tileBytesFor', () => {
  it('prices a 2× template at the retina figure and everything else at the 1× one', () => {
    expect(tileBytesFor(['https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png?key=k'])).toBe(RETINA_TILE_BYTES)
    expect(tileBytesFor(['https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png'])).toBe(TILE_BYTES)
    expect(tileBytesFor(['https://wmts.geo.admin.ch/1.0.0/x/default/current/3857/{z}/{x}/{y}.jpeg'])).toBe(TILE_BYTES)
  })

  it('a retina download needs more room and is cut sooner', () => {
    const free = 1000 * TILE_BYTES
    expect(prefetchFit(budget(free), 500).fits).toBe(true)
    expect(prefetchFit(budget(free), 500, 0, RETINA_TILE_BYTES).fits).toBe(false)
    expect(fittedTileCap(budget(free), 5000, 0, RETINA_TILE_BYTES)).toBe(Math.floor((free * PREFETCH_BUDGET_SHARE) / RETINA_TILE_BYTES))
  })
})
