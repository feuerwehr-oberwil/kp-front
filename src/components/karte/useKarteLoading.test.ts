// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
import { OBJECTS_ROW, UNDERGROUND_ROW } from './useKarteLayers'
import { rowStates, useStartPill } from './useKarteLoading'

const native = vi.hoisted(() => ({ on: false }))
vi.mock('../../lib/nativePlatform', async (real) => ({ ...await real<object>(), isNativeApp: () => native.on }))

const nothingYet = { mapDrawn: false, objects: true, vehicles: true, layers: [] }
const pill = () => renderHook((p: Parameters<typeof useStartPill>[0]) => useStartPill(p), { initialProps: nothingYet })
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

beforeEach(() => { vi.useFakeTimers(); native.on = false })
afterEach(() => vi.useRealTimers())

it('names one missing thing at a time, map first, and is over once everything was there', () => {
  const { result, rerender } = pill()
  expect(result.current).toBeNull()
  wait(1000)
  expect(result.current).toBe(appConfig.copy.karte.loadingMap)
  rerender({ ...nothingYet, mapDrawn: true })
  expect(result.current).toContain(appConfig.copy.karte.layerObjects)
  rerender({ ...nothingYet, mapDrawn: true, objects: false })
  expect(result.current).toContain(appConfig.copy.layerPanel.builtin.fahrzeuge)
  rerender({ ...nothingYet, mapDrawn: true, objects: false, vehicles: false })
  expect(result.current).toBeNull()
  rerender({ ...nothingYet, mapDrawn: true })
  expect(result.current).toBeNull()
})

it('never shows on a start that is done at once', () => {
  const { result, rerender } = pill()
  rerender({ mapDrawn: true, objects: false, vehicles: false, layers: [] })
  wait(1000)
  expect(result.current).toBeNull()
})

it('says «on this device» only in the phone apps, and leaves out a layer the station does not have', () => {
  const ask = () => rowStates({ held: new Map(), objects: 'held', under: 'none', vehicles: true })
  expect([...ask()]).toEqual([[appConfig.gps.layerId, 'loading']])
  native.on = true
  expect(ask().get(OBJECTS_ROW)).toBe('held')
  expect(ask().has(UNDERGROUND_ROW)).toBe(false)
})
