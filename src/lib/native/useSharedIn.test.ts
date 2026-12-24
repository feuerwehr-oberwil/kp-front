// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useSharedIn } from './useSharedIn'

const box = vi.hoisted(() => ({ items: [{ id: 's1', at: 0, files: [], note: 'Schlüssel beim Hauswart' }], removed: [] as string[] }))
vi.mock('./features', () => ({
  has: () => true, nativeFile: vi.fn(),
  Inbox: {
    list: async () => ({ items: box.items }), remove: async ({ ids }: { ids: string[] }) => { box.removed.push(...ids) },
    addListener: async () => ({ remove: async () => undefined }),
  },
}))

it('a share closed with ✕ stays what «Neuer Eintrag» starts with, and leaves the box with the row written later', async () => {
  const openComposer = vi.fn()
  const { result } = renderHook(() => useSharedIn({
    incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, addJournal: vi.fn(), hasRow: () => false, openComposer,
  }))
  await waitFor(() => expect(openComposer).toHaveBeenCalledOnce())
  act(() => result.current.settle(false))
  expect(result.current.draft?.id).toBe('s1')
  expect(box.removed).toEqual([])
  act(() => result.current.settle(true))
  expect(result.current.draft).toBeNull()
  expect(box.removed).toEqual(['s1'])
})

it('a share whose row is already written leaves the box and is not offered again', async () => {
  box.removed.length = 0
  const openComposer = vi.fn()
  renderHook(() => useSharedIn({
    incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, addJournal: vi.fn(), hasRow: (id) => id === 'es1-j', openComposer,
  }))
  await waitFor(() => expect(box.removed).toEqual(['s1']))
  expect(openComposer).not.toHaveBeenCalled()
})
