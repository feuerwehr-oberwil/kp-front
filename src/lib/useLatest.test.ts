// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useLatest } from './useLatest'

describe('useLatest', () => {
  it('holds the latest committed value, through the same ref', () => {
    const { result, rerender } = renderHook((p: { v: number }) => useLatest(p.v), { initialProps: { v: 1 } })
    const ref = result.current
    rerender({ v: 2 })
    expect(result.current).toBe(ref)
    expect(ref.current).toBe(2)
  })
})
