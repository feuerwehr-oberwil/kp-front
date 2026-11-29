// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useChangeTick } from './useChangeTick'

describe('useChangeTick', () => {
  it('steps once per commit whose read is new, not for the baseline or a repeat', () => {
    let value = 'a'
    const h = renderHook(({ on }: { on: boolean }) => useChangeTick(() => value, on), { initialProps: { on: true } })
    expect(h.result.current).toBe(0)
    h.rerender({ on: true })
    expect(h.result.current).toBe(0)
    value = 'b'
    h.rerender({ on: true })
    expect(h.result.current).toBe(1)
    h.rerender({ on: true })
    expect(h.result.current).toBe(1)
  })

  it('reads nothing while disabled, and then compares with the last read before', () => {
    let value = 'a', reads = 0
    const h = renderHook(({ on }: { on: boolean }) => useChangeTick(() => { reads++; return value }, on), { initialProps: { on: true } })
    h.rerender({ on: false })
    h.rerender({ on: false })
    expect(reads).toBe(1)
    h.rerender({ on: true })
    expect(h.result.current).toBe(0)
    h.rerender({ on: false })
    value = 'b'
    h.rerender({ on: true })
    expect(h.result.current).toBe(1)
  })
})
