// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useJournalWriters, type UseJournalWritersInputs } from './useJournalWriters'
import { createUndoTimeline } from '../lib/undoTimeline'

vi.mock('../lib/ui', () => ({ toast: vi.fn(), undoToast: vi.fn(), confirmDialog: vi.fn() }))
vi.mock('../lib/alarm', async (load) => ({ ...await load<typeof import('../lib/alarm')>(), ensureNotifyPermission: vi.fn(async () => {}) }))

/** The writer over inert stubs; `pushEvent` and `emit` record the row and the audit. */
function writers() {
  const given = {
    pushEvent: vi.fn(), emit: vi.fn(), log: vi.fn(), mode: 'map' as const, timeline: [], running: true,
    undoHist: createUndoTimeline(), queueFiles: vi.fn(async () => true), uploadPhotoForRow: vi.fn(async () => true), journal: { stored: vi.fn(async () => true) }, composerOpenedAtRef: { current: null }, stepLabelRef: { current: null },
    incidentView: { center: [7.6, 47.5] }, doc: { entities: [], drawings: [] }, building: null, player: null,
    tacticalLocked: false, replayActive: false, activePlanId: 'modul6',
  } satisfies Partial<Omit<UseJournalWritersInputs, 'incidentView' | 'journal'>> & { journal: { stored: (id: string) => Promise<boolean> }; incidentView: { center: [number, number] } }
  const deps = new Proxy(given, {
    get: (t, k) => (k in t ? t[k as keyof typeof t] : (k === 'then' ? undefined : vi.fn())),
  }) as unknown as UseJournalWritersInputs
  const { result } = renderHook(() => useJournalWriters(deps))
  return { addJournal: result.current.addJournal, given }
}

// hunt 24.11.2026, tests-quality F4: a Meldung that moves an existing Pendenz's deadline. The
// tests started from a hand-built `op: 'note'` row, so the writer could mint a new item id – and
// audit a `reminder.create` for an item no row holds – without one of them going red.
describe('addJournal · a Meldung with a due time on an existing Pendenz', () => {
  it('writes the note on THAT item, and audits one `reminder.note` with its new deadline', async () => {
    const { addJournal, given } = writers()
    const dueAt = '2026-11-24T21:20:00.000Z'
    await addJournal({ text: 'Werkhof meldet 20 Minuten', noteFor: { id: 'p1' }, dueAt })
    expect(given.pushEvent).toHaveBeenCalledOnce()
    expect(given.pushEvent.mock.calls[0][0].reminder).toEqual({ op: 'note', id: 'p1', dueAt })
    const reminderEvents = given.emit.mock.calls.filter(([op]) => String(op).startsWith('reminder.'))
    expect(reminderEvents).toEqual([['reminder.note', { id: 'p1', dueAt }]])
  })
})

describe('addJournal · documents', () => {
  it('writes the row before it queues the documents, also when the device cannot store them', async () => {
    const { addJournal, given } = writers()
    given.queueFiles.mockResolvedValue(false)
    const { rowId: id } = await addJournal({ text: 'Lageplan', files: [new File(['x'], 'plan.pdf')] })
    expect(given.queueFiles).toHaveBeenCalledWith(id, [expect.objectContaining({ url: expect.stringContaining('blob:') })])
    expect(given.pushEvent).toHaveBeenCalledOnce()
    expect(given.pushEvent.mock.invocationCallOrder[0]).toBeLessThan(given.queueFiles.mock.invocationCallOrder[0])
  })
})

describe('addJournal · stored', () => {
  it.each(['nothing', 'the row', 'the picture', 'the document'])('says whether this device holds the row and all its files (refused: %s)', async (refused) => {
    const { addJournal, given } = writers()
    given.journal.stored.mockResolvedValue(refused !== 'the row')
    given.uploadPhotoForRow.mockResolvedValue(refused !== 'the picture')
    given.queueFiles.mockResolvedValue(refused !== 'the document')
    const { rowId, stored } = await addJournal({ text: '', photoUrls: ['blob:p'], files: [new File(['x'], 'plan.pdf')] })
    expect(await stored()).toBe(refused === 'nothing')
    expect(given.journal.stored).toHaveBeenCalledWith(rowId)
  })
})

it('addJournal notes on the row of a share how many files it was written with, and on no other row', async () => {
  const { addJournal, given } = writers()
  await addJournal({ rowId: 'es1-j', text: '', photoUrls: ['blob:p', 'blob:q'], files: [new File(['x'], 'plan.pdf')] })
  await addJournal({ text: '', photoUrls: ['blob:p'] })
  expect(given.pushEvent.mock.calls.map(([row]) => row.shared)).toEqual([{ photos: 2, files: 1 }, undefined])
})
