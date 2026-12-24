// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useSafeTop } from './useSafeTop'

it('reads the status bar anew when the plan opens: the phone was turned on another surface', () => {
  const safeTop = (px: number) => document.documentElement.style.setProperty('--safe-top', `${px}px`)
  safeTop(59)
  const first = renderHook(() => useSafeTop())
  expect(first.result.current).toBe(59)
  first.unmount()
  safeTop(0)
  expect(renderHook(() => useSafeTop()).result.current).toBe(0)
})
