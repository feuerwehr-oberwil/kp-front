// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { noteAnswered, noteUnreached } from './connectivity'
import { useAttempt } from './useAttempt'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
const setup = () => renderHook(({ failed }) => useAttempt(failed), { initialProps: { failed: false } })
const recover = () => act(() => { noteUnreached(); noteAnswered() })
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

it('rises by hand, and by itself when the server answers again after a failed read', () => {
  const { result, rerender } = setup()
  rerender({ failed: true })
  pass(1)
  expect(result.current.attempt).toBe(0)
  recover(); pass(1)
  expect(result.current.attempt).toBe(1)
  act(() => result.current.again())
  expect(result.current.attempt).toBe(2)
})

it('hears an answer that came before the read had failed', () => {
  const { result, rerender } = setup()
  recover(); pass(1)
  expect(result.current.attempt).toBe(0)
  rerender({ failed: true }); pass(1)
  expect(result.current.attempt).toBe(1)
})

it('does not spin when every try fails beside one that succeeds', () => {
  const { result, rerender } = setup()
  rerender({ failed: true })
  for (let i = 0; i < 20; i++) { recover(); pass(100) }
  expect(result.current.attempt).toBe(1)
  pass(10_000)
  expect(result.current.attempt).toBe(2)
})
