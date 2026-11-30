// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }))
vi.mock('./ui', () => ({ toast }))

// a WebKit-like context: a tap resumes it, the OS can take it away again
class FakeCtx {
  state = 'suspended'
  private listeners = new Set<() => void>()
  resume = vi.fn(async () => { this.state = 'running'; this.dispatch() })
  addEventListener(type: string, fn: () => void) { if (type === 'statechange') this.listeners.add(fn) }
  dispatch() { for (const fn of this.listeners) fn() }
}
let ctx: FakeCtx

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
  vi.stubGlobal('AudioContext', function () { return (ctx = new FakeCtx()) })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); toast.mockClear() })

const tap = () => {
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  document.body.dispatchEvent(new Event('pointerup', { bubbles: true }))
  vi.advanceTimersByTime(1000)
}

describe('useArmOnAnyTap', () => {
  it('arms the tone only while somebody is signed in, and stops on unmount', async () => {
    const { useArmOnAnyTap } = await import('./useArmOnAnyTap')
    const { audioUnlocked } = await import('./alarm')
    const { rerender, unmount } = renderHook(({ on }) => useArmOnAnyTap(on), { initialProps: { on: false } })
    tap()
    expect(audioUnlocked()).toBe(false)
    rerender({ on: true })
    tap()
    expect(audioUnlocked()).toBe(true)
    unmount()
    ctx.state = 'interrupted'
    tap()
    expect(audioUnlocked()).toBe(false)
  })

  // owner, 30.11.2026: on iOS every return from the background, a lock or a call re-armed the tone
  // and said «Alarmton an» again – far too often
  it('arms silently, also when an interruption re-arms it', async () => {
    const { useArmOnAnyTap } = await import('./useArmOnAnyTap')
    renderHook(() => useArmOnAnyTap(true))
    tap()
    ctx.state = 'interrupted'
    ctx.dispatch()
    tap()
    expect(ctx.resume).toHaveBeenCalledTimes(2)
    expect(toast).not.toHaveBeenCalled()
  })
})
