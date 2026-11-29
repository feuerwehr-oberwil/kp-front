// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { usePlacement } from './useTacticalSelection'

// UX sweep 29.11.2026 #15: «Mehrere platzieren» belongs to the pick it was switched on for – on the
// Lage and the Plan alike, which share this hook
describe('usePlacement · «Mehrere platzieren»', () => {
  it('the next symbol or Form pick starts one-shot', () => {
    const { result } = renderHook(() => usePlacement<'select' | 'symbol' | 'shape'>('select'))
    act(() => { result.current.setPending('Feuer'); result.current.setPlaceLock(true) })
    expect(result.current.placeLock).toBe(true)
    act(() => { result.current.setPending('Rauch') })
    expect(result.current.placeLock).toBe(false)
    act(() => { result.current.setPlaceLock(true) })
    act(() => { result.current.setPending(null); result.current.setPendingShape('arrow') })
    expect(result.current.placeLock).toBe(false)
  })

  it('a pick may still start locked when its caller says so after it (the Gebäude\'s Durchgang)', () => {
    const { result } = renderHook(() => usePlacement<'pan' | 'symbol'>('pan'))
    act(() => { result.current.setPending('GB Ture Durchgang'); result.current.setPlaceLock(true) })
    expect(result.current.placeLock).toBe(true)
  })
})
