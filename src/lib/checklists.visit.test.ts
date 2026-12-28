import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }))
vi.mock('./api', async (orig) => ({ ...(await orig<typeof import('./api')>()), apiGet }))

import { ApiError } from './api'
import { __resetIdbForTests, idbGet } from './idb'
import { resetSharedReferenceList } from './api/reference'
import { loadTemplates } from './checklists'

const row = (id: string) => ({ id, current_version: 1, updated_at: '2026-12-01T00:00:00Z' })

// docs/object-visits.md: an Objektbesuch checklist shares the distribution (`checklists:<id>`),
// never the surface — every incident surface reads loadTemplates, so it must leave them out.
describe('loadTemplates and kind «visit»', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory()
    __resetIdbForTests()
    apiGet.mockReset()
    resetSharedReferenceList()
  })

  it('never hands an incident surface a visit checklist', async () => {
    apiGet.mockImplementation(async (path: string) => {
      if (path === '/api/reference') return [row('checklists:fu'), row('checklists:schluessel')]
      if (path.startsWith('/api/reference/checklists%3Afu?v=1&')) return { id: 'fu', kind: 'action', title: 'FU', version: 1, source: 's', phases: [] }
      return { id: 'schluessel', kind: 'visit', title: 'Schlüsselhülse', version: 1, source: 's', phases: [] }
    })
    const list = await loadTemplates()
    expect(list.map((t) => t.id)).toEqual(['fu'])
  })

  it('a station with only visit checklists gets the neutral fallback, not an empty rail', async () => {
    apiGet.mockImplementation(async (path: string) => {
      if (path === '/api/reference') return [row('checklists:schluessel')]
      return { id: 'schluessel', kind: 'visit', title: 'Schlüsselhülse', version: 1, source: 's', phases: [] }
    })
    const list = await loadTemplates()
    expect(list.length).toBeGreaterThan(0)
    expect(list.some((t) => t.kind === 'visit')).toBe(false)
  })
})

describe('loadTemplates while the connection goes away', () => {
  const doc = (id: string) => ({ id, kind: 'action', title: id, version: 1, source: 's', phases: [] })
  const answers = (failing: Record<string, number>) => apiGet.mockImplementation(async (path: string) => {
    if (path === '/api/reference') return ['fu', 'rwa', 'öl'].map((id) => row(`checklists:${id}`))
    const id = /checklists:([^?]+)/.exec(decodeURIComponent(path))![1]
    if (id in failing) throw new ApiError(failing[id], 'no')
    return doc(id)
  })
  const load = async () => { resetSharedReferenceList(); return (await loadTemplates()).map((t) => t.id).sort() }

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory()
    __resetIdbForTests()
    apiGet.mockReset()
  })

  it('keeps the last complete set instead of a shorter one', async () => {
    answers({})
    expect(await load()).toEqual(['fu', 'rwa', 'öl'])
    await vi.waitFor(async () => expect(await idbGet('kp-front-checklists')).toHaveLength(3))
    answers({ rwa: 0 })
    expect(await load()).toEqual(['fu', 'rwa', 'öl'])
    expect(await idbGet('kp-front-checklists')).toHaveLength(3)
    // …but what the server says is gone, is gone
    answers({ rwa: 404 })
    expect(await load()).toEqual(['fu', 'öl'])
  })
  it('shows what arrived on a device that has no set yet', async () => {
    answers({ rwa: 0 })
    expect(await load()).toEqual(['fu', 'öl'])
  })
})
