// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { attachOriginal, createOrKeep, flushCreates, setCreateOwner } from './api/localIncidents'
import { useLeavePinnedOriginal } from './useLeavePinnedOriginal'

afterEach(() => { cleanup(); setCreateOwner(null); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('leaves the original as soon as it is sent as a Beilage, and no other Einsatz', async () => {
  const link = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  setCreateOwner('operator')
  const { id } = await createOrKeep({ title: 'Brand Dachstock' })
  link.mockReturnValue(true)
  const match = { id: 'm1', title: 'Brand Dachstock', started_at: '2026-12-21T13:03:00Z' }
  fetch.mockResolvedValueOnce(Response.json({ detail: { code: 'possible_duplicate', message: 'x', matches: [match] } }, { status: 409 }))
  await flushCreates()
  const leave = vi.fn(), leaveOther = vi.fn()
  renderHook(() => { useLeavePinnedOriginal(id, leave); useLeavePinnedOriginal('m1', leaveOther) })
  expect(leave).not.toHaveBeenCalled() // held only: the operator still works in it
  fetch.mockRejectedValueOnce(new TypeError('network'))
  await act(async () => { expect(await attachOriginal(id, 'm1')).toBe('retry') })
  expect(leave).toHaveBeenCalledTimes(1)
  expect(leaveOther).not.toHaveBeenCalled()
})
