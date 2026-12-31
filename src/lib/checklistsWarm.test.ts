import { beforeEach, describe, expect, it, vi } from 'vitest'

const { readThrough, kept } = vi.hoisted(() => ({ readThrough: vi.fn(), kept: new Map<string, unknown>() }))
vi.mock('./idb', () => ({ readThrough, idbGet: async (k: string) => kept.get(k), idbSet: async (k: string, v: unknown) => { kept.set(k, v) } }))
vi.mock('./api', () => ({ apiGet: vi.fn(), ApiError: class extends Error {} }))

import { apiGet } from './api'
import { TEMPLATES_FRESH_MS, reloadTemplates, resetWarmTemplates, templatesIncomplete, warmTemplates, warmTemplatesNow } from './checklists'

const list = (title: string) => ({ value: [{ id: title, kind: 'action', title }], source: 'network' })

// 20.09.2026: the Checkliste surface waited for the registry every time it was opened. The
// workspace warms the list when the Einsatz opens; the surface reads what is already there.
describe('warmTemplates', () => {
  beforeEach(() => { resetWarmTemplates(); readThrough.mockReset() })

  it('loads once, however many callers ask while the answer is fresh', async () => {
    readThrough.mockResolvedValue(list('a'))
    const first = warmTemplates(1_000)
    const second = warmTemplates(1_000 + TEMPLATES_FRESH_MS)
    expect(second.list).toBe(first.list)
    expect(second.newer).toBeNull()
    expect(readThrough).toHaveBeenCalledTimes(1)
    expect((await first.list)[0].title).toBe('a')
  })

  it('hands out the stale list at once and its reload behind it', async () => {
    readThrough.mockResolvedValueOnce(list('old')).mockResolvedValueOnce(list('new'))
    const first = warmTemplates(1_000)
    const later = warmTemplates(1_001 + TEMPLATES_FRESH_MS)
    expect(later.list).toBe(first.list)
    expect((await later.newer!)[0].title).toBe('new')
    // …and the reload is what the next caller gets, without a third request
    expect(warmTemplates(1_002 + TEMPLATES_FRESH_MS).list).toBe(later.newer)
    expect(readThrough).toHaveBeenCalledTimes(2)
  })

  it('knows when the station’s own lists are not all there', async () => {
    readThrough.mockResolvedValueOnce({ value: [{ id: 'example', kind: 'action', title: 'Beispiel' }], source: 'fallback' }).mockResolvedValue(list('a'))
    await warmTemplates(1_000).list
    expect(templatesIncomplete()).toBe(true)
    await warmTemplates(2_000).newer
    expect(templatesIncomplete()).toBe(false)
  })

  it('a kept list that lacked one still lacks it when the server is silent', async () => {
    vi.mocked(apiGet).mockImplementation(async (p: string) => {
      if (p === '/api/reference') return [{ id: 'checklists:a', current_version: 1 }, { id: 'checklists:b', current_version: 1 }]
      if (p.includes('checklists:a') || p.includes('checklists%3Aa')) return { id: 'a', kind: 'action', title: 'a' }
      throw new Error('down')
    })
    readThrough.mockImplementationOnce(async (_k: string, fetcher: () => Promise<unknown>) => ({ value: await fetcher(), source: 'network' }))
      .mockResolvedValueOnce({ ...list('a'), source: 'cache' })
    await reloadTemplates()
    expect(templatesIncomplete()).toBe(true)
    await reloadTemplates()
    expect(templatesIncomplete()).toBe(true)
  })

  it('a failed read that ends last does not replace the complete list', async () => {
    let old = (_: unknown) => {}
    readThrough.mockReturnValueOnce(new Promise((r) => { old = r })).mockResolvedValue(list('a'))
    const first = warmTemplates(1_000).list
    const newer = await reloadTemplates()
    old({ value: [{ id: 'example', kind: 'action', title: 'Beispiel' }], source: 'fallback' })
    await first
    expect(warmTemplatesNow()).toBe(newer)
    expect(templatesIncomplete()).toBe(false)
  })

  // 29.11.2026: a surface seeded from the promise alone rendered twice before its first frame
  it('hands the landed list out synchronously – the same array the promise gives', async () => {
    readThrough.mockResolvedValue(list('a'))
    const { list: pending } = warmTemplates(1_000)
    expect(warmTemplatesNow()).toBeUndefined()
    const landed = await pending
    expect(warmTemplatesNow()).toBe(landed)
  })
})
