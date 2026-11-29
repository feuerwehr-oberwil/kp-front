// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { TYPED_IDLE_MS, landTyped, showTyped, takeTypedAt, useLandsDraft, useTypedEntity, useTypedWriter } from './liveText'
import type { Doc } from './workspace'
import type { Entity } from '../types'

const a = { id: 'a', kind: 'note', coord: [7.6, 47.5], label: 'Alt' } as Entity
const b = { id: 'b', kind: 'note', coord: [7.61, 47.5], label: 'Beta' } as Entity

let reset = 0
afterEach(() => {
  cleanup()
  // a draft outlives its writer (below): the next Einsatz's writer drops it
  renderHook(() => useTypedWriter(`reset ${++reset}`, () => {}))
  cleanup()
  takeTypedAt()
  vi.useRealTimers()
})

type Write = (update: (d: Doc) => Doc) => void

describe('liveText', () => {
  it('one marker wakes only for a draft of its own entity', () => {
    let renders = 0
    const { result } = renderHook(() => { renders++; return useTypedEntity(b) })
    const before = renders
    act(() => { showTyped({ of: 'entity', id: 'a', patch: { label: 'Wasser' } }) })
    expect(renders).toBe(before)
    act(() => { showTyped({ of: 'entity', id: 'b', patch: { label: 'Beta 2' } }) })
    expect(result.current.label).toBe('Beta 2')
  })

  it('a land writes the draft once, onto the document as it is then, and clears it', () => {
    const write = vi.fn<(update: (d: Doc) => Doc) => void>()
    renderHook(() => useTypedWriter('e1', write))
    const { result } = renderHook(() => useTypedEntity(a))
    landTyped()
    expect(write).not.toHaveBeenCalled()
    act(() => { showTyped({ of: 'entity', id: 'a', patch: { label: 'Wasser ab 14:20' } }) })
    act(() => { landTyped() })
    expect(write).toHaveBeenCalledTimes(1)
    // another device's edit of another field meanwhile stays; an entity that is gone stays gone
    const doc = { entities: [{ ...a, color: '#e8392b' }], drawings: [] } as unknown as Doc
    expect(write.mock.calls[0][0](doc).entities).toEqual([{ ...a, color: '#e8392b', label: 'Wasser ab 14:20' }])
    expect(write.mock.calls[0][0]({ entities: [], drawings: [] } as unknown as Doc).entities).toEqual([])
    expect(result.current).toBe(a)
    act(() => { landTyped() })
    expect(write).toHaveBeenCalledTimes(1)
  })

  // the sync's own hide listener (useIncidentSync) is a plain one on the document: it must find
  // the draft written AND the save effect that write triggers already run
  it('the app going to the background writes the draft and runs its effects before any other listener', () => {
    const seen: string[] = []
    const { result } = renderHook(() => {
      const [label, setLabel] = useState('Alt')
      useLandsDraft(() => { if (label === 'Alt') setLabel('Wasser') })
      useEffect(() => { seen.push(`saved ${label}`) }, [label])
      return label
    })
    const later = () => { seen.push('keepalive') }
    document.addEventListener('visibilitychange', later)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    act(() => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })) })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    document.removeEventListener('visibilitychange', later)
    expect(result.current).toBe('Wasser')
    expect(seen).toEqual(['saved Alt', 'saved Wasser', 'keepalive'])
  })

  // review of #907: a crash mid-edit lost the whole open edit; on main a pause had saved it
  it('a pause in typing writes the draft: once, TYPED_IDLE_MS after the last key', () => {
    vi.useFakeTimers()
    const write = vi.fn<Write>()
    renderHook(() => useTypedWriter('e1', write))
    act(() => { showTyped({ of: 'entity', id: 'a', patch: { label: 'W' } }) })
    act(() => { vi.advanceTimersByTime(TYPED_IDLE_MS - 1) })
    act(() => { showTyped({ of: 'entity', id: 'a', patch: { label: 'Wa' } }) })
    act(() => { vi.advanceTimersByTime(TYPED_IDLE_MS - 1) })
    expect(write).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0][0]({ entities: [a], drawings: [] } as unknown as Doc).entities[0].label).toBe('Wa')
    act(() => { vi.advanceTimersByTime(TYPED_IDLE_MS) })
    expect(write).toHaveBeenCalledTimes(1)
  })

  // review of #907: an Einsatz switch took the writer down before the field's end ran, and that
  // end cleared the draft unsaved
  it('a draft its writer outlived is kept: a writer of its Einsatz lands it after a pause', () => {
    vi.useFakeTimers()
    const gone = vi.fn<Write>()
    const first = renderHook(() => useTypedWriter('e1', gone))
    act(() => { showTyped({ of: 'entity', id: 'a', patch: { label: 'Wasser' } }) })
    first.unmount()
    act(() => { landTyped() })
    expect(gone).not.toHaveBeenCalled()
    expect(renderHook(() => useTypedEntity(a)).result.current.label).toBe('Wasser')
    const again = vi.fn<Write>()
    renderHook(() => useTypedWriter('e1', again))
    expect(again).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(TYPED_IDLE_MS) })
    expect(again).toHaveBeenCalledTimes(1)
  })

  it('…and a writer of another Einsatz drops it', () => {
    vi.useFakeTimers()
    const first = renderHook(() => useTypedWriter('e1', () => {}))
    act(() => { showTyped({ of: 'entity', id: 'a', patch: { label: 'Wasser' } }) })
    first.unmount()
    const other = vi.fn<Write>()
    renderHook(() => useTypedWriter('e2', other))
    act(() => { vi.advanceTimersByTime(TYPED_IDLE_MS) })
    expect(other).not.toHaveBeenCalled()
    expect(renderHook(() => useTypedEntity(a)).result.current).toBe(a)
  })

  // review of #907: a close on another device rejects an edit dated after it, and a land comes
  // after its last key
  it('a land dates its save at its last key – once, and not for an object that is gone', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    let doc = { entities: [a], drawings: [] } as unknown as Doc
    renderHook(() => useTypedWriter('e1', (update) => { doc = update(doc) }))
    act(() => { showTyped({ of: 'entity', id: 'a', patch: { label: 'Wasser' } }) })
    vi.setSystemTime(1_005_000)
    act(() => { landTyped() })
    expect(doc.entities[0].label).toBe('Wasser')
    expect(takeTypedAt()).toBe(1_000_000)
    expect(takeTypedAt()).toBeUndefined()
    doc = { entities: [], drawings: [] } as unknown as Doc
    act(() => { showTyped({ of: 'entity', id: 'a', patch: { label: 'Wasser ab' } }) })
    act(() => { landTyped() })
    expect(takeTypedAt()).toBeUndefined()
  })
})
