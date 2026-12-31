import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { AUTH_LOCK } from './authLock'

// public/sw-notify.js run in a fake worker scope: a delivered push shows its notification FIRST,
// then renews the push registration and the login (hunt 11.12.2026, kp-front-3). A dispatch shows
// «Neuer Einsatz» and none of its text (owner, 21.12.2026).

type Handler = (event: Record<string, unknown>) => void
type Page = { url: string; visibilityState: string; focus: () => Promise<void>; postMessage: (message: unknown) => void }
const source = readFileSync(new URL('../../public/sw-notify.js', import.meta.url), 'utf8')

function windowAt(path: string, visibilityState = 'visible') {
  return { url: 'https://station.test' + path, visibilityState, focus: vi.fn(async () => {}), postMessage: vi.fn() }
}

function worker({ subscribed = true, offline = false, renewHangs = false, locks = false, lockHeld = false, loseFirstRefresh = false, windows = [] as Page[] } = {}) {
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
  const showNotification = vi.fn(async (title: string, _options: NotificationOptions) => { order.push(`show ${title}`) })
  const setAppBadge = vi.fn()
  const openWindow = vi.fn(async (_url: string) => null)
  const self = {
    addEventListener: (type: string, h: Handler) => { handlers.set(type, h) },
    registration: {
      showNotification,
      pushManager: { getSubscription: async () => (subscribed ? sub : null) },
    },
    clients: { matchAll: async () => windows, openWindow },
    navigator: { setAppBadge, locks: locks || lockHeld ? { request: async (name: string, opts: { signal: AbortSignal }, run: () => Promise<unknown>) => {
      order.push(`lock ${name}`)
      if (!lockHeld) return run()
      // a page holds it: only the deadline ends the wait
      return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    } } : undefined },
  }
  new Function('self', 'fetch', source)(self, fetchMock)
  /** dispatch a push; `settle` false: return once the microtasks ran, without waiting for the end */
  const push = async (data: Record<string, unknown>, settle = true) => {
    const waits: Promise<unknown>[] = []
    handlers.get('push')!({ data: { json: () => data }, waitUntil: (p: Promise<unknown>) => { waits.push(p) } })
    if (settle) await Promise.all(waits)
    else for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  /** tap the notification the worker put up last */
  const tap = async () => {
    const shown = showNotification.mock.calls
    const waits: Promise<unknown>[] = []
    handlers.get('notificationclick')!({ notification: { close: () => {}, ...shown[shown.length - 1]?.[1] }, waitUntil: (p: Promise<unknown>) => { waits.push(p) } })
    await Promise.all(waits)
  }
  return { push, tap, fetchMock, order, showNotification, setAppBadge, openWindow }
}

// The lock screen shows a notification to whoever holds the phone, and the tray keeps it. So the
// Stichwort and the address stay inside the app, behind the login (owner, 21.12.2026).
describe('sw-notify · a dispatch says «Neuer Einsatz» and nothing else', () => {
  it.each<[string, { title: string; body: string; tag: string; target: string | null; newAlarm?: boolean }]>([
    ['the server as it sends now', { title: 'Neuer Einsatz', body: '', tag: 'divera-123', target: 'divera', newAlarm: true }],
    // an older server, or a push that was already waiting at the push service: text, and no flag
    ['an older Divera push', { title: 'Neuer Einsatz', body: 'Zimmerbrand — Teststrasse 1', tag: 'divera-123', target: 'divera' }],
    ['an older hand-over push', { title: 'Neuer Einsatz', body: 'Zimmerbrand — Teststrasse 1', tag: 'alarm-kp-rueck-142', target: null }],
    ['an older FireHub push', { title: 'Neuer Einsatz', body: 'Oberwil: Feueralarm — Teststrasse 112', tag: 'firehub-42', target: null }],
    ['a flagged push with text in the title too', { title: 'Zimmerbrand', body: 'Teststrasse 1', tag: 'other-9', target: 'divera', newAlarm: true }],
  ])('shows none of the text of %s', async (_from, data) => {
    const w = worker()
    await w.push(data)
    // the whole call: one more field would be one more place for text
    expect(w.showNotification).toHaveBeenCalledExactlyOnceWith('Neuer Einsatz', {
      body: '', tag: data.tag, renotify: true, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
      vibrate: [300, 100, 300, 100, 300], requireInteraction: true, data: { target: data.target, newAlarm: true },
    })
    expect(w.setAppBadge).toHaveBeenCalledWith(1)
  })

  it.each([
    { title: 'Atemschutz überfällig', body: 'Trupp 1 überfällig – Kontakt herstellen.', tag: 'atemschutz-t1', target: 'atemschutz:t1', newAlarm: false },
    { title: 'Erinnerung fällig', body: 'Lüfter prüfen', tag: 'reminder-r1', target: 'journal' },
  ])('leaves the text of «$title» as it is', async (data) => {
    const w = worker()
    await w.push(data)
    expect(w.showNotification).toHaveBeenCalledExactlyOnceWith(data.title, expect.objectContaining({ body: data.body, tag: data.tag }))
  })

  it('names the Einsatz of a Trupp alarm on a tap, and only to the app itself', async () => {
    const data = { title: 'Atemschutz überfällig', body: 'b', tag: 'atemschutz-t1', target: 'atemschutz:t1', incidentId: 'inc-1' }
    const board = windowAt('/l/a12345678')
    const page = windowAt('/karte', 'hidden')
    const running = worker({ windows: [board, page] })
    await running.push(data)
    await running.tap()
    expect(board.postMessage).not.toHaveBeenCalled()
    expect(page.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'kp-notification-click', target: 'atemschutz:t1', incidentId: 'inc-1' })

    const killed = worker({ windows: [board] })
    await killed.push(data)
    await killed.tap()
    expect(killed.openWindow).toHaveBeenCalledExactlyOnceWith('/?kpn=atemschutz%3At1&einsatz=inc-1')
  })

  // the notification no longer says what or where, so the tap is the only way to it
  it('still opens the alarm on a tap: a running app is told, a killed one boots onto it', async () => {
    const page = windowAt('/', 'hidden')
    const running = worker({ windows: [page] })
    await running.push({ tag: 'divera-123', target: 'divera', newAlarm: true })
    await running.tap()
    expect(page.focus).toHaveBeenCalledOnce()
    expect(page.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'kp-notification-click', target: 'divera' })

    const killed = worker()
    await killed.push({ tag: 'divera-123', target: 'divera', newAlarm: true })
    await killed.tap()
    expect(killed.openWindow).toHaveBeenCalledExactlyOnceWith('/?kpn=divera')
  })
})

describe('sw-notify · new incident', () => {
  it('keeps the badge and sends the tap to the field app behind the QR board', async () => {
    const board = windowAt('/l/trupps')
    const field = windowAt('/karte?objekt=schule', 'hidden')
    const w = worker({ windows: [board, field] })
    await w.push({ tag: 'divera-123', target: 'divera' })
    await w.tap()
    expect(w.setAppBadge).toHaveBeenCalledWith(1)
    expect(board.focus).not.toHaveBeenCalled()
    expect(field.focus).toHaveBeenCalledOnce()
    expect(field.postMessage).toHaveBeenCalledWith({ type: 'kp-notification-click', target: 'divera' })
  })

  it('opens the field app for an auto-opened Einsatz when only other station pages are open', async () => {
    const windows = ['/l/trupps', '/terminal', '/admin', '/e/poster', '/api/media/plan'].map(path => windowAt(path))
    const w = worker({ windows })
    await w.push({ tag: 'alarm-kp-rueck-42', target: null })
    await w.tap()
    expect(w.openWindow).toHaveBeenCalledExactlyOnceWith('/')
  })

  it('keeps the badge off while the field app can show the dispatch', async () => {
    const w = worker({ windows: [windowAt('/besuche/1')] })
    await w.push({ tag: 'firehub-42', target: null })
    expect(w.setAppBadge).not.toHaveBeenCalled()
  })

  it('keeps a local Atemschutz tap on the QR board', async () => {
    const board = windowAt('/l/trupps')
    const w = worker({ windows: [board] })
    await w.push({ tag: 'atemschutz-t1', target: 'atemschutz:t1' })
    await w.tap()
    expect(board.focus).toHaveBeenCalledOnce()
    expect(w.openWindow).not.toHaveBeenCalled()
  })

  it.each([
    { tag: 'divera-123' }, { tag: 'alarm-kp-rueck-142' }, { tag: 'firehub-42' },
    { tag: 'other-123', newAlarm: true },
  ])('requests the same persistent alert for $tag with the app closed', async (data) => {
    const w = worker()
    await w.push(data)
    expect(w.showNotification).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      tag: data.tag, requireInteraction: true, vibrate: [300, 100, 300, 100, 300],
    }))
    expect(w.setAppBadge).toHaveBeenCalledWith(1)
  })

  it.each(['kp-test', 'atemschutz-1', 'reminder-2'])('keeps %s out of the new-incident count', async (tag) => {
    const w = worker()
    await w.push({ tag })
    expect(w.showNotification).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ requireInteraction: false }))
    expect(w.setAppBadge).not.toHaveBeenCalled()
  })
})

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
