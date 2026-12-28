// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useMovedRow } from './useMovedRow'

const all = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
const start = new Map([['a', 'frei'], ['b', 'frei'], ['c', 'frei']])
const listRef = { current: null }
const mount = () => renderHook(
  ({ states, shown, on }) => useMovedRow(states, shown, on, listRef).moved,
  { initialProps: { states: start, shown: all, on: true } },
)
const with_ = (...ids: string[]) => new Map([...start, ...ids.map((id) => [id, 'present'] as const)])

describe('useMovedRow', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('names the one row that moved, for 4 s', () => {
    const { result, rerender } = mount()
    expect(result.current).toBeNull()
    rerender({ states: with_('b'), shown: all, on: true })
    expect(result.current).toBe('b')
    act(() => { vi.advanceTimersByTime(4000) })
    expect(result.current).toBeNull()
  })

  it('names none when several move at once', () => {
    const { result, rerender } = mount()
    rerender({ states: with_('a', 'b'), shown: all, on: true })
    expect(result.current).toBeNull()
  })

  it('a row that moved while hidden, or while the list was not grouped, has not moved when it shows', () => {
    const { result, rerender } = mount()
    rerender({ states: with_('b'), shown: [all[0]], on: true })
    rerender({ states: with_('b'), shown: all, on: true })
    expect(result.current).toBeNull()
    rerender({ states: with_('b', 'c'), shown: all, on: false })
    rerender({ states: with_('b', 'c'), shown: all, on: true })
    expect(result.current).toBeNull()
  })
})
