import { onNativeResume } from './onNativeResume'
import { setPushSession } from './nativePushSession'
import { isNativeApp } from './nativePlatform'
import { apiGet, apiPost, ApiError, timeoutSignal } from './api'
import { linkPageOwnsSession, linkSessionHeaders } from './linkMode'
import { patchReadinessStore, readReadinessStore } from './alarmReadiness'

/**
 * Web-Push subscription (killed-app alarms). The in-app alarm layer covers a foregrounded
 * PWA; the server push covers a swiped-away / OS-reclaimed one. Best-effort by design:
 * subscribe whenever (a) the deployment has VAPID keys, (b) the browser supports push,
 * and (c) notification permission is already granted — permission itself is only ever
 * requested from a user gesture (requestNotifyPermission), never here. (d) and never after
 * «Mitteilungen ausschalten» (lib/alarmReadiness · optedOut) until it is switched back on.
 *
 * Every successful registration is dated in the device's readiness record (`subscribedAt`): the
 * server drops a registration nobody renewed in 180 days, and the «Alarm-Abo» row turns red at
 * 150 so somebody sees it coming (3am sweep §1.3, 23.10.2026).
 *
 * «Abmelden» drops this browser's registration (`forgetPushRegistration`, lib/auth) without an
 * opt-out: the next sign-in on the device registers again.
 */

function b64ToUint8(base64: string): Uint8Array {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4)
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

let attempted = false

type SubscriptionJson = { endpoint: string; keys: { p256dh: string; auth: string } }

/** This browser's subscription as the server wants it, or null when there is none (or it is unusable). */
async function currentSubscription(): Promise<SubscriptionJson | null> {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null
    const reg = await navigator.serviceWorker.ready
    const json = (await reg.pushManager.getSubscription())?.toJSON()
    if (!json?.endpoint || !json.keys?.p256dh || !json.keys?.auth) return null
    return { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } }
  } catch { return null }
}

/** A public key alone cannot send. The server checks the pair. */
async function pushKey(): Promise<string | null> {
  const { key, enabled } = await apiGet<{ key: string | null; enabled: boolean }>('/api/push/vapid-key')
  return enabled ? key : null
}

/** Does this deployment push at all (a VAPID pair, for the phone app Firebase)? Cached per page life. */
let available: Promise<boolean | null> | null = null
export function pushAvailable(): Promise<boolean | null> {
  if (isNativeApp()) return available ??= import('./native/push').then(m => m.supported() && stationRings()).catch(() => { available = null; return null })
  available ??= pushKey()
    .then(Boolean)
    .catch(() => { available = null; return null })
  return available
}

/** Can the station ring this phone (Firebase is configured)? Without an answer the phone's own word stands. */
async function stationRings(): Promise<boolean> {
  return (await apiGet<{ native?: boolean }>('/api/push/vapid-key', { timeoutMs: 3000 }).catch(() => { available = null; return null }))?.native !== false
}

/** Register for the signed-in account. Native also reconfirms after a reconnect or return from settings. */
export function watchPushRegistration(account: string) {
  const register = () => { void ensurePushSubscription(false, account) }
  register()
  if (!isNativeApp()) return
  const stopResume = onNativeResume(register)
  window.addEventListener('online', register)
  return () => {
    stopResume()
    window.removeEventListener('online', register)
  }
}

/** Date a registration that went through – unless «Mitteilungen ausschalten» was tapped while it was under way:
 *  the subscription is dropped then, and a date would keep the «Alarm-Abo» row green. */
function stampRegistered(): boolean {
  if (readReadinessStore().optedOut) return false
  patchReadinessStore({ subscribedAt: Date.now() })
  return true
}

/** How this page's web registration stands (`ensurePushSubscription`), for the Karte's sign to read:
 *  `failed`: the browser gave no subscription, or its new one never reached the server. `unsure`: the
 *  subscription it already held was not renewed, or there was nothing to try. */
export type Registration = 'pending' | 'ok' | 'failed' | 'unsure'
let registration: Registration | null = null
/** the newest attempt: an older one that ends later says nothing any more */
let registrationTry = 0
const registrationListeners = new Set<() => void>()
function setRegistration(next: Registration | null) {
  registration = next
  // called in the middle of a registration and of a clean-up: a listener's error must stop neither
  for (const fn of registrationListeners) { try { fn() } catch (e) { console.error(e) } }
}
/** null: none was tried since the page started or since «Abmelden» */
export const pushRegistration = () => registration
export const onPushRegistration = (fn: () => void) => { registrationListeners.add(fn); return () => { registrationListeners.delete(fn) } }

/** Does this browser hold a subscription right now? Only looks, never subscribes. null: it cannot say
 *  (no service worker yet). */
export async function pushSubscribed(): Promise<boolean | null> {
  try {
    // getRegistration, not `.ready`, which waits forever without a worker
    const reg = await navigator.serviceWorker.getRegistration()
    return reg?.pushManager ? !!(await reg.pushManager.getSubscription()) : null
  } catch { return null }
}

/** Idempotent per session; call after login and again after a permission grant. */
export async function ensurePushSubscription(force = false, account?: string): Promise<boolean> {
  // ⚠️ Not from a page whose own link session answers (the Atemschutz-Link, the terminal): the
  // push routes are on no link allowlist, and each Trupp-Formular's permission ask
  // (alarm · ensureNotifyPermission) re-ran this as a 403 (RBAC audit §3, 22.10.2026). The
  // Atemschutz alarm still rings there – tone and the page's own notification.
  if (linkPageOwnsSession()) return false
  if (isNativeApp()) return import('./native/push').then(m => m.register(account)).catch(() => false)
  if (attempted && !force) return false
  attempted = true
  if (readReadinessStore().optedOut) return false
  const mine = ++registrationTry
  // `failed` stands until a try goes through: a new one is no better before that
  let result: Registration = registration === 'failed' ? 'failed' : 'unsure'
  if (result !== 'failed') setRegistration('pending')
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false
    const key = await pushKey()
    if (!key) return false // deployment has no VAPID keys — push disabled
    const reg = await navigator.serviceWorker.ready
    const held = await reg.pushManager.getSubscription()
    // a new subscription counts for nothing until the POST below is through
    if (!held) result = 'failed'
    const sub =
      held ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: b64ToUint8(key).buffer as ArrayBuffer,
      }))
    if (readReadinessStore().optedOut) return false // «Mitteilungen ausschalten» meanwhile: never even posted
    const json = sub.toJSON()
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return false
    await apiPost('/api/push/subscriptions', { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } })
    result = 'ok'
    return stampRegistered()
  } catch {
    return false // never let push plumbing break the app
  } finally {
    // «Mitteilungen ausschalten» tapped while this ran found nothing to drop yet: what was registered since goes too
    if (readReadinessStore().optedOut) await disablePush()
    if (mine === registrationTry) setRegistration(result)
  }
}

/** Renew this browser's registration WITHOUT a session: the subscription's own endpoint + keys
 *  are the credential (api/push · renew). For a device whose login lapsed — the server would
 *  otherwise drop the registration at 180 d and the next alarm would find nobody. */
export async function renewPushSubscription(): Promise<boolean> {
  if (isNativeApp()) return false // native renewal requires the signed-in POST already attempted by the row
  const sub = await currentSubscription()
  if (!sub) return false
  const mine = registrationTry
  try {
    const r = await fetch('/api/push/subscriptions/renew', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub) })
    if (!r.ok) return false
    if (mine === registrationTry) setRegistration('ok')
    return stampRegistered()
  } catch { return false }
}

/** «Mitteilungen ausschalten»: drop the browser's subscription and the server's row, and
 *  remember the choice so no boot re-subscribes. Reversible: `enablePush`. The registration's date
 *  goes with it: kept, a later «einschalten» that the browser refuses left the «Alarm-Abo» row
 *  green over a device that gets no alarm. */
export async function disablePush(): Promise<void> {
  patchReadinessStore({ optedOut: true, laterUntil: null, subscribedAt: null })
  optingOut = isNativeApp()
    ? import('./native/push').then((m) => m.unregister(true))
    : forgetPushRegistration(OPT_OUT_TIMEOUT_MS)
  await optingOut
}
/** How long the opt-out's DELETE may take: an «einschalten» waits behind it. */
const OPT_OUT_TIMEOUT_MS = 3_000

/** The last opt-out, until its round trips are through: an «einschalten» right after it (its ↶)
 *  registers behind it, or the opt-out would end the registration that was just dated. */
let optingOut: Promise<unknown> = Promise.resolve()

/** «Abmelden» (and the round trips of «Mitteilungen ausschalten»): drop THIS browser's registration – first the browser's subscription, then the
 *  server's row of that endpoint (api/push · unsubscribe; the account's other devices keep
 *  theirs). Best effort, never rejects; lib/auth starts it beside the logout POST, and the DELETE
 *  gives up after `timeoutMs`. The browser goes first: a sign-in in this or another tab then
 *  registers a NEW endpoint instead of re-posting the one being dropped, and a DELETE that is
 *  refused (the logout landed first) or not reached (offline) leaves only a row whose endpoint is
 *  dead – the sender prunes it at the next alarm (push · `_send_one` answers 404/410 as «gone»).
 *  On its own no opt-out (`disablePush`): the next sign-in's App mount registers again – and until one
 *  succeeds, the readiness record says this device is not registered. A phone app resolves to its
 *  token instead: the logout carries it to the server. */
export async function forgetPushRegistration(timeoutMs: number): Promise<string | undefined> {
  attempted = false
  registrationTry++
  setRegistration(null)
  try {
    if (isNativeApp()) {
      setPushSession(null)
      return (await import('./native/push')).unregister()
    }
    // getRegistration, not `.ready`: no worker means no subscription, and `.ready` would wait forever
    const sub = await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription()
    const json = sub?.toJSON()
    if (!sub || !json?.endpoint || !json.keys?.p256dh || !json.keys?.auth) return
    const body = JSON.stringify({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } })
    try { await sub.unsubscribe() } catch { /* the browser refused: the server's row goes all the same */ }
    // The next sign-in's App mount has to SUBSCRIBE anew, without a user gesture, and a browser may
    // refuse that. Undated, the «Alarm-Abo» row turns red with its fix (a tap) instead of
    // staying green over a device that gets no alarm (alarmReadiness · readinessRows).
    patchReadinessStore({ subscribedAt: null })
    // ⚠️ A bare fetch, not the api client: its 401 → refresh would rotate the cookies behind the
    // logout, and a fresh access cookie would outlive the sign-out.
    await fetch('/api/push/subscriptions', {
      method: 'DELETE',
      headers: { ...linkSessionHeaders(), 'content-type': 'application/json' },
      body,
      signal: timeoutSignal(timeoutMs),
    })
  } catch { /* no worker or push here, or the DELETE did not get through */ }
}

/** «Mitteilungen aus · einschalten»: forget the opt-out and register again (permission permitting). */
export async function enablePush(): Promise<boolean> {
  patchReadinessStore({ optedOut: false })
  await optingOut
  return ensurePushSubscription(true)
}

/** `unknown`: the test went out on time, but the server could not be asked how it went */
export type TestPushOutcome = 'sent' | 'wait' | 'unavailable' | 'unregistered' | 'failed' | 'unknown'

/** The page is in front: at once, or when the phone is unlocked again. */
const inFront = () => new Promise<void>((done) => {
  if (document.visibilityState === 'visible') { done(); return }
  const look = () => {
    if (document.visibilityState !== 'visible') return
    document.removeEventListener('visibilitychange', look)
    done()
  }
  document.addEventListener('visibilitychange', look)
})

/** How a Testalarm that waited on the server went – asked once it is due AND somebody looks at this
 *  page again (a locked phone runs no timer and shows no toast). Asked for 15 s: the server gives the
 *  push service ten, and a phone that was just unlocked may have no network for a moment. */
async function testOutcome(endpoint: string, delaySeconds: number): Promise<string> {
  await new Promise((done) => setTimeout(done, delaySeconds * 1000))
  for (let i = 0; i < 10; i++) {
    await new Promise((done) => setTimeout(done, 1500))
    await inFront()
    try {
      const { outcome } = await apiPost<{ outcome: string }>('/api/push/test/result', { endpoint })
      if (outcome !== 'scheduled') return outcome
    } catch { /* once more */ }
  }
  return 'unknown'
}

/** Only a provider's «gone» invalidates the browser endpoint. A 404 here means the server
 *  lost its row. Another tab may already have installed a different endpoint during the test. */
async function retireRegistration(endpoint: string, gone: boolean): Promise<boolean> {
  try {
    const reg = await navigator.serviceWorker.ready
    const current = await reg.pushManager.getSubscription()
    if (current && current.endpoint !== endpoint) return false
    patchReadinessStore({ subscribedAt: null, lastTest: null, lastCheck: null })
    if (gone && current) return await current.unsubscribe()
    return true
  } catch { return false }
}

/** The test names this installation's registered token, including after a resume. */
async function testNativePush(onScheduled: (delaySeconds: number) => void): Promise<TestPushOutcome> {
  try {
    const native = await import('./native/push')
    if (!await ensurePushSubscription(true)) return 'unregistered'
    const token = native.registeredToken()
    if (!token) return 'unregistered'
    const endpoint = 'native:' + token
    const { delay_seconds: delay } = await apiPost<{ delay_seconds: number }>('/api/push/test', { endpoint })
    onScheduled(delay)
    const outcome = await testOutcome(endpoint, delay)
    if (token !== native.registeredToken()) return 'unregistered'
    if (outcome === 'gone') {
      patchReadinessStore({ subscribedAt: null, lastTest: null, lastCheck: null })
      return 'unregistered'
    }
    if (outcome === 'unknown') return 'unknown'
    if (outcome !== 'accepted') return 'failed'
    patchReadinessStore({ lastTest: Date.now(), lastCheck: Date.now() })
    return 'sent'
  } catch (e) { return e instanceof ApiError && e.status === 429 ? 'wait' : 'failed' }
}

/** Test this device only. Repair a missing web registration or a dead endpoint at most once.
 *  The server sends it some seconds later: `onScheduled` tells the person to lock the phone now. */
export async function sendTestPush(onScheduled: (delaySeconds: number) => void = () => {}): Promise<TestPushOutcome> {
  setTestRunning(true)
  try { return await runTestPush(onScheduled) } finally { setTestRunning(false) }
}

/** Is a Testalarm of this page on its way? For every «Test» button, also one that is drawn anew
 *  meanwhile («Einstellungen» closed and opened again): a second tap would only be refused. */
export const testPushRunning = () => testRunning
export const subscribeTestPush = (l: () => void) => { testListeners.add(l); return () => { testListeners.delete(l) } }
let testRunning = false
const testListeners = new Set<() => void>()
const setTestRunning = (on: boolean) => { testRunning = on; for (const l of testListeners) l() }

async function runTestPush(onScheduled: (delaySeconds: number) => void): Promise<TestPushOutcome> {
  if (linkPageOwnsSession() || readReadinessStore().optedOut) return 'unregistered'
  if (isNativeApp()) return testNativePush(onScheduled)
  let sub = await currentSubscription()
  if (!sub && (await ensurePushSubscription(true))) sub = await currentSubscription()
  for (let attempt = 0; sub && attempt < 2; attempt++) {
    let gone = false
    try {
      const { delay_seconds: delay } = await apiPost<{ delay_seconds: number }>('/api/push/test', { endpoint: sub.endpoint })
      onScheduled(delay)
      const outcome = await testOutcome(sub.endpoint, delay)
      if (outcome === 'accepted') {
        patchReadinessStore({ lastTest: Date.now(), lastCheck: Date.now() })
        return 'sent'
      }
      if (outcome === 'unknown') return 'unknown'
      if (outcome !== 'gone') return 'failed'
      gone = true
    } catch (e) {
      if (!(e instanceof ApiError)) return 'failed'
      if (e.status === 429) return 'wait'
      if (e.status === 409) return 'unavailable'
      if (e.status !== 404) return 'failed'
    }
    if (!(await retireRegistration(sub.endpoint, gone))) return 'failed'
    if (attempt === 1 || !(await ensurePushSubscription(true))) break
    sub = await currentSubscription()
  }
  return 'unregistered'
}

/** The home-screen badge the service worker sets on a «Neuer Einsatz» push (sw-notify.js) —
 *  cleared whenever the app is in front (main.tsx · visibilitychange), because then the app shows
 *  the alarm itself. Unsupported browsers: no-op. */
export function clearAppBadge(): void {
  try { void navigator.clearAppBadge?.() } catch { /* not supported */ }
}
