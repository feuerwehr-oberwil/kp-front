// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { usePlanRemoval } from './usePlanRemoval'
import * as ui from '../lib/ui'
import type { BoardAnno, LineAttachment } from '../types'

vi.mock('../lib/ui', () => ({ toast: vi.fn(), confirmDialog: vi.fn(async () => true), undoToast: vi.fn() }))

const onObject = (id: string): LineAttachment => ({ target: { kind: 'object', id }, routing: 'direct' })
const tlf: BoardAnno = { id: 'a', kind: 'symbol', x: 0.1, y: 0.1, label: 'TLF' }
const other: BoardAnno = { id: 'b', kind: 'symbol', x: 0.9, y: 0.9, label: 'HRB' }
const hose = (id: string, over: Partial<BoardAnno> = {}): BoardAnno => ({ id, kind: 'draw', pts: [[0.2, 0.2], [0.5, 0.5]], ...over })

// The Plan's removals over a live list the commit stub applies to.
function setup(annos: BoardAnno[], selIds: string[] = []) {
  let live = annos
  const commit = vi.fn((next: BoardAnno[]) => { live = next })
  const remove = vi.fn((id: string) => { live = live.filter((a) => a.id !== id) })
  // the ↶ caption a removal lays – the delete rule names its step there, never in a toast
  const onStepLabel = vi.fn()
  const { result } = renderHook(() => usePlanRemoval({
    readOnly: false, tool: 'pan', annos, renderAnnos: annos, selId: null, setSelId: vi.fn(), selIds, setSelIds: vi.fn(),
    barIds: selIds, remove, commit, emit: vi.fn(), log: vi.fn(), activeId: 'p1', onStepLabel,
  }))
  return { result, commit, remove, onStepLabel, live: () => live }
}

// unmount every hook: a mounted one keeps its Delete listener on window for the next test
afterEach(() => { cleanup(); vi.clearAllMocks() })

// Owner 14.11.2026, Lage ↔ Plan parity with useMapActions · deleteEntity: a symbol that Leitungen
// hang on asks first; either answer is ONE write (one ↶ step), nothing joined asks nothing.
describe('Plan delete — the joined-lines card', () => {
  const annos = () => [tlf, other, hose('h1', { startAttachment: onObject('a') }), hose('h2', { startAttachment: onObject('b'), endAttachment: onObject('a') }), hose('free')]

  it('nothing joined: no card, one step', async () => {
    const { result, remove, live } = setup([tlf, hose('free')])
    await act(async () => { await result.current.removeWithConnections(tlf) })
    expect(ui.confirmDialog).not.toHaveBeenCalled()
    expect(remove).toHaveBeenCalledTimes(1)
    expect(live().map((a) => a.id)).toEqual(['free'])
  })

  it('«Nur Symbol»: the lines stay, their ends let go – one commit', async () => {
    const { result, commit, live } = setup(annos())
    await act(async () => { await result.current.removeWithConnections(tlf) })
    expect(vi.mocked(ui.confirmDialog).mock.calls[0][0]).toMatchObject({ title: 'TLF hat 2 Leitungen' })
    expect(commit).toHaveBeenCalledTimes(1)
    expect(live().map((a) => a.id)).toEqual(['b', 'h1', 'h2', 'free'])
    expect(live().find((a) => a.id === 'h1')?.startAttachment).toBeUndefined()
  })

  it('«Mit Leitungen»: the symbol and every line on it go in one commit', async () => {
    vi.mocked(ui.confirmDialog).mockResolvedValueOnce('alt' as never)
    const { result, commit, onStepLabel, live } = setup(annos())
    let went: boolean | undefined
    await act(async () => { went = await result.current.removeWithConnections(tlf) })
    expect(went).toBe(true)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(live().map((a) => a.id)).toEqual(['b', 'free'])
    expect(onStepLabel).toHaveBeenLastCalledWith('TLF und 2 Leitungen entfernt')
    expect(ui.toast).not.toHaveBeenCalled()
  })

  it('Abbrechen: nothing is written', async () => {
    vi.mocked(ui.confirmDialog).mockResolvedValueOnce(false)
    const { result, commit, remove } = setup(annos())
    let went: boolean | undefined
    await act(async () => { went = await result.current.removeWithConnections(tlf) })
    expect(went).toBe(false)
    expect(commit).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('a group asks once (the Delete key), the lines counted over all of it', async () => {
    vi.mocked(ui.confirmDialog).mockResolvedValueOnce('alt' as never)
    const { commit, onStepLabel, live } = setup(annos(), ['a', 'b'])
    // the Delete key runs deleteSelection (the bar is on the group) → deleteGroup
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' })) })
    expect(ui.confirmDialog).toHaveBeenCalledTimes(1)
    expect(vi.mocked(ui.confirmDialog).mock.calls[0][0]).toMatchObject({ title: 'Auswahl hat 2 Leitungen', confirmLabel: 'Nur Auswahl' })
    expect(commit).toHaveBeenCalledTimes(1)
    expect(live().map((a) => a.id)).toEqual(['free'])
    expect(onStepLabel).toHaveBeenLastCalledWith('2 Objekte und 2 Leitungen entfernt')
    expect(ui.toast).not.toHaveBeenCalled()
  })
})

// lead's Sol check of #888: the «Leitungen» card stood open while the sheet changed – the removal
// must read the sheet as it is when the card is answered, or write nothing
describe('Plan delete — the sheet changed while the card was open', () => {
  const joined = () => [tlf, other, hose('h1', { startAttachment: onObject('a') })]
  /** the hook over a sheet the test can change while the card waits */
  const mounted = (initial: BoardAnno[]) => {
    const commit = vi.fn(), remove = vi.fn(), log = vi.fn()
    const hook = renderHook((p: { annos: BoardAnno[]; readOnly?: boolean; selIds?: string[] }) => usePlanRemoval({
      readOnly: p.readOnly ?? false, tool: 'pan', annos: p.annos, renderAnnos: p.annos, selId: null, setSelId: vi.fn(), selIds: p.selIds ?? [], setSelIds: vi.fn(),
      barIds: p.selIds ?? [], remove, commit, emit: vi.fn(), log, activeId: 'p1',
    }), { initialProps: { annos: initial } as { annos: BoardAnno[]; readOnly?: boolean; selIds?: string[] } })
    return { ...hook, commit, remove, log }
  }
  /** hold the card open; `answer` resolves it */
  const holdCard = () => {
    let answer: (v: boolean | 'alt') => void = () => {}
    vi.mocked(ui.confirmDialog).mockImplementationOnce(() => new Promise((r) => { answer = r }) as never)
    return (v: boolean | 'alt') => answer(v)
  }

  it('the object went: nothing is written', async () => {
    const answer = holdCard()
    const { result, rerender, commit, remove, log } = mounted(joined())
    let went: Promise<boolean> = Promise.resolve(true)
    act(() => { went = result.current.removeWithConnections(tlf) })
    rerender({ annos: [other, hose('h1')] })
    await act(async () => { answer('alt'); expect(await went).toBe(false) })
    expect(commit).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled(); expect(log).not.toHaveBeenCalled()
  })

  it.each([['one object', undefined], ['a group', ['a', 'b']]] as const)('the sheet was locked: nothing is written (%s)', async (_, group) => {
    const answer = holdCard()
    const annos = joined()
    const selIds = group && [...group]
    const { rerender, result, commit, remove, log } = mounted(annos)
    rerender({ annos, selIds })
    act(() => {
      if (group) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }))
      else void result.current.removeWithConnections(tlf)
    })
    expect(ui.confirmDialog).toHaveBeenCalledTimes(1)
    rerender({ annos, selIds, readOnly: true }) // the Einsatz was closed, or the Wiedergabe runs
    await act(async () => { answer('alt'); await Promise.resolve() })
    expect(commit).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled(); expect(log).not.toHaveBeenCalled()
  })

  it('another object changed meanwhile: the write keeps that change', async () => {
    const answer = holdCard()
    const { result, rerender, commit } = mounted(joined())
    let went: Promise<boolean> = Promise.resolve(false)
    act(() => { went = result.current.removeWithConnections(tlf) })
    const moved = { ...other, x: 0.5 }
    rerender({ annos: [tlf, moved, hose('h1', { startAttachment: onObject('a') })] })
    await act(async () => { answer('alt'); expect(await went).toBe(true) })
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit.mock.calls[0][0]).toEqual([moved])
  })

  it('a group: another object changed meanwhile – the write keeps that change', async () => {
    let answer: (v: boolean | 'alt') => void = () => {}
    vi.mocked(ui.confirmDialog).mockImplementationOnce(() => new Promise((r) => { answer = r }) as never)
    const third: BoardAnno = { id: 'c', kind: 'symbol', x: 0.3, y: 0.3, label: 'ADL' }
    const sheet = [tlf, other, third, hose('h1', { startAttachment: onObject('a') })]
    const commit = vi.fn()
    const { rerender } = renderHook((p: { annos: BoardAnno[] }) => usePlanRemoval({
      readOnly: false, tool: 'pan', annos: p.annos, renderAnnos: p.annos, selId: null, setSelId: vi.fn(), selIds: ['a', 'b'], setSelIds: vi.fn(),
      barIds: ['a', 'b'], remove: vi.fn(), commit, emit: vi.fn(), log: vi.fn(), activeId: 'p1',
    }), { initialProps: { annos: sheet } })
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })) })
    const moved = { ...third, x: 0.6 }
    rerender({ annos: [tlf, other, moved, hose('h1', { startAttachment: onObject('a') })] })
    await act(async () => { answer('alt') })
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit.mock.calls[0][0]).toEqual([moved])
  })
})

// lead's Sol check of #888: a selection hidden under an armed tool is never the Delete key's target
describe('Plan delete — the key under an armed tool', () => {
  it('Delete removes nothing while a tool is armed', () => {
    const remove = vi.fn(), commit = vi.fn()
    renderHook(() => usePlanRemoval({
      readOnly: false, tool: 'line', annos: [tlf], renderAnnos: [tlf], selId: 'a', setSelId: vi.fn(), selIds: [], setSelIds: vi.fn(),
      barIds: [], remove, commit, emit: vi.fn(), log: vi.fn(), activeId: 'p1',
    }))
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })) })
    expect(remove).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled()
  })
})
