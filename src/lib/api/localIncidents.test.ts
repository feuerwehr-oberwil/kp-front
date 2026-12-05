// @vitest-environment jsdom
// Offline creates must precede every dependent write and survive a refusal or account switch.
import { afterEach, expect, it, vi } from 'vitest'
import { apiPost } from '../api'
import { createOrKeep, createStatus, flushCreates, localIncidentList, setCreateOwner } from './localIncidents'
import { noteAnswered, isOnline } from '../connectivity'

afterEach(() => {
  setCreateOwner(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('keeps the offline indicator while the browser still reports no link', () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  window.dispatchEvent(new Event('offline'))
  noteAnswered()
  expect(isOnline()).toBe(false)
  window.dispatchEvent(new Event('online'))
})

it('restores an offline exercise for its owner and publishes it once before journal writes', async () => {
  const link = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const fetch = vi.fn((_path: string) => Promise.resolve(Response.json({})))
  vi.stubGlobal('fetch', fetch)
  setCreateOwner('operator')
  const inc = await createOrKeep({ title: 'Probe', is_exercise: true })
  const journal = `/api/incidents/${inc.id}/journal`
  expect(createStatus(inc.id)).toBeTruthy()
  await expect(apiPost(journal, {})).rejects.toMatchObject({ status: 0 })
  expect(fetch).not.toHaveBeenCalled()
  setCreateOwner('other')
  expect(await localIncidentList()).toEqual([])
  setCreateOwner('operator')
  expect(await localIncidentList()).toEqual([inc])
  link.mockReturnValue(true)
  fetch.mockResolvedValueOnce(Response.json({ detail: 'Collision' }, { status: 409 }))
  await flushCreates()
  expect(createStatus(inc.id)).toBe('Collision')
  await Promise.all([flushCreates(), flushCreates()])
  await apiPost(journal, {})
  expect(fetch.mock.calls.map(args => args[0])).toEqual(['/api/incidents', '/api/incidents', journal])
  expect(createStatus(inc.id)).toBeNull()
})
