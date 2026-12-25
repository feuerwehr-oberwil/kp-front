// @vitest-environment jsdom
import { act, fireEvent, renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useHeldWhilePressed } from './useHeldWhilePressed'

it('holds a named change while a pointer is down, also after the first of two lifts', async () => {
  const { result, rerender } = renderHook(({ v }) => useHeldWhilePressed(v, (was) => was === 'grid'), { initialProps: { v: 'grid' } })
  act(() => { fireEvent.pointerDown(document.body, { pointerId: 1, isPrimary: true }); fireEvent.pointerDown(document.body, { pointerId: 2, isPrimary: false }) })
  rerender({ v: 'stack' })
  expect(result.current).toBe('grid')
  act(() => { fireEvent.pointerUp(document.body, { pointerId: 1 }) })
  expect(result.current).toBe('grid')
  act(() => { fireEvent.pointerUp(document.body, { pointerId: 2 }) })
  await waitFor(() => expect(result.current).toBe('stack'))
  // a change nobody asked to hold goes through under the finger
  act(() => { fireEvent.pointerDown(document.body, { pointerId: 1, isPrimary: true }) })
  rerender({ v: 'grid' })
  expect(result.current).toBe('grid')
  act(() => { fireEvent.pointerUp(document.body, { pointerId: 1 }) })
})

const pressed = () => {
  const hook = renderHook(({ v }) => useHeldWhilePressed(v, () => true), { initialProps: { v: 'grid' } })
  act(() => { fireEvent.pointerDown(document.body, { pointerId: 1, isPrimary: true, buttons: 1 }) })
  hook.rerender({ v: 'stack' })
  expect(hook.result.current).toBe('grid')
  return hook
}

it.each<[string, () => void]>([
  ['pointercancel', () => { fireEvent.pointerCancel(document.body, { pointerId: 1 }) }],
  ['a lost capture with no button down', () => { fireEvent.lostPointerCapture(document.body, { pointerId: 1, buttons: 0 }) }],
  ['the window losing the focus', () => { fireEvent.blur(window) }],
])('ends with %s', async (_, end) => {
  const { result, unmount } = pressed()
  act(end)
  await waitFor(() => expect(result.current).toBe('stack'))
  unmount()
})

it('goes on when a node drawn anew loses the capture under the finger', async () => {
  const { result, unmount } = pressed()
  await act(async () => { fireEvent.lostPointerCapture(document.body, { pointerId: 1, buttons: 1 }); await new Promise((r) => setTimeout(r, 5)) })
  expect(result.current).toBe('grid')
  unmount()
})

it('goes on under a hover after a lost release, to the end of the next press', async () => {
  const { result, unmount } = pressed()
  await act(async () => { fireEvent.pointerMove(document.body, { pointerId: 1, buttons: 0 }); await new Promise((r) => setTimeout(r, 5)) })
  expect(result.current).toBe('grid')
  act(() => { fireEvent.pointerDown(document.body, { pointerId: 1, isPrimary: true, buttons: 1 }) })
  expect(result.current).toBe('grid')
  act(() => { fireEvent.pointerUp(document.body, { pointerId: 1 }) })
  await waitFor(() => expect(result.current).toBe('stack'))
  unmount()
})

it('does not outlive its surface', () => {
  pressed().unmount()
  const { result, rerender } = renderHook(({ v }) => useHeldWhilePressed(v, () => true), { initialProps: { v: 'grid' } })
  rerender({ v: 'stack' })
  expect(result.current).toBe('stack')
})
