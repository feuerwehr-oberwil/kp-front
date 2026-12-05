// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { TAFEL_PAGE_CACHE, TAFEL_PAGE_MAX, useTafelPhotoCache } from './useTafelPhotoCache'
import { noteAnswered, noteUnreached, resetConnectivityForTests } from './connectivity'

const URL1 = '/api/media/m1/page'

/** the worker's cache as the page sees it: `stored` is what `match` finds */
function fakeCaches() {
  const stored = new Set<string>()
  const opened: string[] = []
  vi.stubGlobal('caches', {
    open: async (name: string) => {
      opened.push(name)
      return { match: async (url: string) => (stored.has(url) ? new Response('') : undefined) }
    },
  })
  return { stored, opened }
}
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); resetConnectivityForTests() })

describe('a photo page’s rendition is kept ready offline', () => {
  it('a missing page is fetched through the worker, and the CACHE decides that it is ready', async () => {
    const c = fakeCaches()
    // the worker stores what it fetched
    const fetch = vi.fn(async (url: string) => { c.stored.add(url); return new Response('') })
    vi.stubGlobal('fetch', fetch)
    renderHook(() => useTafelPhotoCache([URL1], true))
    await flush()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(c.opened.every((n) => n === TAFEL_PAGE_CACHE)).toBe(true)
    await act(async () => { vi.advanceTimersByTime(60_000) })
    await flush()
    expect(fetch).toHaveBeenCalledTimes(1) // ready: never asked again
  })

  it('more pages than the worker keeps: the newest it can hold, warmed once – no round evicts another', async () => {
    const c = fakeCaches()
    // the worker's own trim: the oldest entry goes when one more is stored
    const fetch = vi.fn(async (url: string) => {
      c.stored.add(url)
      if (c.stored.size > TAFEL_PAGE_MAX) c.stored.delete(c.stored.values().next().value ?? '')
      return new Response('')
    })
    vi.stubGlobal('fetch', fetch)
    const urls = Array.from({ length: TAFEL_PAGE_MAX + 1 }, (_, i) => `/api/media/m${i}/page`)
    const { rerender } = renderHook(({ again }) => useTafelPhotoCache(urls, true, again), { initialProps: { again: 0 } })
    await flush()
    expect(fetch).toHaveBeenCalledTimes(TAFEL_PAGE_MAX)
    expect(fetch).not.toHaveBeenCalledWith(urls[0], expect.anything())
    rerender({ again: 1 }) // the next board change
    await flush()
    expect(fetch).toHaveBeenCalledTimes(TAFEL_PAGE_MAX)
  })

  it('a page pushed out by this round’s own write is asked again', async () => {
    const c = fakeCaches()
    const fetch = vi.fn(async (url: string) => {
      c.stored.add(url)
      if (c.stored.size > TAFEL_PAGE_MAX) c.stored.delete(c.stored.values().next().value ?? '')
      return new Response('')
    })
    vi.stubGlobal('fetch', fetch)
    const all = Array.from({ length: TAFEL_PAGE_MAX }, (_, i) => `/api/media/m${i}/page`)
    for (const u of all) c.stored.add(u) // warmed before; then the second-oldest page went
    const now = [all[0], ...all.slice(2), '/api/media/new/page']
    renderHook(() => useTafelPhotoCache(now, true))
    await flush()
    expect(c.stored.has(all[0])).toBe(false) // the new page's write pushed the oldest out
    await act(async () => { vi.advanceTimersByTime(30_000) })
    await flush()
    expect(now.every((u) => c.stored.has(u))).toBe(true)
  })

  it('a picture on an old and on the newest page counts as the newest: warmed, past the cap', async () => {
    const c = fakeCaches()
    const fetch = vi.fn(async (url: string) => { c.stored.add(url); return new Response('') })
    vi.stubGlobal('fetch', fetch)
    const reused = '/api/media/again/page'
    const others = Array.from({ length: TAFEL_PAGE_MAX }, (_, i) => `/api/media/m${i}/page`)
    renderHook(() => useTafelPhotoCache([reused, ...others, reused], true))
    await flush()
    expect(fetch).toHaveBeenCalledWith(reused, expect.anything())
    expect(fetch).not.toHaveBeenCalledWith(others[0], expect.anything())
  })

  it('answered but not stored (the worker’s handshake was open): asked again after a pause', async () => {
    fakeCaches()
    const fetch = vi.fn(async () => new Response(''))
    vi.stubGlobal('fetch', fetch)
    renderHook(() => useTafelPhotoCache([URL1], true))
    await flush()
    expect(fetch).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(30_000) })
    await flush()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('a fetch that failed offline is asked again when the network is back', async () => {
    const c = fakeCaches()
    const fetch = vi.fn(async (url: string): Promise<Response> => { throw new TypeError(`offline ${url}`) })
    vi.stubGlobal('fetch', fetch)
    renderHook(() => useTafelPhotoCache([URL1], true))
    await flush()
    expect(fetch).toHaveBeenCalledTimes(1)
    fetch.mockImplementation(async (url: string) => { c.stored.add(url); return new Response('') })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await flush()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(c.stored.has(URL1)).toBe(true)
  })

  it('a fetch that failed while the device counts as online is asked again after a pause', async () => {
    const c = fakeCaches()
    const fetch = vi.fn(async (url: string): Promise<Response> => { throw new TypeError(`unreachable ${url}`) })
    vi.stubGlobal('fetch', fetch)
    renderHook(() => useTafelPhotoCache([URL1], true))
    await flush()
    fetch.mockImplementation(async (url: string) => { c.stored.add(url); return new Response('') })
    await act(async () => { vi.advanceTimersByTime(30_000) })
    await flush()
    expect(c.stored.has(URL1)).toBe(true)
  })

  it('the server answering again – no `online` event – asks again at once', async () => {
    resetConnectivityForTests(false)
    const c = fakeCaches()
    const fetch = vi.fn(async (url: string): Promise<Response> => { throw new TypeError(`offline ${url}`) })
    vi.stubGlobal('fetch', fetch)
    renderHook(() => useTafelPhotoCache([URL1], true))
    await flush()
    fetch.mockImplementation(async (url: string) => { c.stored.add(url); return new Response('') })
    noteUnreached()
    await act(async () => { noteAnswered() }) // another request got through (api · rawFetch)
    await flush()
    expect(c.stored.has(URL1)).toBe(true)
  })

  it('a viewer session keeps nothing: no fetch at all', async () => {
    fakeCaches()
    const fetch = vi.fn(async () => new Response(''))
    vi.stubGlobal('fetch', fetch)
    renderHook(() => useTafelPhotoCache([URL1], false))
    await flush()
    expect(fetch).not.toHaveBeenCalled()
  })
})
