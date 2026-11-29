// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { landTyped, showTyped, useLandsOnHide, useTypedEntity, useTypedWriter } from './liveText'
import type { Doc } from './workspace'
import type { Entity } from '../types'

const a = { id: 'a', kind: 'note', coord: [7.6, 47.5], label: 'Alt' } as Entity
const b = { id: 'b', kind: 'note', coord: [7.61, 47.5], label: 'Beta' } as Entity

afterEach(() => { landTyped(); cleanup() })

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
    renderHook(() => useTypedWriter(write))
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
      useLandsOnHide(() => { if (label === 'Alt') setLabel('Wasser') })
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
})
