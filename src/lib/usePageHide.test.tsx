// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { usePageHide } from './usePageHide'

describe('usePageHide', () => {
  it('runs the latest callback on pagehide, and none once unmounted', () => {
    const seen: string[] = []
    const { rerender, unmount } = renderHook(({ v }) => usePageHide(() => seen.push(v)), { initialProps: { v: 'a' } })
    rerender({ v: 'b' })
    window.dispatchEvent(new Event('pagehide'))
    unmount()
    window.dispatchEvent(new Event('pagehide'))
    expect(seen).toEqual(['b'])
  })
})
