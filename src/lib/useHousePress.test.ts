// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react'
import type { PointerEvent } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HOUSE_VIEW } from './house'
import { useHousePress } from './useHousePress'

const el = document.createElement('div')
el.setPointerCapture = () => {}
let near = false
const hands = { view: () => HOUSE_VIEW, isNear: () => near, under: (at: [number, number]) => at, hold: vi.fn(), zoomAt: vi.fn(), turn: vi.fn(), rest: vi.fn(), tap: vi.fn() }
const press = () => renderHook(() => useHousePress({ current: el }, hands)).result.current
const at = (pointerId: number, x: number, y: number, button = 0) => ({ pointerId, clientX: x, clientY: y, button, type: 'pointerup', currentTarget: el }) as unknown as PointerEvent<HTMLElement>

beforeEach(() => { near = false; vi.clearAllMocks() })
afterEach(cleanup)

it('one finger turns the whole house, and moves the plan when near; a small move is a tap', () => {
  const p = press()
  p.onPointerDown(at(1, 100, 100)); p.onPointerMove(at(1, 103, 100)); p.onPointerUp(at(1, 103, 100))
  expect(hands.tap).toHaveBeenCalledWith([103, 100])
  p.onPointerDown(at(1, 100, 100)); p.onPointerMove(at(1, 150, 100)); p.onPointerUp(at(1, 150, 100))
  expect(hands.turn).toHaveBeenCalledOnce()
  near = true
  p.onPointerDown(at(1, 100, 100)); p.onPointerMove(at(1, 150, 100)); p.onPointerUp(at(1, 150, 100))
  expect(hands.hold).toHaveBeenCalledWith([100, 100], [150, 100], 1)
  expect(hands.turn).toHaveBeenCalledOnce()
  expect(hands.tap).toHaveBeenCalledOnce()
})

it('two fingers hold what was between them, and the one that stays does not tap', () => {
  const p = press()
  p.onPointerDown(at(1, 100, 100)); p.onPointerDown(at(2, 200, 100)); p.onPointerMove(at(2, 300, 100))
  expect(hands.hold).toHaveBeenCalledWith([150, 100], [200, 100], 2, HOUSE_VIEW.turn)
  p.onPointerUp(at(2, 300, 100)); p.onPointerUp(at(1, 100, 100))
  expect(hands.tap).not.toHaveBeenCalled()
  expect(hands.rest).toHaveBeenCalledOnce()
})

it('small steps of a trackpad come near; only the way out goes back to the whole house', () => {
  press()
  el.dispatchEvent(new WheelEvent('wheel', { deltaY: -2, ctrlKey: true, cancelable: true }))
  expect(hands.zoomAt.mock.calls[0][1]).toBeGreaterThan(1)
  expect(hands.rest).not.toHaveBeenCalled()
  el.dispatchEvent(new WheelEvent('wheel', { deltaY: 2, ctrlKey: true, cancelable: true }))
  expect(hands.rest).toHaveBeenCalledOnce()
  el.dispatchEvent(new WheelEvent('wheel', { deltaX: 9, cancelable: true }))
  expect(hands.zoomAt).toHaveBeenCalledTimes(2)
})
