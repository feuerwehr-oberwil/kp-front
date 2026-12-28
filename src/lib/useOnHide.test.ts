// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { useOnHide } from './useOnHide'

test('runs once each time the thing goes out of sight, not when it starts hidden', () => {
  const gone = vi.fn()
  const { rerender } = renderHook(({ shown }) => useOnHide(shown, gone), { initialProps: { shown: false } })
  expect(gone).not.toHaveBeenCalled()
  rerender({ shown: true })
  rerender({ shown: false })
  rerender({ shown: false })
  expect(gone).toHaveBeenCalledTimes(1)
})
