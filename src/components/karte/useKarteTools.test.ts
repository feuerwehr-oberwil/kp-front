// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/useLineProfile', () => ({ useLineProfile: () => ({ profile: null, loading: false }) }))
import { useKarteTools } from './useKarteTools'

// UX sweep 29.11.2026 #10 (owner pick B): putting Messen down keeps the measurement – the Lage's and
// the Plan's rule (MapToolDocks · Messen, usePlanMeasure); «Leeren» is the one wipe
describe('useKarteTools · Messen', () => {
  it('the dock\'s ✕, the tool again or another tool keep the path; armed again it shows it', () => {
    const { result } = renderHook(() => useKarteTools(null))
    const at = () => [7.5, 47.5] as [number, number]
    act(() => { result.current.toggleTool('measure', at) })
    act(() => { result.current.measure.setPath(() => [[7.5, 47.5], [7.51, 47.5]]) })
    act(() => { result.current.toggleTool('measure', at) }) // the ✕ and the tool again
    act(() => { result.current.toggleTool('layers', at) })
    act(() => { result.current.toggleTool('measure', at) })
    expect(result.current.tool).toBe('measure')
    expect(result.current.measure.path).toEqual([[7.5, 47.5], [7.51, 47.5]])
  })
})
