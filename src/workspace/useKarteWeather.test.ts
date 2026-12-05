// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

vi.mock('../lib/useWeatherLayer', () => ({
  useWeatherLayer: () => ({ data: { enabled: true, generated_at: null, radar: null }, now: 0 }),
}))

import { loadPrefs, savePrefs } from '../lib/prefs'
import { einsatzRadarStore, useKarteWeather } from './useKarteWeather'

// The Ebenen quick-taps reach the radar (10.10.2026, owner: «Standard» must not show the radar):
// IncidentWorkspace · resetLayers / setAllLayers(false) call `setRadar(false)`.

beforeEach(() => savePrefs({}))

describe('useKarteWeather · setRadar', () => {
  it('switches the radar off and remembers it on the device, and its own toggle still works', () => {
    savePrefs({ weatherRadarIn: 'e1' })
    const { result } = renderHook(() => useKarteWeather(true, einsatzRadarStore('e1')))
    expect(result.current.radarOn).toBe(true)
    act(() => result.current.setRadar(false))
    expect(result.current.radarOn).toBe(false)
    expect(loadPrefs().weatherRadarIn).toBeUndefined()
    act(() => result.current.toggleRadar())
    expect(result.current.radarOn).toBe(true)
    expect(loadPrefs().weatherRadarIn).toBe('e1')
  })

  it('leaves an already-off radar (and its pref) alone', () => {
    const { result } = renderHook(() => useKarteWeather(true, einsatzRadarStore('e1')))
    act(() => result.current.setRadar(false))
    expect(result.current.radarOn).toBe(false)
    expect(loadPrefs()).toEqual({})
  })
})

// owner, 22.10.2026: a radar switched on in one Einsatz opened every later one with its playback bar
describe('einsatzRadarStore', () => {
  it('keeps the radar for its own Einsatz only; the transparency is the device\'s', () => {
    const first = renderHook(() => useKarteWeather(true, einsatzRadarStore('e1')))
    act(() => first.result.current.toggleRadar())
    const row = first.result.current.row!
    act(() => { row.opacity.set(40); row.saveOpacity() })
    expect(renderHook(() => useKarteWeather(true, einsatzRadarStore('e1'))).result.current.radarOn).toBe(true)
    const next = renderHook(() => useKarteWeather(true, einsatzRadarStore('e2'))).result.current
    expect(next.radarOn).toBe(false)
    expect(next.row?.opacity.get()).toBe(40)
  })
})

// KP phone, 29.11.2026: every step of the transparency slider rendered the host (IncidentWorkspace)
// and wrote the prefs cookie. A step is a store write now; the gesture's end remembers it.
describe('useKarteWeather · the radar transparency', () => {
  it('moves without rendering its host and is remembered once the gesture ends', () => {
    savePrefs({ weatherRadarIn: 'e1' })
    let renders = 0
    const { result } = renderHook(() => { renders++; return useKarteWeather(true, einsatzRadarStore('e1')) })
    const row = result.current.row!
    renders = 0
    act(() => { for (let v = 70; v >= 30; v -= 5) row.opacity.set(v) })
    expect(renders).toBe(0)
    expect(loadPrefs().weatherRadarOpacity).toBeUndefined()
    act(() => row.saveOpacity())
    expect(loadPrefs().weatherRadarOpacity).toBe(30)
    expect(renders).toBe(0)
  })
})

describe('useKarteWeather · saveOpacity', () => {
  // it runs at a gesture's end AND when the slider goes (LayerPanel · RadarOpacity): closing Ebenen
  // after a finished drag must not write the prefs cookie a second time
  it('writes only a value not yet remembered', () => {
    const saves: { opacity?: number }[] = []
    const store = { load: () => ({ on: true, opacity: 75 }), save: (p: { opacity?: number }) => { saves.push(p) } }
    const { result } = renderHook(() => useKarteWeather(true, store))
    const row = result.current.row!
    act(() => row.saveOpacity())
    act(() => { row.opacity.set(40); row.saveOpacity(); row.saveOpacity() })
    expect(saves).toEqual([{ opacity: 40 }])
  })
})
