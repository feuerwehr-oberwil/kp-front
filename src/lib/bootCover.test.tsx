// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOOT_COVER_CALM_MS, BOOT_COVER_FADE_MS, BOOT_COVER_MAX_MS, useBootCover } from './bootCover'
import { markBoot } from './bootTiming'

vi.mock('./bootTiming', () => ({ markBoot: vi.fn() }))

beforeEach(() => { vi.useFakeTimers(); vi.mocked(markBoot).mockClear() })
afterEach(() => { vi.useRealTimers() })

const needs = (needed: Record<string, boolean>) => ({ needed, rest: {} })

describe('useBootCover — an Einsatz opens behind the snail, never stays behind it', () => {
  it('holds while the workspace assembles, then fades out once and reports done', () => {
    const onDone = vi.fn()
    const { result, rerender } = renderHook(({ ready }) => useBootCover(true, needs({ ready }), onDone), { initialProps: { ready: false } })
    expect(result.current).toBe('on')
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(result.current).toBe('on')
    rerender({ ready: true })
    expect(result.current).toBe('leaving')
    act(() => { vi.advanceTimersByTime(BOOT_COVER_FADE_MS) })
    expect(result.current).toBe('off')
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('lifts at the cap when something it needs never arrives', () => {
    const { result } = renderHook(() => useBootCover(true, needs({ ready: false })))
    act(() => { vi.advanceTimersByTime(BOOT_COVER_MAX_MS) })
    expect(result.current).toBe('leaving')
    act(() => { vi.advanceTimersByTime(BOOT_COVER_FADE_MS) })
    expect(result.current).toBe('off')
  })

  it('waits for tiles and weather only while the opening is young, then lifts once the Lage is there', () => {
    const { result, rerender } = renderHook(({ drawn }) => useBootCover(true, { needed: { drawn }, rest: { map: false, wx: false } }), { initialProps: { drawn: false } })
    act(() => { vi.advanceTimersByTime(BOOT_COVER_CALM_MS + 500) })
    expect(result.current).toBe('on')
    rerender({ drawn: true })
    expect(result.current).toBe('leaving')
    act(() => { vi.advanceTimersByTime(BOOT_COVER_FADE_MS) })
    expect(vi.mocked(markBoot).mock.calls.map(([n]) => n)).toEqual(['drawn', 'calm', 'cover'])

    const quick = renderHook(() => useBootCover(true, { needed: { drawn: true }, rest: { map: false } }))
    act(() => { vi.advanceTimersByTime(BOOT_COVER_CALM_MS - 1) })
    expect(quick.result.current).toBe('on')
    act(() => { vi.advanceTimersByTime(1) })
    expect(quick.result.current).toBe('leaving')
  })

  it('finishes its fade even when a condition drops back meanwhile', () => {
    const { result, rerender } = renderHook(({ ready }) => useBootCover(true, needs({ ready })), { initialProps: { ready: true } })
    expect(result.current).toBe('leaving')
    rerender({ ready: false })
    act(() => { vi.advanceTimersByTime(BOOT_COVER_FADE_MS) })
    expect(result.current).toBe('off')
  })

  it('never shows on a mount that was not an opening (background remount)', () => {
    const onDone = vi.fn()
    const { result, rerender } = renderHook(({ ready }) => useBootCover(false, needs({ ready }), onDone), { initialProps: { ready: false } })
    expect(result.current).toBe('off')
    rerender({ ready: true })
    act(() => { vi.advanceTimersByTime(BOOT_COVER_MAX_MS) })
    expect(result.current).toBe('off')
    expect(onDone).not.toHaveBeenCalled()
  })
})

describe('useBootCover — the boot line says which wait held the cover', () => {
  it('marks each wait once as it first comes in, then the lift — no cap', () => {
    const { rerender } = renderHook(({ w }) => useBootCover(true, needs(w)), { initialProps: { w: { sym: false, plans: true, wx: false } } })
    expect(vi.mocked(markBoot).mock.calls.map(([n]) => n)).toEqual(['plans'])
    rerender({ w: { sym: true, plans: true, wx: false } })
    rerender({ w: { sym: false, plans: true, wx: false } }) // a wait that drops back is not marked again
    rerender({ w: { sym: true, plans: true, wx: false } })
    act(() => { vi.advanceTimersByTime(1_000) })
    rerender({ w: { sym: true, plans: true, wx: true } })
    act(() => { vi.advanceTimersByTime(BOOT_COVER_FADE_MS) })
    expect(vi.mocked(markBoot).mock.calls.map(([n]) => n)).toEqual(['plans', 'sym', 'wx', 'cover'])
  })

  it('marks the cap when it lifted the cover, and never the wait that did not come', () => {
    renderHook(() => useBootCover(true, needs({ sym: true, wx: false })))
    act(() => { vi.advanceTimersByTime(BOOT_COVER_MAX_MS) })
    act(() => { vi.advanceTimersByTime(BOOT_COVER_FADE_MS) })
    expect(vi.mocked(markBoot).mock.calls.map(([n]) => n)).toEqual(['sym', 'cap', 'cover'])
  })

  it('marks nothing for a cover that never showed', () => {
    renderHook(() => useBootCover(false, needs({ sym: true })))
    act(() => { vi.advanceTimersByTime(BOOT_COVER_MAX_MS) })
    expect(markBoot).not.toHaveBeenCalled()
  })
})
