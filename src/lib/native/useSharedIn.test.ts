// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { TimelineEvent } from '../../types'
import { noteServerTime, resetServerClock } from '../serverClock'
import { useSharedIn } from './useSharedIn'

interface Item { id: string; at: number; files: string[]; note: string; incident?: string }
const NO_ROW = { rowOf: () => undefined, completeRow: async () => true }
const WRITTEN: TimelineEvent = { id: 'es1-j', t: '01:00', at: '2026-12-23T00:00:00Z', icon: 'photo', text: '' }
type Written = { rowId: string; stored: () => Promise<boolean> }
const STORED: Written = { rowId: 'row', stored: async () => true }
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
  localStorage.clear()
  URL.createObjectURL = () => 'blob:p1'; URL.revokeObjectURL = vi.fn()
})

it('a share closed with ✕ stays what «Neuer Eintrag» starts with, and leaves the box with the row written later', async () => {
  const openComposer = vi.fn()
  const { result } = renderHook(() => useSharedIn({
    incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, loaded: true, addJournal: vi.fn(), ...NO_ROW, openComposer,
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
  const { promise, resolve } = later<boolean>()
  const completeRow = vi.fn(() => promise)
  box.items = [{ ...FIRST, files: ['f'], incident: 'i1' }]
  box.read.mockResolvedValue(file)
  renderHook(() => useSharedIn({
    incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, loaded: true, addJournal: vi.fn(), rowOf: (id) => (id === 'es1-j' ? WRITTEN : undefined), completeRow, openComposer,
  }))
  await waitFor(() => expect(completeRow).toHaveBeenCalledWith(WRITTEN, [file], [], false))
  expect(box.removed).toEqual([])
  resolve(true)
  await waitFor(() => expect(box.removed).toEqual(['s1']))
  expect(openComposer).not.toHaveBeenCalled()
})

it('a picture for this Einsatz leaves the box only once the writer holds it', async () => {
  const { promise, resolve } = later<Written>()
  const addJournal = vi.fn(() => promise), file = photo()
  box.items = [{ ...FIRST, files: ['f'], incident: 'i1' }]
  box.read.mockResolvedValue(file)
  renderHook(() => useSharedIn({ incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, loaded: true, addJournal, ...NO_ROW, openComposer: vi.fn() }))
  // the file goes along: with it addJournal resolves when the picture is queued (useJournalWriters)
  await waitFor(() => expect(addJournal).toHaveBeenCalledWith(expect.objectContaining({ photoUrls: ['blob:p1'] }), expect.any(String), [file]))
  expect(box.removed).toEqual([])
  await act(async () => resolve(STORED))
  expect(box.removed).toEqual(['s1'])
})

it('an Einsatz left while the picture is prepared writes nothing and keeps the share', async () => {
  const { promise, resolve } = later<void>()
  minted.wait = promise
  const addJournal = vi.fn()
  box.items = [{ ...FIRST, files: ['f'], incident: 'i1' }]
  box.read.mockResolvedValue(photo())
  const { unmount } = renderHook(() => useSharedIn({ incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, loaded: true, addJournal, ...NO_ROW, openComposer: vi.fn() }))
  await waitFor(() => expect(box.read).toHaveBeenCalled())
  unmount()
  await act(async () => resolve())
  expect(addJournal).not.toHaveBeenCalled()
  expect(box.removed).toEqual([])
})

it('a file that cannot be read holds up no other share, and is tried again at the next one', async () => {
  const addJournal = vi.fn(async () => STORED)
  box.items = [{ ...FIRST, files: ['f'], incident: 'i1' }, { ...FIRST, id: 's2', incident: 'i1' }]
  box.read.mockRejectedValueOnce(new Error('gone')).mockResolvedValue(photo())
  renderHook(() => useSharedIn({ incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, loaded: true, addJournal, ...NO_ROW, openComposer: vi.fn() }))
  await waitFor(() => expect(box.removed).toEqual(['s2']))
  box.items = box.items.slice(0, 1)
  act(() => box.shared())
  await waitFor(() => expect(box.removed).toEqual(['s2', 's1']))
})

it('the row of one share does not take away another that came in meanwhile', async () => {
  const { result } = renderHook(() => useSharedIn({ incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, loaded: true, addJournal: vi.fn(), ...NO_ROW, openComposer: vi.fn() }))
  await waitFor(() => expect(result.current.draft?.id).toBe('s1'))
  act(() => result.current.settle(true, 's0'))
  expect(result.current.draft?.id).toBe('s1')
  expect(box.removed).toEqual(['s0'])
})

it.each([['fast', 5], ['slow', -5]])('a share taken on a phone 5 min %s is recorded at the station\'s time', async (_case, min) => {
  const shared = Date.parse('2026-12-23T01:00:00Z'), now = Date.now(), addJournal = vi.fn(async () => STORED)
  noteServerTime(new Date(now - min * 60_000).toISOString(), now, now)
  box.items = [{ ...FIRST, at: shared + min * 60_000, incident: 'i1' }]
  try {
    renderHook(() => useSharedIn({ incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, loaded: true, addJournal, ...NO_ROW, openComposer: vi.fn() }))
    await waitFor(() => expect(addJournal).toHaveBeenCalledWith(expect.anything(), '2026-12-23T01:00:00.000Z', []))
  } finally { resetServerClock() }
})

it.each(['a new row', 'a row already written', 'a row from «Neuer Eintrag»'])('stays in the box while the phone could not store it: %s', async (way) => {
  const addJournal = vi.fn(async () => ({ rowId: 'row', stored: async () => false })), completeRow = vi.fn(async () => false)
  box.items = [{ ...FIRST, files: ['f'], incident: way.startsWith('a row from') ? undefined : 'i1' }]
  box.read.mockResolvedValue(photo())
  const { result } = renderHook(() => useSharedIn({
    incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, loaded: true, addJournal, completeRow, openComposer: vi.fn(),
    rowOf: () => (way === 'a row already written' ? WRITTEN : undefined),
  }))
  if (way.startsWith('a row from')) {
    await waitFor(() => expect(result.current.draft?.id).toBe('s1'))
    act(() => result.current.settle('unstored', 's1'))
    // its row is there: «Neuer Eintrag» does not start with it again
    expect(result.current.draft).toBeNull()
  } else await waitFor(() => expect(way === 'a new row' ? addJournal : completeRow).toHaveBeenCalled())
  await act(async () => undefined)
  expect(box.removed).toEqual([])
})

it('waits for the Verlauf: a share whose row is in it is not offered again', async () => {
  const openComposer = vi.fn(), completeRow = vi.fn(async () => true)
  box.items = [{ ...FIRST }]
  const { rerender } = renderHook(({ loaded }) => useSharedIn({
    incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, loaded, addJournal: vi.fn(), completeRow, openComposer, rowOf: () => (loaded ? WRITTEN : undefined),
  }), { initialProps: { loaded: false } })
  await act(() => new Promise((r) => setTimeout(r)))
  expect(openComposer).not.toHaveBeenCalled()
  rerender({ loaded: true })
  await waitFor(() => expect(box.removed).toEqual(['s1']))
  expect(openComposer).not.toHaveBeenCalled()
})

it('a share for this Einsatz that a person filed in another one is completed there only', async () => {
  box.items = [{ ...FIRST, incident: 'i1' }]
  const addJournal = vi.fn(async () => STORED), completeRow = vi.fn(async () => true), openComposer = vi.fn()
  const enter = (incidentId: string, row?: TimelineEvent) => renderHook(() => useSharedIn({
    incidentId, title: 'Zimmerbrand', canWrite: true, loaded: true, addJournal, rowOf: () => row, completeRow, openComposer,
  }))
  const other = enter('i2')
  await waitFor(() => expect(other.result.current.draft?.id).toBe('s1'))
  act(() => { other.result.current.filing('es1-j'); other.result.current.settle('unstored', 's1') })
  other.unmount()

  const named = enter('i1')
  await act(() => new Promise((r) => setTimeout(r)))
  expect(addJournal).not.toHaveBeenCalled()
  expect(openComposer).toHaveBeenCalledOnce()
  expect(box.removed).toEqual([])
  named.unmount()

  enter('i2', WRITTEN)
  await waitFor(() => expect(box.removed).toEqual(['s1']))
  expect(completeRow).toHaveBeenCalledOnce()
})

it('a share is filed also where localStorage cannot be read', async () => {
  box.items = [{ ...FIRST, incident: 'i1' }]
  const refused = () => { throw new DOMException('denied', 'SecurityError') }
  const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refused)
  const drop = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(refused)
  try {
    const addJournal = vi.fn(async () => STORED)
    renderHook(() => useSharedIn({
      incidentId: 'i1', title: 'Zimmerbrand', canWrite: true, loaded: true, addJournal, rowOf: () => undefined, completeRow: vi.fn(async () => true), openComposer: vi.fn(),
    }))
    await waitFor(() => expect(box.removed).toEqual(['s1']))
    expect(addJournal).toHaveBeenCalledOnce()
  } finally { read.mockRestore(); drop.mockRestore() }
})

it('a share whose filing was given up is taken up again by the Einsatz it names', async () => {
  box.items = [{ ...FIRST, incident: 'i1' }]
  const addJournal = vi.fn(async () => STORED)
  const enter = (incidentId: string) => renderHook(() => useSharedIn({ incidentId, title: 'Zimmerbrand', canWrite: true, loaded: true, addJournal, ...NO_ROW, openComposer: vi.fn() }))
  const other = enter('i2')
  await waitFor(() => expect(other.result.current.draft?.id).toBe('s1'))
  act(() => { other.result.current.filing('es1-j'); other.result.current.settle(false) })
  other.unmount()
  enter('i1')
  await waitFor(() => expect(box.removed).toEqual(['s1']))
  expect(addJournal).toHaveBeenCalledOnce()
})
