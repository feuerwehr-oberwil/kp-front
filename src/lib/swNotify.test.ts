import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { AUTH_LOCK } from './authLock'

// public/sw-notify.js run in a fake worker scope: a delivered push shows its notification FIRST,
// then renews the push registration and the login (hunt 11.12.2026, kp-front-3).

type Handler = (event: Record<string, unknown>) => void
const source = readFileSync(new URL('../../public/sw-notify.js', import.meta.url), 'utf8')

function worker({ subscribed = true, offline = false, renewHangs = false, locks = false, lockHeld = false, loseFirstRefresh = false } = {}) {
  const handlers = new Map<string, Handler>()
  const order: string[] = []
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    order.push(`fetch ${url}`)
    if (offline) throw new TypeError('Load failed')
    if (renewHangs && url.endsWith('/renew')) return new Promise<Response>(() => {})
    if (loseFirstRefresh && url.endsWith('/refresh') && order.filter((o) => o.endsWith('/refresh')).length === 1) throw new TypeError('Load failed')
    void init
    return new Response('{}', { status: 200 })
  })
  // a PushSubscription serialises through its toJSON (JSON.stringify)
  const sub = { toJSON: () => ({ endpoint: 'https://push.example/abc', expirationTime: null, keys: { p256dh: 'P', auth: 'A' } }) }
  const self = {
    addEventListener: (type: string, h: Handler) => { handlers.set(type, h) },
    registration: {
      showNotification: async (title: string) => { order.push(`show ${title}`) },
      pushManager: { getSubscription: async () => (subscribed ? sub : null) },
    },
    clients: { matchAll: async () => [] },
    navigator: locks || lockHeld ? { locks: { request: async (name: string, opts: { signal: AbortSignal }, run: () => Promise<unknown>) => {
      order.push(`lock ${name}`)
      if (!lockHeld) return run()
      // a page holds it: only the deadline ends the wait
      return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    } } } : {},
  }
  new Function('self', 'fetch', source)(self, fetchMock)
  /** dispatch a push; `settle` false: return once the microtasks ran, without waiting for the end */
  const push = async (data: Record<string, unknown>, settle = true) => {
    const waits: Promise<unknown>[] = []
    handlers.get('push')!({ data: { json: () => data }, waitUntil: (p: Promise<unknown>) => { waits.push(p) } })
    if (settle) await Promise.all(waits)
    else for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  return { push, fetchMock, order }
}

describe('sw-notify · a delivered push renews registration and login', () => {
  it('shows the alarm first, then renews the registration by its keys and refreshes the login', async () => {
    const w = worker()
    await w.push({ title: 'Neuer Einsatz', tag: 'divera-1' })
    expect(w.order[0]).toBe('show Neuer Einsatz')
    expect(w.order.slice(1).sort()).toEqual(['fetch /api/auth/refresh', 'fetch /api/push/subscriptions/renew'])
    const renew = w.fetchMock.mock.calls.find(([url]) => url.endsWith('/renew'))
    expect(JSON.parse(String(renew?.[1]?.body))).toMatchObject({ endpoint: 'https://push.example/abc', keys: { p256dh: 'P', auth: 'A' } })
    expect(w.fetchMock.mock.calls.find(([url]) => url.endsWith('/refresh'))?.[1]).toMatchObject({ method: 'POST', credentials: 'same-origin' })
  })

  it('a renewal that hangs does not hold the login refresh back', async () => {
    const w = worker({ renewHangs: true })
    await w.push({ title: 'Neuer Einsatz', tag: 'divera-1' }, false)
    expect(w.order).toContain('fetch /api/auth/refresh')
  })

  it('refreshes under the page\'s cookie lock, never as link traffic; renews without cookies', async () => {
    const w = worker({ locks: true })
    await w.push({ title: 'Neuer Einsatz', tag: 'divera-1' })
    const at = w.order.indexOf(`lock ${AUTH_LOCK}`) // the page's lock, by the same name
    expect(at).toBeGreaterThan(0)
    expect(w.order.indexOf('fetch /api/auth/refresh')).toBeGreaterThan(at)
    const calls = new Map(w.fetchMock.mock.calls.map(([url, init]) => [url, init]))
    expect(calls.get('/api/auth/refresh')).toMatchObject({ headers: { 'X-Incident-Link': 'off' } })
    expect(calls.get('/api/push/subscriptions/renew')).toMatchObject({ credentials: 'omit' })
  })

  it('a lock a page holds cannot keep the push open past the deadline', async () => {
    vi.useFakeTimers()
    try {
      const w = worker({ lockHeld: true })
      let done = false
      void w.push({ title: 'Neuer Einsatz', tag: 'divera-1' }).then(() => { done = true })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(done).toBe(true)
      expect(w.order).not.toContain('fetch /api/auth/refresh')
    } finally { vi.useRealTimers() }
  })

  it('a refresh answer lost on the way is asked for once more', async () => {
    const w = worker({ loseFirstRefresh: true })
    await w.push({ title: 'Neuer Einsatz', tag: 'divera-1' })
    expect(w.order.filter((o) => o === 'fetch /api/auth/refresh')).toHaveLength(2)
  })

  it('offline or without a registration, the alarm still shows and nothing throws', async () => {
    const w = worker({ subscribed: false, offline: true })
    await w.push({ title: 'Neuer Einsatz', tag: 'divera-1' })
    expect(w.order).toEqual(['show Neuer Einsatz', 'fetch /api/auth/refresh', 'fetch /api/auth/refresh'])
  })
})
