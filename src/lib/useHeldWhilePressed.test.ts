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
