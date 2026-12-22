import { afterEach, describe, expect, it, vi } from 'vitest'
import { afterPaint, whenIdle } from './idle'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('whenIdle', () => {
  it('hands the task to requestIdleCallback with the timeout, and cancels through it', () => {
    const ric = vi.fn().mockReturnValue(7)
    const cic = vi.fn()
    vi.stubGlobal('window', { requestIdleCallback: ric, cancelIdleCallback: cic })
    const task = vi.fn()
    const cancel = whenIdle(task, 1500)
    expect(ric).toHaveBeenCalledWith(task, { timeout: 1500 })
    cancel()
    expect(cic).toHaveBeenCalledWith(7)
  })

  it('falls back to a short timer where the browser has no idle callback (WebKit)', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {})
    const task = vi.fn()
    whenIdle(task, 5000)
    vi.advanceTimersByTime(599)
    expect(task).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('a cancelled fallback never runs', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {})
    const task = vi.fn()
    whenIdle(task)()
    vi.advanceTimersByTime(10_000)
    expect(task).not.toHaveBeenCalled()
  })
})

describe('afterPaint', () => {
  it('runs in a task after the next frame, once, and not at the cap as well', () => {
    vi.useFakeTimers()
    let frame: (() => void) | undefined
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { frame = cb; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const task = vi.fn()
    afterPaint(task)
    frame?.()
    expect(task).not.toHaveBeenCalled() // the frame itself is not the moment: the task after it is
    vi.advanceTimersByTime(0)
    expect(task).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1_000)
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('a page that draws no frame (hidden) runs it at the cap; a cancel runs nothing', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const task = vi.fn()
    afterPaint(task, 200)
    vi.advanceTimersByTime(199)
    expect(task).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(task).toHaveBeenCalledTimes(1)
    const cancelled = vi.fn()
    afterPaint(cancelled)()
    vi.advanceTimersByTime(1_000)
    expect(cancelled).not.toHaveBeenCalled()
  })
})
