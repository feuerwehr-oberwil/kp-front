// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }))
vi.mock('./api', () => ({ apiGet }))

import { resetSharedReferenceList } from './api/reference'
import { BUNDLED_TEMPLATES, isTafelTemplateId, loadBoardTemplates as load } from './boardTemplates'

/** each call here is a later start: the list is asked anew */
const loadBoardTemplates = () => { resetSharedReferenceList(); return load() }
const row = (id: string) => ({ id, current_version: 1, updated_at: '2026-12-01T00:00:00Z' })

const station = { ...BUNDLED_TEMPLATES[0], id: 'oberwil', version: 3, title: 'FW Oberwil', pages: BUNDLED_TEMPLATES[0].pages.slice(0, 1) }

describe('the station’s board templates', () => {
  beforeEach(async () => { apiGet.mockReset(); localStorage.clear(); const { idbDel } = await import('./idb'); await idbDel?.('kp-front-board-templates') })

  it('a station set REPLACES the bundled FKS one — it never joins it', async () => {
    apiGet.mockImplementation(async (p: string) => (p === '/api/reference'
      ? [row('tafel:oberwil'), row('checklists:fu'), row('tafel:x:y')]
      : station))
    const got = await loadBoardTemplates()
    expect(got.map((t) => t.id)).toEqual(['oberwil'])
    expect(apiGet.mock.calls.map(([path]) => path)).toEqual(['/api/reference', `/api/reference/tafel%3Aoberwil?v=1&at=${Date.parse('2026-12-01T00:00:00Z')}`])
  })
  it('one template that does not arrive keeps the last COMPLETE set — never a shorter one', async () => {
    apiGet.mockImplementation(async (p: string) => (p === '/api/reference' ? [row('tafel:oberwil')] : station))
    expect((await loadBoardTemplates()).map((t) => t.id)).toEqual(['oberwil'])
    const second = { ...station, id: 'zivilschutz' }
    apiGet.mockImplementation(async (p: string) => {
      if (p === '/api/reference') return [row('tafel:oberwil'), row('tafel:zivilschutz')]
      if (p.includes('zivilschutz')) throw new TypeError('Failed to fetch')
      return station
    })
    expect((await loadBoardTemplates()).map((t) => t.id)).toEqual(['oberwil'])
    // …and a file this build cannot read counts as not arrived
    apiGet.mockImplementation(async (p: string) => (p === '/api/reference' ? [row('tafel:oberwil'), row('tafel:zivilschutz')]
      : p.includes('zivilschutz') ? { schema: 'board-template/2', id: 'zivilschutz' } : station))
    expect((await loadBoardTemplates()).map((t) => t.id)).toEqual(['oberwil'])
    void second
  })
  it('a station that removed its last template is back on the bundled FKS set', async () => {
    apiGet.mockImplementation(async (p: string) => (p === '/api/reference' ? [row('tafel:oberwil')] : station))
    await loadBoardTemplates()
    apiGet.mockImplementation(async () => [])
    expect((await loadBoardTemplates()).map((t) => t.id)).toEqual(['fks-erste-fuehrung'])
  })
  it('offline, the last set it saw answers', async () => {
    apiGet.mockImplementation(async (p: string) => (p === '/api/reference' ? [row('tafel:oberwil')] : station))
    await loadBoardTemplates()
    apiGet.mockRejectedValue(new TypeError('Failed to fetch'))
    expect((await loadBoardTemplates()).map((t) => t.id)).toEqual(['oberwil'])
  })
  it('names the datasets it owns', () => {
    expect([isTafelTemplateId('tafel:fks-erste-fuehrung'), isTafelTemplateId('tafel:a:p1'), isTafelTemplateId('checklists:x')]).toEqual([true, false, false])
  })
})
