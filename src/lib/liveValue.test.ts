// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { liveValue, useLiveValue } from './liveValue'

describe('liveValue', () => {
  it('renders its reader for a new value, not for the same one', () => {
    const store = liveValue<{ r: number } | null>(null)
    let renders = 0
    const { result } = renderHook(() => { renders++; return useLiveValue(store) })
    const before = renders
    const v = { r: 5 }
    act(() => store.set(v))
    act(() => store.set(v))
    expect(result.current).toBe(v)
    expect(renders).toBe(before + 1)
    act(() => store.set(null))
    expect(result.current).toBeNull()
  })

  it('a dropped subscriber hears nothing more', () => {
    const store = liveValue(0)
    let heard = 0
    const off = store.subscribe(() => { heard++ })
    store.set(1)
    off()
    store.set(2)
    expect(heard).toBe(1)
    expect(store.get()).toBe(2)
  })
})
