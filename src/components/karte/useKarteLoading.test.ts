// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
import { HELD_REGISTERS } from '../../lib/api/stationReference'
import { OBJECTS_ROW, UNDERGROUND_ROW } from './useKarteLayers'
import { rowStates, useStartPill } from './useKarteLoading'

const nothingYet = { mapDrawn: false, objects: true, underground: true, vehicles: true, layers: [] }
const pill = () => renderHook((p: Parameters<typeof useStartPill>[0]) => useStartPill(p), { initialProps: nothingYet })
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => vi.useRealTimers())

it('names one missing thing at a time, map first, and is over once everything was there', () => {
  const { result, rerender } = pill()
  expect(result.current).toBeNull()
  wait(1000)
  expect(result.current).toBe(appConfig.copy.karte.loadingMap)
  rerender({ ...nothingYet, mapDrawn: true })
  expect(result.current).toContain(appConfig.copy.karte.layerObjects)
  rerender({ ...nothingYet, mapDrawn: true, objects: false })
  expect(result.current).toContain(appConfig.copy.karte.layerUnderground)
  rerender({ ...nothingYet, mapDrawn: true, objects: false, underground: false })
  expect(result.current).toContain(appConfig.copy.layerPanel.builtin.fahrzeuge)
  rerender({ ...nothingYet, mapDrawn: true, objects: false, underground: false, vehicles: false })
  expect(result.current).toBeNull()
  rerender({ ...nothingYet, mapDrawn: true })
  expect(result.current).toBeNull()
})

it('never shows on a start that is done at once', () => {
  const { result, rerender } = pill()
  rerender({ mapDrawn: true, objects: false, underground: false, vehicles: false, layers: [] })
  wait(1000)
  expect(result.current).toBeNull()
})

it('ends after half a minute when the map never comes', () => {
  const { result } = pill()
  wait(29_000)
  expect(result.current).toBe(appConfig.copy.karte.loadingMap)
  wait(2_000)
  expect(result.current).toBeNull()
})

it('says «on this device» only for a copy the device really has, and nothing for a register the station lacks', () => {
  const words = (held: [string, 'held' | 'missing'][], under: 'ok' | 'none' = 'ok') => rowStates({ held: new Map(held), objects: 'ok', under, vehicles: true })
  expect(words([]).has(OBJECTS_ROW)).toBe(false)
  expect(words([]).get(appConfig.gps.layerId)).toBe('loading')
  const stored = words([[HELD_REGISTERS.objects, 'held'], [HELD_REGISTERS.underground, 'missing']])
  expect([stored.get(OBJECTS_ROW), stored.get(UNDERGROUND_ROW)]).toEqual(['held', 'missing'])
  expect(words([[HELD_REGISTERS.underground, 'missing']], 'none').has(UNDERGROUND_ROW)).toBe(false)
})
