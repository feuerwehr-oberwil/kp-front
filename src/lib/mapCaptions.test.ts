// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { setMapSuppressedCaptions, useMapSuppressedCaptions } from './mapCaptions'

afterEach(() => { act(() => setMapSuppressedCaptions(new Set())) })

describe('mapCaptions – the Karte\'s hidden captions, for the plan twins', () => {
  it('a plan that mounts later reads the latest set', () => {
    act(() => setMapSuppressedCaptions(new Set(['e1', 'e2'])))
    const { result } = renderHook(() => useMapSuppressedCaptions())
    expect([...result.current]).toEqual(['e1', 'e2'])
  })

  it('renders its reader for a new set, not for an equal one', () => {
    let renders = 0
    const { result } = renderHook(() => { renders++; return useMapSuppressedCaptions() })
    const before = renders
    act(() => setMapSuppressedCaptions(new Set(['e1'])))
    expect(renders).toBe(before + 1)
    act(() => setMapSuppressedCaptions(new Set(['e1'])))
    expect(renders).toBe(before + 1)
    expect(result.current.has('e1')).toBe(true)
  })
})
