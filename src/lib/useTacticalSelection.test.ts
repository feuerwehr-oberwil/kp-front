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

// the readiness of one tool outlived it (Rechteck ready under Linie) and took the next Esc, 22.12.2026
describe('usePlacement · one thing in the hand', () => {
  const hook = () => renderHook(() => usePlacement<'pan' | 'line' | 'symbol' | 'shape'>('pan')).result
  const hand = (r: ReturnType<typeof hook>) => [r.current.tool, r.current.pending, r.current.pendingShape]

  it('another tool puts down what was ready', () => {
    const r = hook()
    act(() => { r.current.setPendingShape('square') })
    expect(hand(r)).toEqual(['shape', null, 'square'])
    act(() => { r.current.setTool('line') })
    expect(hand(r)).toEqual(['line', null, null])
    act(() => { r.current.setTool('symbol') })
    expect(hand(r)).toEqual(['symbol', null, null])
  })

  it('a symbol and a Form replace each other, whatever order the tool is armed in', () => {
    const r = hook()
    act(() => { r.current.setPendingShape('square'); r.current.setPending('Feuer', 'TLF'); r.current.setTool('symbol') })
    expect(hand(r)).toEqual(['symbol', 'Feuer', null])
    expect(r.current.pendingLabel).toBe('TLF')
    act(() => { r.current.setTool('shape'); r.current.setPending(null); r.current.setPendingShape('arrow') })
    expect(hand(r)).toEqual(['shape', null, 'arrow'])
  })
})
