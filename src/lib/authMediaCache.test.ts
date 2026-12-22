import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

type Handler = (event: Record<string, unknown>) => void

function serviceWorkerHarness() {
  const handlers = new Map<string, Handler>()
  const contexts = new Map<string, object>()
  const stores = new Map<string, Map<string, Response>>()
  const keyOf = (input: RequestInfo | URL) =>
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url

  const failedWrites = new Set<string>()
  const cachesMock = {
    open: vi.fn(async (name: string) => {
      const store = stores.get(name) ?? new Map<string, Response>()
      stores.set(name, store)
      return {
        match: async (input: RequestInfo | URL) => store.get(keyOf(input))?.clone(),
        put: async (input: RequestInfo | URL, response: Response) => {
          if (failedWrites.has(name)) throw new DOMException('Full', 'QuotaExceededError')
          store.set(keyOf(input), response.clone())
        },
        keys: async () => [...store.keys()].map((url) => new Request(url)),
        delete: async (input: RequestInfo | URL) => store.delete(keyOf(input)),
      }
    }),
    delete: vi.fn(async (name: string) => stores.delete(name)),
  }
  let requestNo = 0
  const fetchMock = vi.fn(async (_request?: unknown, _init?: RequestInit) => new Response(`network-${++requestNo}`, { status: 200 }))
  const selfMock = {
    location: { origin: 'https://kp.test' },
    addEventListener: (type: string, handler: Handler) => { handlers.set(type, handler) },
    clients: { get: async (id: string) => {
      const context = contexts.get(id)
      return context ? { postMessage: () => { void message(id, context) } } : undefined
    } },
    kpReferenceCacheAllowed: undefined as undefined | ((event: { clientId: string }, request: Request) => Promise<boolean>),
  }

  const source = readFileSync(new URL('../../public/sw-media-cache.js', import.meta.url), 'utf8')
  function restart() {
    handlers.clear()
    new Function('self', 'caches', 'fetch', 'URL', 'Request', 'Response', 'Headers', source)(
      selfMock, cachesMock, fetchMock, URL, Request, Response, Headers,
    )
  }
  restart()

  async function message(clientId: string, data: object) {
    contexts.set(clientId, data)
    let pending: Promise<unknown> = Promise.resolve()
    handlers.get('message')?.({
      data,
      source: { id: clientId },
      waitUntil: (promise: Promise<unknown>) => { pending = promise },
    })
    await pending
  }

  async function media(clientId: string, path = '/api/media/m1') {
    let response: Promise<Response> | undefined
    let stopped = false
    handlers.get('fetch')?.({
      clientId,
      request: new Request(`https://kp.test${path}`),
      stopImmediatePropagation: () => { stopped = true },
      respondWith: (promise: Promise<Response>) => { response = promise },
    })
    expect(stopped).toBe(true)
    return (await response!).text()
  }

  async function reference(clientId: string, path: string, headers?: HeadersInit) {
    let response: Promise<Response> | undefined
    let stopped = false
    const request = new Request(`https://kp.test${path}`, { headers })
    handlers.get('fetch')?.({
      clientId,
      request,
      stopImmediatePropagation: () => { stopped = true },
      respondWith: (promise: Promise<Response>) => { response = promise },
    })
    // The generated Workbox hooks perform the same async session check for unknown clients;
    // known links are intercepted synchronously before Workbox can return an account entry.
    if (!response && selfMock.kpReferenceCacheAllowed && !await selfMock.kpReferenceCacheAllowed({ clientId }, request)) {
      stopped = true
      response = fetchMock(request, { cache: 'no-store' })
    }
    return { stopped, response: response ? await response : undefined }
  }

  const cacheAllowed = (id: string) => {
    if (!selfMock.kpReferenceCacheAllowed) throw new Error('reference session hook missing')
    return selfMock.kpReferenceCacheAllowed({ clientId: id }, new Request('https://kp.test/api/reference/plan%3Ax?v=1'))
  }
  return { failedWrites, cachesMock, fetchMock, media, reference, message, stores, restart, cacheAllowed }
}

describe('auth-aware service-worker media cache', () => {
  it.each(['viewer', undefined])('reauthorizes incident media for role %s, including after an upgrade', async (role) => {
    const h = serviceWorkerHarness()
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', userId: 'u', role: 'editor' })
    expect(await h.media('tablet')).toBe('network-1')
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', userId: 'u', role })
    expect(await h.cacheAllowed('tablet')).toBe(true) // station plans remain available
    h.fetchMock.mockResolvedValueOnce(new Response('expired', { status: 404 }))
    expect(await h.media('tablet')).toBe('expired')
    expect(h.fetchMock.mock.lastCall?.[1]?.cache).toBe('no-store')
    h.fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    await expect(h.media('tablet')).rejects.toThrow('offline')
  })

  it('asks for a 503 thumbnail again, later each time, and gives up after three more tries', async () => {
    vi.useFakeTimers()
    try {
      const h = serviceWorkerHarness()
      await h.message('tablet', { type: 'kp-media-auth', kind: 'user', userId: 'u', role: 'editor' })
      const busy = () => new Response('Vorschaubild noch nicht bereit', { status: 503 })
      h.fetchMock.mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy())
      const ready = h.media('tablet', '/api/media/m1/thumb')
      // never a tight loop: each try waits its full pause (1 s, then 2 s)
      await vi.advanceTimersByTimeAsync(999)
      expect(h.fetchMock).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(h.fetchMock).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1999)
      expect(h.fetchMock).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(await ready).toBe('network-1')
      expect(h.fetchMock).toHaveBeenCalledTimes(3)

      h.fetchMock.mockClear()
      h.fetchMock.mockImplementation(async () => busy())
      const stalled = h.media('tablet', '/api/media/m2/thumb')
      await vi.runAllTimersAsync()
      expect(await stalled).toBe('Vorschaubild noch nicht bereit')
      expect(h.fetchMock).toHaveBeenCalledTimes(4) // bounded: never forever
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['a thumbnail that is not 503', '/api/media/m1/thumb', 404],
    ['an original that is 503', '/api/media/m1', 503],
  ])('asks only once for %s', async (_case, path, status) => {
    const h = serviceWorkerHarness()
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', userId: 'u', role: 'editor' })
    h.fetchMock.mockResolvedValueOnce(new Response('no', { status }))
    expect(await h.media('tablet', path)).toBe('no')
    expect(h.fetchMock).toHaveBeenCalledOnce()
  })

  it('asks for a 503 Tafel page again, keeps only the 200 in `tafel-pages`, and asks once for a 404', async () => {
    vi.useFakeTimers()
    try {
      const h = serviceWorkerHarness()
      await h.message('tablet', { type: 'kp-media-auth', kind: 'user', userId: 'u', role: 'editor' })
      h.fetchMock.mockResolvedValueOnce(new Response('Vorschaubild noch nicht bereit', { status: 503 }))
      const ready = h.media('tablet', '/api/media/p1/page')
      await vi.advanceTimersByTimeAsync(1000)
      expect(await ready).toBe('network-1')
      expect(h.fetchMock).toHaveBeenCalledTimes(2)
      expect([...h.stores.get('tafel-pages')?.keys() ?? []]).toEqual(['https://kp.test/api/media/p1/page'])

      h.fetchMock.mockClear()
      h.fetchMock.mockResolvedValueOnce(new Response('no', { status: 404 }))
      expect(await h.media('tablet', '/api/media/p2/page')).toBe('no')
      expect(h.fetchMock).toHaveBeenCalledOnce()
      expect([...h.stores.get('tafel-pages')?.keys() ?? []]).toEqual(['https://kp.test/api/media/p1/page'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks for a 503 Objektbesuch thumbnail again, through the browser\'s own cache, and only for the thumbnail', async () => {
    vi.useFakeTimers()
    try {
      const h = serviceWorkerHarness()
      const thumb = '/api/object-visits/ov1/attachments/ova1?thumb=1'
      h.fetchMock.mockResolvedValueOnce(new Response('busy', { status: 503 }))
      const ready = h.media('phone', thumb)
      await vi.advanceTimersByTimeAsync(1000)
      expect(await ready).toBe('network-1')
      expect(h.fetchMock).toHaveBeenCalledTimes(2)
      // the answer is immutable: the browser's HTTP cache keeps it, this worker never does
      expect(h.fetchMock.mock.lastCall?.[1]?.cache).toBeUndefined()
      expect(h.stores.has('incident-media')).toBe(false)

      h.fetchMock.mockClear()
      h.fetchMock.mockResolvedValueOnce(new Response('no', { status: 404 }))
      expect(await h.media('phone', thumb)).toBe('no')
      expect(h.fetchMock).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
    // the photo itself passes by this worker untouched
    const h = serviceWorkerHarness()
    await h.message('phone', { type: 'kp-media-auth', kind: 'user', userId: 'u', role: 'editor' })
    expect(await h.reference('phone', '/api/object-visits/ov1/attachments/ova1')).toEqual({ stopped: false, response: undefined })
  })

  it('asks for a 503 Objektbesuch view again, through the browser\'s own cache', async () => {
    vi.useFakeTimers()
    try {
      const h = serviceWorkerHarness()
      h.fetchMock.mockResolvedValueOnce(new Response('busy', { status: 503 }))
      const ready = h.media('phone', '/api/object-visits/ov1/attachments/ova1/view')
      await vi.advanceTimersByTimeAsync(1000)
      expect(await ready).toBe('network-1')
      expect(h.fetchMock).toHaveBeenCalledTimes(2)
      expect(h.fetchMock.mock.lastCall?.[1]?.cache).toBeUndefined()
      expect(h.stores.has('incident-media')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads every transcription state live, even with an older cached draft', async () => {
    const h = serviceWorkerHarness()
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', userId: 'u', role: 'el' })
    const path = '/api/media/m1/transcription'
    h.stores.set('incident-media', new Map([['https://kp.test' + path, new Response('old draft')]]))
    for (const state of ['none', 'running', 'done', 'none']) {
      h.fetchMock.mockResolvedValueOnce(new Response(state))
      expect(await h.media('tablet', path)).toBe(state)
    }
    expect(h.fetchMock).toHaveBeenCalledTimes(4)
  })

  it('delivers a new attachment when the device cannot cache the bytes', async () => {
    const h = serviceWorkerHarness()
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', userId: 'u', role: 'editor' })
    h.failedWrites.add('incident-media')
    expect(await h.media('tablet')).toBe('network-1')
    h.failedWrites.clear()
    expect(await h.media('tablet')).toBe('network-2')
    expect(await h.media('tablet')).toBe('network-2')
  })

  it('recovers the current account context from the page after an idle worker restart', async () => {
    const h = serviceWorkerHarness()
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', role: 'editor', userId: 'user-a' })
    await h.media('tablet')
    h.restart()
    expect(await h.cacheAllowed('tablet')).toBe(true)
    expect(await h.media('tablet')).toBe('network-1') // cached media also survives the restart
    expect(h.fetchMock).toHaveBeenCalledOnce()
  })

  it('a restarted worker accepts the latest link/denied context, never an old account grant', async () => {
    const h = serviceWorkerHarness()
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', role: 'editor', userId: 'user-a' })
    await h.message('tablet', { type: 'kp-media-auth', kind: 'link' })
    h.restart()
    expect(await h.cacheAllowed('tablet')).toBe(false)
    await h.message('tablet', { type: 'kp-media-auth', kind: 'logged-out' })
    h.restart()
    expect(await h.cacheAllowed('tablet')).toBe(false)
    expect(await h.cacheAllowed('unknown')).toBe(false)
  })
  it('is network-only for unknown and link clients', async () => {
    const h = serviceWorkerHarness()

    expect(await h.media('unknown')).toBe('network-1')
    await h.message('link', { type: 'kp-media-auth', kind: 'link' })
    expect(await h.media('link')).toBe('network-2')
    expect(h.stores.has('incident-media')).toBe(false)
  })

  it('caches only for its persisted owner and purges on user change or logout', async () => {
    const h = serviceWorkerHarness()
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', role: 'editor', userId: 'user-a' })

    expect(await h.media('tablet')).toBe('network-1')
    expect(await h.media('tablet')).toBe('network-1')
    expect(h.fetchMock).toHaveBeenCalledTimes(1)

    await h.message('second-user', { type: 'kp-media-auth', kind: 'user', role: 'editor', userId: 'user-b' })
    expect(await h.media('second-user')).toBe('network-2')
    // The old client remains known, but it no longer owns the cache and must go to network.
    expect(await h.media('tablet')).toBe('network-3')

    await h.message('second-user', { type: 'kp-media-auth', kind: 'link' })
    // Even on the same client, a link session cannot consume user B's cached response.
    expect(await h.media('second-user')).toBe('network-4')

    await h.message('second-user', { type: 'kp-media-auth', kind: 'logged-out' })
    expect(h.stores.has('incident-media')).toBe(false)
    expect(h.stores.has('kp-media-cache-owner')).toBe(false)
  })

  it('keeps Tafel page renditions in their own bounded cache, out of reach of the thumbnails', async () => {
    const h = serviceWorkerHarness()
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', role: 'editor', userId: 'user-a' })
    expect(await h.media('tablet', '/api/media/p0/page')).toBe('network-1')
    for (let i = 0; i < 200; i++) await h.media('tablet', `/api/media/m${i}/thumb`)
    // 200 thumbnails later the page still answers offline, from `tafel-pages`
    h.fetchMock.mockRejectedValue(new TypeError('offline'))
    expect(await h.media('tablet', '/api/media/p0/page')).toBe('network-1')
    expect([...h.stores.get('incident-media')?.keys() ?? []].some((url) => url.endsWith('/page'))).toBe(false)

    h.fetchMock.mockReset()
    h.fetchMock.mockImplementation(async () => new Response('page', { status: 200 }))
    for (let i = 1; i <= 40; i++) await h.media('tablet', `/api/media/p${i}/page`)
    const pages = [...h.stores.get('tafel-pages')?.keys() ?? []]
    expect(pages).toHaveLength(40) // the oldest went out
    expect(pages).not.toContain('https://kp.test/api/media/p0/page')
  })

  it('purges the Tafel pages with the media on a user change and on denial', async () => {
    const h = serviceWorkerHarness()
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', role: 'editor', userId: 'user-a' })
    await h.media('tablet', '/api/media/p1/page')
    expect(h.stores.has('tafel-pages')).toBe(true)
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', role: 'editor', userId: 'user-b' })
    expect(h.stores.has('tafel-pages')).toBe(false)

    await h.media('tablet', '/api/media/p1/page')
    expect(h.stores.has('tafel-pages')).toBe(true)
    await h.message('tablet', { type: 'kp-media-auth', kind: 'logged-out' })
    expect(h.stores.has('tafel-pages')).toBe(false)
  })

  it('lets the server authorize every link/unknown reference read instead of a cached account answer', async () => {
    const h = serviceWorkerHarness()
    h.stores.set('reference-data', new Map([['https://kp.test/api/reference/objects', new Response('whole station register')]]))
    h.stores.set('reference-plans', new Map([['https://kp.test/api/reference/plan%3Aoutside?v=1', new Response('another incident plan')]]))
    h.fetchMock.mockImplementation(async () => new Response('link forbidden', { status: 403 }))
    await h.message('link', { type: 'kp-media-auth', kind: 'link' })
    for (const client of ['unknown', 'link']) {
      for (const path of ['/api/reference/objects', '/api/reference/building?lat=47&lng=7', '/api/reference/plan%3Aoutside?v=1', '/api/reference/plan%3Aoutside/tiles/1/1/0/0/0', '/api/reference/checklists%3Aoutside%3Ap1?v=1']) {
        const result = await h.reference(client, path)
        expect(result.stopped, `${client}: ${path}`).toBe(true)
        expect(result.response?.status).toBe(403)
        expect(await result.response?.text()).toBe('link forbidden')
      }
    }
    expect(h.fetchMock).toHaveBeenCalledTimes(10)
    for (const call of h.fetchMock.mock.calls) expect(call[1]?.cache).toBe('no-store')
    // The account still needs these offline: refusing the link must not delete its copy.
    expect(h.stores.has('reference-data')).toBe(true)
    expect(h.stores.has('reference-plans')).toBe(true)
  })

  it('preserves account reference caching, but an explicit link header bypasses it immediately', async () => {
    const h = serviceWorkerHarness()
    await h.message('tablet', { type: 'kp-media-auth', kind: 'user', role: 'editor', userId: 'user-a' })
    const account = await h.reference('tablet', '/api/reference/plan%3Astation?v=1', { 'X-Incident-Link': 'off' })
    expect(account).toEqual({ stopped: false, response: undefined }) // Workbox owns account caching
    expect(h.fetchMock).not.toHaveBeenCalled()
    h.fetchMock.mockImplementation(async () => new Response('link forbidden', { status: 403 }))
    const forced = await h.reference('tablet', '/api/reference/plan%3Aoutside?v=1', { 'X-Incident-Link': 'use' })
    expect(forced.stopped).toBe(true)
    expect(forced.response?.status).toBe(403)
    // A headerless subresource on a handed-over link also bypasses the account cache.
    await h.message('tablet', { type: 'kp-media-auth', kind: 'link' })
    expect((await h.reference('tablet', '/api/reference/plan%3Aoutside?v=1')).response?.status).toBe(403)
  })
})
