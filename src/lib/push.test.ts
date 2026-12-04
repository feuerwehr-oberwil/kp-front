// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof import('./api')>('./api')
  return { ...actual, apiGet: vi.fn(async () => ({ key: null, enabled: false })), apiPost: vi.fn() }
})
import { apiGet, apiPost } from './api'
import { readReadinessStore } from './alarmReadiness'
import { ensurePushSubscription, forgetPushRegistration } from './push'

// A page whose own link session answers is refused the push routes – asking was a 403 on
// every Trupp-Formular of the Atemschutz-Link (RBAC audit §3, 22.10.2026).
describe('ensurePushSubscription', () => {
  afterEach(() => { vi.unstubAllGlobals(); history.replaceState(null, '', '/'); vi.clearAllMocks() })

  it('asks nothing from an Atemschutz-Link page, and asks from the app', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' })
    vi.stubGlobal('PushManager', function PushManager() {})
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: new Promise(() => {}) } })
    history.replaceState(null, '', '/l/aSECRET-secret-secret') // an Atemschutz-Link
    expect(await ensurePushSubscription(true)).toBe(false)
    expect(apiGet).not.toHaveBeenCalled()

    history.replaceState(null, '', '/')
    await ensurePushSubscription(true)
    expect(apiGet).toHaveBeenCalledWith('/api/push/vapid-key')
  })
})

// «Abmelden» drops this browser's registration, and – unlike «Keine Alarme» – sets no opt-out:
// the next sign-in's App mount registers again.
describe('forgetPushRegistration', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); localStorage.clear() })

  const SUB = { endpoint: 'https://fcm.googleapis.com/fcm/send/tablet', keys: { p256dh: 'k1', auth: 'a1' } }
  /** a browser holding one subscription; `subscribe` hands out a fresh one */
  function browserWithSubscription() {
    let held: { toJSON: () => typeof SUB; unsubscribe: () => Promise<boolean> } | null = null
    const unsubscribe = vi.fn(async () => { held = null; return true })
    const fresh = () => ({ toJSON: () => SUB, unsubscribe })
    held = fresh()
    const pushManager = { getSubscription: async () => held, subscribe: vi.fn(async () => (held = fresh())) }
    vi.stubGlobal('Notification', { permission: 'granted' })
    vi.stubGlobal('PushManager', function PushManager() {})
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ pushManager }), getRegistration: async () => ({ pushManager }) },
    })
    return { unsubscribe, pushManager }
  }

  it('drops this endpoint at the server and in the browser, and the next sign-in registers again', async () => {
    const { unsubscribe, pushManager } = browserWithSubscription()
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: true })
    await ensurePushSubscription() // this page's one attempt, as App's mount makes it
    const fetch = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetch)

    await forgetPushRegistration(3_000)

    expect(fetch).toHaveBeenCalledWith('/api/push/subscriptions', expect.objectContaining({ method: 'DELETE', body: JSON.stringify(SUB) }))
    // the browser first, so a sign-in meanwhile registers a new endpoint, not this one
    expect(unsubscribe.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[0])
    expect(readReadinessStore().optedOut).toBeFalsy()

    vi.mocked(apiPost).mockClear()
    expect(await ensurePushSubscription()).toBe(true) // App mount after the next PIN login
    expect(pushManager.subscribe).toHaveBeenCalled()
    expect(apiPost).toHaveBeenCalledWith('/api/push/subscriptions', SUB)
  })

  it('marks the device unregistered until a new registration actually succeeds', async () => {
    const { pushManager } = browserWithSubscription()
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: true })
    vi.mocked(apiPost).mockResolvedValue({ ok: true })
    await ensurePushSubscription(true)
    expect(readReadinessStore().subscribedAt).not.toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))

    await forgetPushRegistration(3_000)
    expect(readReadinessStore().subscribedAt).toBeNull() // «Alarm-Abo» red, with its fix

    // the next sign-in subscribes without a user gesture – a browser may refuse that
    pushManager.subscribe.mockRejectedValueOnce(new DOMException('not allowed', 'NotAllowedError'))
    expect(await ensurePushSubscription(true)).toBe(false)
    expect(readReadinessStore().subscribedAt).toBeNull() // never silently green

    expect(await ensurePushSubscription(true)).toBe(true) // the row's fix, a tap
    expect(readReadinessStore().subscribedAt).not.toBeNull()
  })

  it('unsubscribes the browser even when the DELETE does not get through, and never rejects', async () => {
    const { unsubscribe } = browserWithSubscription()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))

    await expect(forgetPushRegistration(3_000)).resolves.toBeUndefined()
    expect(unsubscribe).toHaveBeenCalled() // the row's endpoint is dead: pruned at the next alarm
  })
})
