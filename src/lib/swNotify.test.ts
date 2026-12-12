import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

// public/sw-notify.js run in a fake worker scope: a delivered push shows its notification FIRST,
// then renews the push registration and the login (hunt 11.12.2026, kp-front-3).

type Handler = (event: Record<string, unknown>) => void
const source = readFileSync(new URL('../../public/sw-notify.js', import.meta.url), 'utf8')

function worker({ subscribed = true, offline = false } = {}) {
  const handlers = new Map<string, Handler>()
  const order: string[] = []
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    order.push(`fetch ${url}`)
    if (offline) throw new TypeError('Load failed')
    void init
    return new Response('{}', { status: 200 })
  })
  const sub = { toJSON: () => ({ endpoint: 'https://push.example/abc', expirationTime: null, keys: { p256dh: 'P', auth: 'A' } }) }
  const self = {
    addEventListener: (type: string, h: Handler) => { handlers.set(type, h) },
    registration: {
      showNotification: async (title: string) => { order.push(`show ${title}`) },
      pushManager: { getSubscription: async () => (subscribed ? sub : null) },
    },
    clients: { matchAll: async () => [] },
    navigator: {},
  }
  new Function('self', 'fetch', source)(self, fetchMock)
  const push = async (data: Record<string, unknown>) => {
    const waits: Promise<unknown>[] = []
    handlers.get('push')!({ data: { json: () => data }, waitUntil: (p: Promise<unknown>) => { waits.push(p) } })
    await Promise.all(waits)
  }
  return { push, fetchMock, order }
}

describe('sw-notify · a delivered push renews registration and login', () => {
  it('shows the alarm first, then renews the registration by its keys and refreshes the login', async () => {
    const w = worker()
    await w.push({ title: 'Neuer Einsatz', tag: 'divera-1' })
    expect(w.order).toEqual(['show Neuer Einsatz', 'fetch /api/push/subscriptions/renew', 'fetch /api/auth/refresh'])
    const [, renew] = w.fetchMock.mock.calls[0]
    expect(JSON.parse(String(renew?.body))).toEqual({ endpoint: 'https://push.example/abc', keys: { p256dh: 'P', auth: 'A' } })
    expect(w.fetchMock.mock.calls[1][1]).toMatchObject({ method: 'POST', credentials: 'same-origin' })
  })

  it('offline or without a registration, the alarm still shows and nothing throws', async () => {
    const w = worker({ subscribed: false, offline: true })
    await w.push({ title: 'Neuer Einsatz', tag: 'divera-1' })
    expect(w.order).toEqual(['show Neuer Einsatz', 'fetch /api/auth/refresh'])
  })
})
