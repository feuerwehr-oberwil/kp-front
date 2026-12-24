// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { noteAnswered, noteUnreached, resetConnectivityForTests } from '../lib/connectivity'
import { PhotoViewport } from './PhotoViewport'

afterEach(() => { cleanup(); resetConnectivityForTests() })

const SRC = '/api/media/m1/page'
const state = () => screen.queryByTestId('tafel-photo-state')?.textContent ?? null

describe('a Tafel photo page’s picture', () => {
  it('reports the picture’s aspect, h/w, for the board to size the sheet', () => {
    const onAspect = vi.fn()
    const { container } = render(<PhotoViewport bg={{ src: SRC }} onAspect={onAspect} />)
    const img = container.querySelector('img')!
    Object.defineProperties(img, { naturalWidth: { value: 1000 }, naturalHeight: { value: 1400 } })
    fireEvent.load(img)
    expect(onAspect).toHaveBeenCalledWith(1.4, SRC)
  })

  it('says why there is none: uploading, upload failed, missing', () => {
    const { rerender } = render(<PhotoViewport bg={{ state: 'pending' }} onAspect={() => {}} />)
    expect(state()).toBe('Foto wird hochgeladen …')
    rerender(<PhotoViewport bg={{ state: 'failed' }} onAspect={() => {}} />)
    expect(state()).toBe('Foto konnte nicht hochgeladen werden')
    rerender(<PhotoViewport bg={{ state: 'missing' }} onAspect={() => {}} />)
    expect(state()).toBe('Foto fehlt')
  })

  it('a queued picture that this browser cannot decode waits for the server’s rendition', () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:heic', revokeObjectURL: () => {} })
    try {
      const { container, rerender } = render(<PhotoViewport bg={{ blob: new Blob(['heic']) }} onAspect={() => {}} />)
      fireEvent.error(container.querySelector('img')!)
      expect(state()).toBe('Foto wird hochgeladen …')
      rerender(<PhotoViewport bg={{ src: SRC }} onAspect={() => {}} />)
      expect(container.querySelector('img')?.style.visibility).toBe('')
      expect(state()).toBeNull()
    } finally { vi.unstubAllGlobals() }
  })

  it('a queued picture the server refused and this browser cannot decode says so', () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:heic', revokeObjectURL: () => {} })
    try {
      const { container } = render(<PhotoViewport bg={{ blob: new Blob(['heic']), failed: true }} onAspect={() => {}} />)
      fireEvent.error(container.querySelector('img')!)
      expect(state()).toBe('Foto konnte nicht hochgeladen werden')
    } finally { vi.unstubAllGlobals() }
  })

  it('never decodes a queued picture over the pixel limit (lib/imagePrep)', async () => {
    const createObjectURL = vi.fn(() => 'blob:huge')
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: () => {} })
    try {
      // the header of a 13 000 × 13 000 PNG
      const head = new Uint8Array(24)
      head.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x32, 0xc8, 0, 0, 0x32, 0xc8])
      const { container } = render(<PhotoViewport bg={{ blob: new Blob([head], { type: 'image/png' }) }} onAspect={() => {}} />)
      await waitFor(() => expect(state()).toBe('Foto wird hochgeladen …'))
      expect(container.querySelector('img')).toBeNull()
      expect(createObjectURL).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })

  it('offline and never fetched: «nicht offline verfügbar», and tried again when the network is back', () => {
    resetConnectivityForTests(false)
    const { container } = render(<PhotoViewport bg={{ src: SRC }} onAspect={() => {}} />)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toBeNull()
    expect(state()).toBe('Foto nicht offline verfügbar')
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(container.querySelector('img')?.getAttribute('src')).toBe(SRC)
    expect(state()).toBeNull()
  })

  it('once it has loaded after an offline failure, the next loss of network keeps it', () => {
    resetConnectivityForTests(false)
    const { container } = render(<PhotoViewport bg={{ src: SRC }} onAspect={() => {}} />)
    fireEvent.error(container.querySelector('img')!)
    act(() => { window.dispatchEvent(new Event('online')) })
    const shown = container.querySelector('img')!
    fireEvent.load(shown)
    act(() => { window.dispatchEvent(new Event('offline')) })
    expect(container.querySelector('img')).toBe(shown)
    expect(state()).toBeNull()
  })

  it('a picture on screen stays when the network goes and comes back – no new <img> to wait for', () => {
    const { container } = render(<PhotoViewport bg={{ src: SRC }} onAspect={() => {}} />)
    const shown = container.querySelector('img')
    act(() => { window.dispatchEvent(new Event('offline')) })
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(container.querySelector('img')).toBe(shown)
  })

  it('online, a failed load is tried again (the server may still render it), and a later success shows it', () => {
    vi.useFakeTimers()
    try {
      const onAspect = vi.fn()
      const { container } = render(<PhotoViewport bg={{ src: SRC }} onAspect={onAspect} />)
      const first = container.querySelector('img')!
      fireEvent.error(first)
      expect(state()).toBeNull()
      act(() => { vi.advanceTimersByTime(2_000) })
      const again = container.querySelector('img')!
      expect(again).not.toBe(first)
      Object.defineProperties(again, { naturalWidth: { value: 1000 }, naturalHeight: { value: 500 } })
      fireEvent.load(again)
      expect(onAspect).toHaveBeenCalledWith(0.5, SRC)
      expect(state()).toBeNull()
    } finally { vi.useRealTimers() }
  })

  it('failed for good online, it gets fresh tries when the network or the server comes back', () => {
    vi.useFakeTimers()
    try {
      const { container } = render(<PhotoViewport bg={{ src: SRC }} onAspect={() => {}} />)
      for (const pause of [2_000, 5_000, 15_000]) {
        fireEvent.error(container.querySelector('img')!)
        act(() => { vi.advanceTimersByTime(pause) })
      }
      fireEvent.error(container.querySelector('img')!)
      expect(state()).toBe('Foto konnte nicht geladen werden')
      act(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')) })
      expect(container.querySelector('img')?.getAttribute('src')).toBe(SRC)
      fireEvent.error(container.querySelector('img')!)
      act(() => { vi.advanceTimersByTime(2_000) })
      expect(container.querySelector('img')).toBeTruthy() // a fresh set of tries, not the last one
      for (const pause of [5_000, 15_000]) {
        fireEvent.error(container.querySelector('img')!)
        act(() => { vi.advanceTimersByTime(pause) })
      }
      fireEvent.error(container.querySelector('img')!)
      expect(container.querySelector('img')).toBeNull()
      noteUnreached()
      act(() => { noteAnswered() }) // the server answers another request again
      expect(container.querySelector('img')?.getAttribute('src')).toBe(SRC)
    } finally { vi.useRealTimers() }
  })

  it('failed for good while the rest of the API answers: asked again quietly, and shown once it answers', async () => {
    vi.useFakeTimers()
    try {
      // the rendition answers 503 (the <img> errors) – no request marks the server unreachable
      const fetch = vi.fn(async (): Promise<Response> => new Response('', { status: 503 }))
      vi.stubGlobal('fetch', fetch)
      const { container } = render(<PhotoViewport bg={{ src: SRC }} onAspect={() => {}} />)
      for (const pause of [2_000, 5_000, 15_000]) {
        fireEvent.error(container.querySelector('img')!)
        act(() => { vi.advanceTimersByTime(pause) })
      }
      fireEvent.error(container.querySelector('img')!)
      expect(state()).toBe('Foto konnte nicht geladen werden')
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
      expect(fetch).toHaveBeenCalledWith(SRC, expect.anything())
      expect(state()).toBe('Foto konnte nicht geladen werden') // still 503: the message stays
      fetch.mockImplementation(async () => new Response('', { status: 200 }))
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
      expect(container.querySelector('img')?.getAttribute('src')).toBe(SRC)
      expect(state()).toBeNull()
    } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
  })

  it('a quiet re-ask that stalls is given up, and the next one still comes', async () => {
    vi.useFakeTimers()
    // the platform's timeout signal runs on a timer the fake clock does not drive
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const ctrl = new AbortController()
      setTimeout(() => ctrl.abort(), ms)
      return ctrl.signal
    })
    try {
      const fetch = vi.fn((_: string, init?: RequestInit) => new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new DOMException('timed out', 'TimeoutError')))
      }))
      vi.stubGlobal('fetch', fetch)
      const { container } = render(<PhotoViewport bg={{ src: SRC }} onAspect={() => {}} />)
      for (const pause of [2_000, 5_000, 15_000]) {
        fireEvent.error(container.querySelector('img')!)
        act(() => { vi.advanceTimersByTime(pause) })
      }
      fireEvent.error(container.querySelector('img')!)
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
      expect(fetch).toHaveBeenCalledTimes(1) // asked, and it hangs
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000 + 60_000) })
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally { timeout.mockRestore(); vi.useRealTimers(); vi.unstubAllGlobals() }
  })

  it('online and failing on every try: «konnte nicht geladen werden»', () => {
    vi.useFakeTimers()
    try {
      const { container } = render(<PhotoViewport bg={{ src: SRC }} onAspect={() => {}} />)
      for (const pause of [2_000, 5_000, 15_000]) {
        fireEvent.error(container.querySelector('img')!)
        act(() => { vi.advanceTimersByTime(pause) })
      }
      fireEvent.error(container.querySelector('img')!)
      expect(state()).toBe('Foto konnte nicht geladen werden')
    } finally { vi.useRealTimers() }
  })
})

it('keeps the queued photo under the ink until the server image loads', async () => {
  const revoke = vi.fn()
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:prepared', revokeObjectURL: revoke })
  try {
    const onAspect = vi.fn()
    const view = render(<PhotoViewport bg={{ blob: new Blob(['prepared']) }} onAspect={onAspect} />)
    const local = view.container.querySelector('img')!
    await waitFor(() => expect(local.getAttribute('src')).toBe('blob:prepared'))
    Object.defineProperties(local, { naturalWidth: { value: 100 }, naturalHeight: { value: 50 } })
    view.rerender(<PhotoViewport bg={{ src: SRC }} onAspect={onAspect} />)
    const server = view.container.querySelector<HTMLImageElement>(`img[src="${SRC}"]`)!
    fireEvent.load(local)
    expect(onAspect).toHaveBeenLastCalledWith(0.5, null)
    expect(server.style.visibility).toBe('hidden')
    expect(view.container.contains(local)).toBe(true)
    Object.defineProperties(server, { naturalWidth: { value: 200 }, naturalHeight: { value: 100 } })
    fireEvent.load(server)
    expect(onAspect).toHaveBeenLastCalledWith(0.5, SRC)
    expect(view.container.contains(local)).toBe(false)
    expect(server.style.visibility).toBe('')
    expect(revoke).toHaveBeenCalledWith('blob:prepared')
  } finally { vi.unstubAllGlobals() }
})
