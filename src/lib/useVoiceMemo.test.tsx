// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./ui', () => ({ toast: vi.fn() }))

import { useVoiceMemo } from './useVoiceMemo'
import { toast } from './ui'
import { appConfig } from '../config/appConfig'

afterEach(() => { vi.clearAllMocks(); delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder })

describe('useVoiceMemo — the mic is released whatever fails', () => {
  it('stops the granted tracks when the recorder itself cannot start, and says so (not «verweigert»)', async () => {
    const track = { stop: vi.fn() }
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) },
    })
    ;(globalThis as { MediaRecorder?: unknown }).MediaRecorder = class { constructor() { throw new Error('NotSupportedError') } }

    const { result } = renderHook(() => useVoiceMemo(() => {}))
    await act(() => result.current.start())

    expect(track.stop).toHaveBeenCalledTimes(1) // iOS' orange mic dot goes out
    expect(toast).toHaveBeenCalledWith(appConfig.copy.toast.micFailed, expect.anything())
    expect(result.current.recording).toBe(false)
  })

  it('a refused mic still reads as «verweigert»', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => { throw new Error('NotAllowedError') }) },
    })
    const { result } = renderHook(() => useVoiceMemo(() => {}))
    await act(() => result.current.start())
    expect(toast).toHaveBeenCalledWith(appConfig.copy.toast.micDenied, expect.anything())
  })

  // State audit 22.12.2026, D6: an Einsatz switched while the prompt was open left the mic on
  it('gives a microphone granted after the unmount straight back', async () => {
    const track = { stop: vi.fn() }
    let grant: (s: unknown) => void = () => {}
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => new Promise((resolve) => { grant = resolve }) },
    })
    const Recorder = vi.fn()
    ;(globalThis as { MediaRecorder?: unknown }).MediaRecorder = Recorder
    const onClip = vi.fn()

    const { result, unmount } = renderHook(() => useVoiceMemo(onClip))
    let started!: Promise<void>
    act(() => { started = result.current.start() })
    unmount()
    await act(async () => { grant({ getTracks: () => [track] }); await started })

    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(Recorder).not.toHaveBeenCalled()
    expect(onClip).not.toHaveBeenCalled()
  })

  it('hands the clip over once it is stopped, and drops the one an unmount cut off', async () => {
    const track = { stop: vi.fn() }
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [track] }) },
    })
    ;(globalThis as { MediaRecorder?: unknown }).MediaRecorder = class {
      ondataavailable: ((e: { data: Blob }) => void) | null = null
      onstop: (() => void) | null = null
      start() {}
      stop() { this.ondataavailable?.({ data: new Blob(['x']) }); this.onstop?.() }
    }
    const createObjectURL = URL.createObjectURL
    URL.createObjectURL = () => 'blob:memo'
    try {
      const onClip = vi.fn()
      const { result, unmount } = renderHook(() => useVoiceMemo(onClip))
      await act(() => result.current.start())
      expect(result.current.recording).toBe(true)
      await act(async () => result.current.stop())
      expect(onClip).toHaveBeenCalledWith(expect.objectContaining({ url: 'blob:memo', secs: 1 }))
      expect(result.current.recording).toBe(false)

      await act(() => result.current.start())
      unmount()
      await act(async () => {})
      expect(onClip).toHaveBeenCalledTimes(1)
      expect(track.stop).toHaveBeenCalledTimes(2)
    } finally { URL.createObjectURL = createObjectURL }
  })
})
