// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest'
import { useState } from 'react'
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { useCoordPicker, useCoordReadout } from './useCoordPicker'
import { liveValue, type LiveValue } from './liveValue'
import type { CoordPicker } from './useCoordPicker'
import type { LngLat, MapCamera } from '../types'

// The one rule this hook has to keep since 02.09.: a locked point ENDS on the next press of the
// button, it does not re-arm the crosshair. `set → aim` was the cycle that swallowed the map tap
// after a pick — the operator had read the coordinate, tapped the button to be done, and the map
// was silently aiming again.

const CENTER: LngLat = [7.55, 47.51]

/** the picker with its read-out, as the workspace and its read-out leaf use them together */
function usePickerAndReadout(pick: boolean) {
  const [camera] = useState(() => liveValue({ bearing: 0, center: CENTER, zoom: 17 }))
  const coord = useCoordPicker(pick)
  return { ...coord, readout: useCoordReadout(coord, camera) }
}

describe('useCoordPicker', () => {
  it('cycles off → aim → off from the button', () => {
    const { result } = renderHook(() => usePickerAndReadout(false))
    expect(result.current.mode).toBe('off')
    expect(result.current.readout).toBeNull()
    act(() => result.current.cycle())
    expect(result.current.mode).toBe('aim')
    // aiming with no cursor yet reads the map centre
    expect(result.current.readout).toEqual(CENTER)
    act(() => result.current.cycle())
    expect(result.current.mode).toBe('off')
  })

  it('ends a locked point on the button instead of aiming again', () => {
    const { result } = renderHook(() => usePickerAndReadout(false))
    act(() => result.current.cycle())
    act(() => { result.current.setPicked([7.6, 47.5]); result.current.setMode('set') })
    expect(result.current.readout).toEqual([7.6, 47.5])
    act(() => result.current.cycle())
    expect(result.current.mode).toBe('off')
    expect(result.current.readout).toBeNull()
    expect(result.current.picked).toBeNull()
  })

  it('drops straight into aim when the intake form asks for a map location', () => {
    const { result, rerender } = renderHook(({ pick }) => usePickerAndReadout(pick), { initialProps: { pick: false } })
    rerender({ pick: true })
    expect(result.current.mode).toBe('aim')
  })
})

// KP phone, 29.11.2026: the aim was state of the picker's host, IncidentWorkspace – every pointer
// move while aiming rendered the whole workspace. It is a store the read-out's leaf reads.
describe('useCoordPicker · the aim', () => {
  const readoutRendered = vi.fn()
  const hostRendered = vi.fn<(picker: CoordPicker) => void>()
  function Readout({ coord, camera }: { coord: CoordPicker; camera: LiveValue<MapCamera> }) {
    readoutRendered()
    const at = useCoordReadout(coord, camera)
    return <output>{at ? at.join(',') : 'none'}</output>
  }
  function Host({ camera }: { camera: LiveValue<MapCamera> }) {
    const coord = useCoordPicker(false)
    hostRendered(coord)
    return <Readout coord={coord} camera={camera} />
  }
  /** the picker as its host last rendered it */
  const picker = () => hostRendered.mock.lastCall![0]
  const shown = () => screen.getByRole('status').textContent
  afterEach(() => { cleanup(); hostRendered.mockClear() })

  it('renders the read-out per move, never its host; mouse-out falls back to the centre', () => {
    const camera = liveValue<MapCamera>({ bearing: 0, center: CENTER, zoom: 17 })
    render(<Host camera={camera} />)
    act(() => picker().cycle())
    const { setAim } = picker()
    hostRendered.mockClear(); readoutRendered.mockClear()
    for (let i = 0; i < 40; i++) act(() => setAim([7.5 + i / 1000, 47.5]))
    expect(hostRendered).not.toHaveBeenCalled()
    expect(readoutRendered).toHaveBeenCalledTimes(40)
    expect(shown()).toBe('7.539,47.5')
    act(() => setAim(null)) // the cursor left the map
    expect(shown()).toBe(CENTER.join(','))
    expect(hostRendered).not.toHaveBeenCalled()
  })

  it('a pick locks the point; the next aim starts without the old cursor', () => {
    const camera = liveValue<MapCamera>({ bearing: 0, center: CENTER, zoom: 17 })
    render(<Host camera={camera} />)
    act(() => picker().cycle())
    act(() => picker().setAim([7.6, 47.6]))
    // MapStage · onPick
    act(() => { picker().setPicked([7.6, 47.6]); picker().setAim(null); picker().setMode('set') })
    expect(shown()).toBe('7.6,47.6')
    act(() => picker().cycle()) // done
    act(() => picker().cycle()) // aim again
    expect(shown()).toBe(CENTER.join(','))
  })
})
