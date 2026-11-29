// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useKept } from './useKept'

const sameLength = (a: number[], b: number[]) => a.length === b.length

describe('useKept', () => {
  it('keeps the first identity while `same` holds, takes a changed value at once', () => {
    const first = [1, 2]
    const hook = renderHook(({ v }) => useKept(v, sameLength), { initialProps: { v: first } })
    hook.rerender({ v: [3, 4] })
    expect(hook.result.current).toBe(first)
    const longer = [1, 2, 3]
    hook.rerender({ v: longer })
    expect(hook.result.current).toBe(longer)
  })

  it('compares with what it returned, not with the value before', () => {
    // a «same» step after a «same» step: the third value is judged against the kept first one
    const same = (a: number, b: number) => Math.abs(a - b) < 2
    const hook = renderHook(({ v }) => useKept(v, same), { initialProps: { v: 0 } })
    hook.rerender({ v: 1 })
    hook.rerender({ v: 2 })
    expect(hook.result.current).toBe(2)
  })
})
