// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof import('./api')>('./api')
  return { ...actual, apiGet: vi.fn(async () => ({ key: null, enabled: false })), apiPost: vi.fn() }
})
import { ApiError, apiGet, apiPost } from './api'
import { patchReadinessStore, readReadinessStore } from './alarmReadiness'
import { disablePush, enablePush, ensurePushSubscription, forgetPushRegistration, onPushRegistration, pushAvailable, pushRegistration, pushSubscribed, sendTestPush, renewPushSubscription } from './push'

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

// «Abmelden» drops this browser's registration, and – unlike «Mitteilungen ausschalten» – sets no opt-out:
// the next sign-in's App mount registers again.
describe('this browser’s registration', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); vi.mocked(apiPost).mockReset(); localStorage.clear() })

  const SUB = { endpoint: 'https://fcm.googleapis.com/fcm/send/tablet', keys: { p256dh: 'k1', auth: 'a1' } }
  /** a browser holding one subscription; `subscribe` hands out a fresh one */
  function browserWithSubscription() {
    let held: { toJSON: () => typeof SUB; unsubscribe: () => Promise<boolean> } | null = null
    const unsubscribe = vi.fn(async () => { held = null; return true })
    const fresh = (endpoint = SUB.endpoint) => ({ endpoint, toJSON: () => ({ ...SUB, endpoint }), unsubscribe })
    held = fresh()
    const pushManager = { getSubscription: async () => held, subscribe: vi.fn(async () => (held = fresh(SUB.endpoint + '-fresh'))) }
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
    expect(apiPost).toHaveBeenCalledWith('/api/push/subscriptions', { ...SUB, endpoint: SUB.endpoint + '-fresh' })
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

  it('says how the registration went: pending, then ok, and failed when a new subscription never reached the server', async () => {
    const { pushManager, unsubscribe } = browserWithSubscription()
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: true })
    const seen: unknown[] = []
    const stop = onPushRegistration(() => seen.push(pushRegistration()))
    await ensurePushSubscription(true)
    expect(seen).toEqual(['pending', 'ok'])
    expect(await pushSubscribed()).toBe(true)

    // the one it holds is known to the server: a renewal that does not get through proves nothing
    vi.mocked(apiPost).mockRejectedValue(new Error('offline'))
    await ensurePushSubscription(true)
    expect(pushRegistration()).toBe('unsure')

    await unsubscribe()
    expect(await pushSubscribed()).toBe(false)
    await ensurePushSubscription(true)
    expect(pushManager.subscribe).toHaveBeenCalledOnce()
    expect(pushRegistration()).toBe('failed')
    vi.mocked(apiGet).mockRejectedValueOnce(new Error('offline'))
    await ensurePushSubscription(true)
    expect(pushRegistration()).toBe('failed')
    stop()
  })

  it('a renewal without a session clears a failed registration', async () => {
    const { unsubscribe } = browserWithSubscription()
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: true })
    await unsubscribe()
    vi.mocked(apiPost).mockRejectedValue(new Error('answer lost'))
    await ensurePushSubscription(true)
    expect(pushRegistration()).toBe('failed')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))
    expect(await renewPushSubscription()).toBe(true)
    expect(pushRegistration()).toBe('ok')
  })

  it('registers and cleans up all the same when a listener throws, and the other listeners still hear it', async () => {
    const { unsubscribe } = browserWithSubscription()
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: true })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const heard: unknown[] = []
    const stops = [onPushRegistration(() => { throw new Error('a broken sign') }), onPushRegistration(() => heard.push(pushRegistration()))]
    expect(await ensurePushSubscription(true)).toBe(true)
    expect(apiPost).toHaveBeenCalledOnce()
    await forgetPushRegistration(3_000)
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(heard.slice(-2)).toEqual(['ok', null])
    stops.forEach((stop) => stop())
  })

  it('unsubscribes the browser even when the DELETE does not get through, and never rejects', async () => {
    const { unsubscribe } = browserWithSubscription()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))

    await expect(forgetPushRegistration(3_000)).resolves.toBeUndefined()
    expect(unsubscribe).toHaveBeenCalled() // the row's endpoint is dead: pruned at the next alarm
  })

  it('«Mitteilungen ausschalten» wins over a registration still under way: no date is set after it', async () => {
    browserWithSubscription()
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: true })
    let registered = (_: { ok: boolean }) => {}
    vi.mocked(apiPost).mockImplementationOnce(() => new Promise((r) => { registered = r }) as never)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
    const under = ensurePushSubscription(true)
    await vi.waitFor(() => expect(apiPost).toHaveBeenCalled())
    await disablePush()
    registered({ ok: true })
    expect(await under).toBe(false)
    expect(readReadinessStore()).toMatchObject({ optedOut: true, subscribedAt: null })
  })

  it('«Mitteilungen ausschalten» while the first registration still waits for the key: what it registers goes too', async () => {
    const { pushManager } = browserWithSubscription()
    await (await pushManager.getSubscription())?.unsubscribe() // nothing registered yet
    let answer = (_: { key: string; enabled: boolean }) => {}
    vi.mocked(apiGet).mockImplementationOnce(() => new Promise((r) => { answer = r }) as never)
    vi.mocked(apiPost).mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
    const under = ensurePushSubscription(true)
    await disablePush()
    answer({ key: 'AAAA', enabled: true })
    vi.mocked(apiPost).mockClear()
    expect(await under).toBe(false)
    expect(apiPost).not.toHaveBeenCalled()
    expect(await pushManager.getSubscription()).toBeNull()
    expect(fetch).toHaveBeenCalledWith('/api/push/subscriptions', expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ ...SUB, endpoint: SUB.endpoint + '-fresh' }) }))
  })

  it('«Mitteilungen ausschalten» is through even where no service worker runs, so «einschalten» never waits for it', async () => {
    vi.stubGlobal('PushManager', function PushManager() {})
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: new Promise(() => {}), getRegistration: async () => undefined } })
    await expect(disablePush()).resolves.toBeUndefined()
    expect(await enablePush()).toBe(false)
  })

  it('drops the server\'s row even when the browser refuses to unsubscribe', async () => {
    const { unsubscribe } = browserWithSubscription()
    unsubscribe.mockRejectedValueOnce(new DOMException('no', 'AbortError'))
    const fetch = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetch)
    await disablePush()
    expect(fetch).toHaveBeenCalledWith('/api/push/subscriptions', expect.objectContaining({ method: 'DELETE' }))
  })

  it('«einschalten» right after «Mitteilungen ausschalten» registers behind it: the date stands for a subscription that is there', async () => {
    const { pushManager } = browserWithSubscription()
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: true })
    vi.mocked(apiPost).mockResolvedValue({ ok: true })
    await ensurePushSubscription(true)
    let dropped = (_: Response) => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { dropped = r })))
    const out = disablePush()
    const on = enablePush()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    dropped(new Response(null, { status: 204 }))
    await out
    expect(await on).toBe(true)
    expect(readReadinessStore().subscribedAt).not.toBeNull()
    expect(await pushManager.getSubscription()).not.toBeNull()
  })

  // «Mitteilungen ausschalten» drops the registration too, so a later «einschalten» that the browser refuses
  // must not find the date of the old one and stay green.
  it('«Mitteilungen ausschalten» forgets the registration date; only a real registration sets it again', async () => {
    const { pushManager } = browserWithSubscription()
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: true })
    vi.mocked(apiPost).mockResolvedValue({ ok: true })
    await ensurePushSubscription(true)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))

    await disablePush()
    expect(readReadinessStore()).toMatchObject({ optedOut: true, subscribedAt: null })

    pushManager.subscribe.mockRejectedValueOnce(new DOMException('not allowed', 'NotAllowedError'))
    expect(await enablePush()).toBe(false)
    expect(readReadinessStore()).toMatchObject({ optedOut: false, subscribedAt: null }) // «Alarm-Abo» red

    expect(await enablePush()).toBe(true)
    expect(readReadinessStore().subscribedAt).not.toBeNull()
  })

  it('keeps an unreachable sender distinct from a disabled sender and asks again', async () => {
    vi.mocked(apiGet).mockRejectedValueOnce(new TypeError('offline'))
    expect(await pushAvailable()).toBeNull()
  })

  it('requires an enabled sender even when the public key exists', async () => {
    browserWithSubscription()
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: false })
    expect(await pushAvailable()).toBe(false)
    expect(await ensurePushSubscription(true)).toBe(false)
    expect(apiPost).not.toHaveBeenCalled()
  })

  // The server sends the test some seconds after the tap, so the phone can be locked first (owner,
  // 24.12.2026: sent at once, it only ever showed that the OPEN app gets it).
  const SCHEDULED = { ok: true, outcome: 'scheduled', delay_seconds: 10 }
  const testAndWait = async (onScheduled?: (s: number) => void) => {
    vi.useFakeTimers()
    try {
      const outcome = sendTestPush(onScheduled)
      await vi.advanceTimersByTimeAsync(60_000)
      return await outcome
    } finally { vi.useRealTimers() }
  }

  it('says when the test comes, and asks how it went only when the phone is unlocked again', async () => {
    browserWithSubscription()
    vi.mocked(apiPost).mockResolvedValueOnce(SCHEDULED).mockResolvedValueOnce({ outcome: 'accepted' })
    const locked = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const onScheduled = vi.fn()
    vi.useFakeTimers()
    try {
      const outcome = sendTestPush(onScheduled)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(onScheduled).toHaveBeenCalledExactlyOnceWith(10)
      expect(apiPost).toHaveBeenCalledOnce()

      locked.mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      expect(await outcome).toBe('sent')
      expect(apiPost).toHaveBeenLastCalledWith('/api/push/test/result', { endpoint: SUB.endpoint })
      expect(readReadinessStore().lastTest).not.toBeNull()
    } finally { vi.useRealTimers(); locked.mockRestore() }
  })

  it('claims neither «sent» nor «failed» when the server cannot be asked', async () => {
    browserWithSubscription()
    vi.mocked(apiPost).mockResolvedValueOnce(SCHEDULED).mockRejectedValue(new TypeError('offline'))
    expect(await testAndWait()).toBe('unknown')
    expect(readReadinessStore().lastTest).toBeNull()
  })

  it('replaces a gone endpoint and sends the test to the new one once', async () => {
    const { unsubscribe } = browserWithSubscription()
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: true })
    vi.mocked(apiPost).mockResolvedValueOnce(SCHEDULED).mockResolvedValueOnce({ outcome: 'gone' })
      .mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(SCHEDULED).mockResolvedValueOnce({ outcome: 'accepted' })
    expect(await testAndWait()).toBe('sent')
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(apiPost).toHaveBeenNthCalledWith(4, '/api/push/test', { endpoint: SUB.endpoint + '-fresh' })
    expect(readReadinessStore().subscribedAt).not.toBeNull()
  })

  it('leaves a gone device unregistered when the browser refuses a replacement', async () => {
    const { pushManager } = browserWithSubscription()
    patchReadinessStore({ subscribedAt: Date.now(), lastTest: Date.now() })
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: true })
    vi.mocked(apiPost).mockResolvedValueOnce(SCHEDULED).mockResolvedValueOnce({ outcome: 'gone' })
    pushManager.subscribe.mockRejectedValueOnce(new DOMException('not allowed', 'NotAllowedError'))
    expect(await testAndWait()).toBe('unregistered')
    expect(readReadinessStore()).toMatchObject({ subscribedAt: null, lastTest: null, optedOut: false })
  })

  it('stops after one repair on repeated 404s without dropping a healthy browser subscription', async () => {
    const { unsubscribe } = browserWithSubscription()
    vi.mocked(apiGet).mockResolvedValue({ key: 'AAAA', enabled: true })
    const missing = new ApiError(404, 'missing')
    vi.mocked(apiPost).mockRejectedValueOnce(missing).mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(missing).mockRejectedValue(new Error('unexpected retry'))
    expect(await sendTestPush()).toBe('unregistered')
    expect(apiPost).toHaveBeenCalledTimes(3)
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(readReadinessStore().subscribedAt).toBeNull()
  })

  it('keeps a replacement that arrived while the old endpoint was being tested', async () => {
    const { unsubscribe, pushManager } = browserWithSubscription()
    vi.mocked(apiPost).mockResolvedValueOnce(SCHEDULED).mockImplementationOnce(async () => {
      await pushManager.subscribe()
      return { outcome: 'gone' }
    })
    patchReadinessStore({ subscribedAt: 123 })
    expect(await testAndWait()).toBe('failed')
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(readReadinessStore().subscribedAt).toBe(123)
  })

  it('leaves an opt-out alone even if the browser still holds the subscription', async () => {
    browserWithSubscription()
    patchReadinessStore({ optedOut: true })
    expect(await sendTestPush()).toBe('unregistered')
    expect(apiPost).not.toHaveBeenCalled()
  })
})
