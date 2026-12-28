// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** a map that fires what the test says, when it says it */
const fake = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...a: unknown[]) => void>>()
  const at = (type: string) => listeners.get(type) ?? listeners.set(type, new Set()).get(type)!
  const map = {
    style: undefined as object | undefined,
    getStyle: () => map.style,
    once: (type: string, fn: () => void) => { at(type).add(fn) },
    off: (type: string, fn: () => void) => { at(type).delete(fn) },
    triggerRepaint: vi.fn(),
    fire: (type: string) => { for (const fn of [...at(type)]) { at(type).delete(fn); fn() } },
    reset: () => { listeners.clear(); map.style = undefined; map.triggerRepaint.mockReset() },
  }
  return map
})
vi.mock('react-map-gl/maplibre', () => ({ useMap: () => ({ current: { getMap: () => fake } }) }))

import { useMapOpening } from './useMapOpening'

beforeEach(() => { vi.useFakeTimers(); fake.reset() })
afterEach(() => { vi.useRealTimers() })
const open = () => {
  const styled = vi.fn(), whole = vi.fn()
  const { unmount, rerender } = renderHook(({ loaded }) => useMapOpening(styled, loaded, whole), { initialProps: { loaded: false } })
  return { styled, whole, unmount, load: () => { rerender({ loaded: true }) } }
}

describe('useMapOpening', () => {
  it('tells the style before any tile, also when it had loaded already', () => {
    const { styled, whole } = open()
    expect(styled).not.toHaveBeenCalled()
    act(() => fake.fire('style.load'))
    expect(styled).toHaveBeenCalledExactlyOnceWith(fake)
    expect(whole).not.toHaveBeenCalled()

    fake.style = {}
    expect(open().styled).toHaveBeenCalledOnce()
  })

  it('does not take the idle of a map whose sources are still on their way for the whole picture', () => {
    const { whole, load } = open()
    act(() => { fake.fire('style.load'); fake.fire('idle') }) // only the base is in: loaded, at rest, no drawings
    load()
    act(() => fake.fire('idle'))
    expect(whole).not.toHaveBeenCalled()
    act(() => { vi.runAllTimers() })                          // the commit after `load`
    expect(fake.triggerRepaint).toHaveBeenCalledOnce()        // a map at rest would draw no frame, so no idle
    act(() => fake.fire('idle'))
    expect(whole).toHaveBeenCalledOnce()
    act(() => fake.fire('idle'))
    expect(whole).toHaveBeenCalledOnce()
  })

  it('says nothing for a map that went away', () => {
    const { whole, unmount, load } = open()
    load()
    unmount()
    vi.runAllTimers()
    fake.fire('idle')
    expect(whole).not.toHaveBeenCalled()
  })
})
