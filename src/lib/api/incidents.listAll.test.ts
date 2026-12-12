import { describe, it, expect, vi } from 'vitest'

// Astra hunt kp-front-18 (12.12.2026): «Alle Einsätze» read one page of 100 and searched only it.
const apiGet = vi.hoisted(() => vi.fn())
vi.mock('../api', () => ({ apiGet, apiPost: vi.fn(), apiPatch: vi.fn(), apiDelete: vi.fn() }))
const { listAllIncidents } = await import('./incidents')

const rows = (from: number, n: number) => Array.from({ length: n }, (_, k) => ({ id: `i${from + k}` }))

describe('listAllIncidents', () => {
  it('reads page after page until a short one, and drops a row a page edge repeated', async () => {
    apiGet.mockResolvedValueOnce(rows(0, 500)).mockResolvedValueOnce([...rows(499, 1), ...rows(500, 120)])
    const all = await listAllIncidents()
    expect(apiGet.mock.calls.map(([url]) => url)).toEqual([
      '/api/incidents?limit=500&skip=0', '/api/incidents?limit=500&skip=500',
    ])
    expect(all).toHaveLength(620)
    expect(new Set(all.map((i) => i.id)).size).toBe(620)
  })
})
