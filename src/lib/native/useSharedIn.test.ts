// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { TimelineEvent } from '../../types'
import { noteServerTime, resetServerClock } from '../serverClock'
import { useSharedIn } from './useSharedIn'

interface Item { id: string; at: number; files: string[]; note: string; incident?: string }
const NO_ROW = { rowOf: () => undefined, completeRow: async () => undefined }
const WRITTEN: TimelineEvent = { id: 'es1-j', t: '01:00', at: '2026-12-23T00:00:00Z', icon: 'photo', text: '' }
const FIRST: Item = { id: 's1', at: 0, files: [], note: 'Schlüssel beim Hauswart' }
const box = vi.hoisted(() => ({ items: [] as Item[], removed: [] as string[], read: vi.fn(), shared: () => undefined as void }))
vi.mock('./features', () => ({
  has: () => true, nativeFile: box.read,
  Inbox: {
    list: async () => ({ items: box.items }), remove: async ({ ids }: { ids: string[] }) => { box.removed.push(...ids) },
    addListener: async (_: string, look: () => void) => { box.shared = look; return { remove: async () => undefined } },
  },
}))
const minted = vi.hoisted(() => ({ wait: Promise.resolve() as Promise<void> }))
vi.mock('../mediaUrl', async (real) => ({ ...await real<object>(), mintLocalThumb: () => minted.wait }))
vi.mock('../photoGeo', async (real) => ({ ...await real<object>(), rememberPhotoGeo: async () => undefined }))
function later<T>() {
  let resolve!: (value: T) => void
  return { promise: new Promise<T>((r) => { resolve = r }), resolve }
}
const photo = () => new File(['x'], 'a.jpg', { type: 'image/jpeg' })
beforeEach(() => {
  box.items = [FIRST]; box.removed.length = 0; minted.wait = Promise.resolve()
  URL.createObjectURL = () => 'blob:p1'; URL.revokeObjectURL = vi.fn()
})

it('a share closed with ✕ stays what «Neuer Eintrag» starts with, and leaves the box with the row written later', async () => {
  const openComposer = vi.fn()
  const { result } = renderHook(() => useSharedIn({
    incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, addJournal: vi.fn(), ...NO_ROW, openComposer,
  }))
  await waitFor(() => expect(openComposer).toHaveBeenCalledOnce())
  act(() => result.current.settle(false))
  expect(result.current.draft?.id).toBe('s1')
  expect(box.removed).toEqual([])
  act(() => result.current.settle(true))
  expect(result.current.draft).toBeNull()
  expect(box.removed).toEqual(['s1'])
})

it('a share whose row is already written leaves the box once the row has its files, and is not offered again', async () => {
  const openComposer = vi.fn(), file = photo()
  const { promise, resolve } = later<void>()
  const completeRow = vi.fn(() => promise)
  box.items = [{ ...FIRST, files: ['f'], incident: 'i1' }]
  box.read.mockResolvedValue(file)
  renderHook(() => useSharedIn({
    incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, addJournal: vi.fn(), rowOf: (id) => (id === 'es1-j' ? WRITTEN : undefined), completeRow, openComposer,
  }))
  await waitFor(() => expect(completeRow).toHaveBeenCalledWith(WRITTEN, [file], [], false))
  expect(box.removed).toEqual([])
  resolve()
  await waitFor(() => expect(box.removed).toEqual(['s1']))
  expect(openComposer).not.toHaveBeenCalled()
})

it('a picture for this Einsatz leaves the box only once the writer holds it', async () => {
  const { promise, resolve } = later<string>()
  const addJournal = vi.fn(() => promise), file = photo()
  box.items = [{ ...FIRST, files: ['f'], incident: 'i1' }]
  box.read.mockResolvedValue(file)
  renderHook(() => useSharedIn({ incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, addJournal, ...NO_ROW, openComposer: vi.fn() }))
  // the file goes along: with it addJournal resolves when the picture is queued (useJournalWriters)
  await waitFor(() => expect(addJournal).toHaveBeenCalledWith(expect.objectContaining({ photoUrls: ['blob:p1'] }), expect.any(String), [file]))
  expect(box.removed).toEqual([])
  await act(async () => resolve('row'))
  expect(box.removed).toEqual(['s1'])
})

it('an Einsatz left while the picture is prepared writes nothing and keeps the share', async () => {
  const { promise, resolve } = later<void>()
  minted.wait = promise
  const addJournal = vi.fn()
  box.items = [{ ...FIRST, files: ['f'], incident: 'i1' }]
  box.read.mockResolvedValue(photo())
  const { unmount } = renderHook(() => useSharedIn({ incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, addJournal, ...NO_ROW, openComposer: vi.fn() }))
  await waitFor(() => expect(box.read).toHaveBeenCalled())
  unmount()
  await act(async () => resolve())
  expect(addJournal).not.toHaveBeenCalled()
  expect(box.removed).toEqual([])
})

it('a file that cannot be read holds up no other share, and is tried again at the next one', async () => {
  const addJournal = vi.fn(async () => 'row')
  box.items = [{ ...FIRST, files: ['f'], incident: 'i1' }, { ...FIRST, id: 's2', incident: 'i1' }]
  box.read.mockRejectedValueOnce(new Error('gone')).mockResolvedValue(photo())
  renderHook(() => useSharedIn({ incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, addJournal, ...NO_ROW, openComposer: vi.fn() }))
  await waitFor(() => expect(box.removed).toEqual(['s2']))
  box.items = box.items.slice(0, 1)
  act(() => box.shared())
  await waitFor(() => expect(box.removed).toEqual(['s2', 's1']))
})

it('the row of one share does not take away another that came in meanwhile', async () => {
  const { result } = renderHook(() => useSharedIn({ incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, addJournal: vi.fn(), ...NO_ROW, openComposer: vi.fn() }))
  await waitFor(() => expect(result.current.draft?.id).toBe('s1'))
  act(() => result.current.settle(true, 's0'))
  expect(result.current.draft?.id).toBe('s1')
  expect(box.removed).toEqual(['s0'])
})

it.each([['fast', 5], ['slow', -5]])('a share taken on a phone 5 min %s is recorded at the station\'s time', async (_case, min) => {
  const shared = Date.parse('2026-12-23T01:00:00Z'), now = Date.now(), addJournal = vi.fn(async () => 'row')
  noteServerTime(new Date(now - min * 60_000).toISOString(), now, now)
  box.items = [{ ...FIRST, at: shared + min * 60_000, incident: 'i1' }]
  try {
    renderHook(() => useSharedIn({ incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, addJournal, ...NO_ROW, openComposer: vi.fn() }))
    await waitFor(() => expect(addJournal).toHaveBeenCalledWith(expect.anything(), '2026-12-23T01:00:00.000Z', []))
  } finally { resetServerClock() }
})
