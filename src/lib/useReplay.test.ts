// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useReplay } from './useReplay'

describe('useReplay · at', () => {
  // the board stands its clocks at `at` (AtemschutzView · replayAt): a fold whose answer lands
  // after the exit must not stop the live board
  it('is the folded instant while replaying, and nothing after the exit – also for a late fold', () => {
    const ws = { entities: [], drawings: [], recent: [], layerState: [], timeline: [] }
    const { result } = renderHook(() => useReplay())
    act(() => result.current.setActive(true))
    act(() => result.current.onState(ws, 12_345))
    expect(result.current.at).toBe(12_345)
    act(() => { result.current.exit(); result.current.onState(ws, 23_456) })
    expect(result.current.at).toBeUndefined()
  })
})
