// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { noteAnswered, noteUnreached } from './connectivity'
import { useAttempt } from './useAttempt'

it('rises by hand, and by itself when the server answers again after a failed read', () => {
  const { result, rerender } = renderHook(({ failed }) => useAttempt(failed), { initialProps: { failed: false } })
  const recover = () => act(() => { noteUnreached(); noteAnswered() })
  recover()
  expect(result.current.attempt).toBe(0)
  rerender({ failed: true })
  recover()
  expect(result.current.attempt).toBe(1)
  act(() => result.current.again())
  expect(result.current.attempt).toBe(2)
})
