// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { sameProps, useSteadyProps } from './steadyProps'

describe('sameProps', () => {
  it('matches by identity, with two empty arrays the same', () => {
    const f = () => 1
    expect(sameProps({ a: 1, f, list: [] as number[] }, { a: 1, f, list: [] })).toBe(true)
    expect(sameProps({ list: [1] }, { list: [1] })).toBe(false)
    expect(sameProps({ a: 1 }, { a: 2 })).toBe(false)
    expect(sameProps<{ a: number; b?: number }>({ a: 1 }, { a: 1, b: undefined })).toBe(false)
  })

  it('compares a `deep` prop one level down', () => {
    expect(sameProps({ badge: { c: 'red' } }, { badge: { c: 'red' } }, ['badge'])).toBe(true)
    expect(sameProps({ badge: { c: 'red' } }, { badge: { c: 'blue' } }, ['badge'])).toBe(false)
    expect(sameProps({ badge: { c: 'red' } }, { badge: { c: 'red' } })).toBe(false)
  })
})

describe('useSteadyProps', () => {
  it('keeps every handler one identity, calling the latest; data and `live` functions pass through', () => {
    const h = renderHook(({ n }: { n: number }) => useSteadyProps({ n, get: () => n, isVisible: () => n > 1 }, ['isVisible']), { initialProps: { n: 1 } })
    const first = h.result.current
    h.rerender({ n: 2 })
    const next = h.result.current
    expect(next.get).toBe(first.get)
    expect(next.get()).toBe(2)
    expect(next.isVisible).not.toBe(first.isVisible)
    expect(next.n).toBe(2)
    expect(sameProps({ ...first, n: 2, isVisible: next.isVisible }, next)).toBe(true)
  })

  it('a handler that goes away changes the props', () => {
    const h = renderHook(({ on }: { on: boolean }) => useSteadyProps({ onX: on ? () => 'x' : undefined }), { initialProps: { on: true } })
    const before = h.result.current
    h.rerender({ on: false })
    expect(h.result.current.onX).toBeUndefined()
    expect(sameProps(before, h.result.current)).toBe(false)
  })
})
