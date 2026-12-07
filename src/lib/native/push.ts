// Android receives FCM tokens from Capacitor. A token only counts after the current session's POST succeeds.
import { allowsPushSession } from '../nativePushSession'
import { network } from './areaNetwork'
import { Capacitor } from '@capacitor/core'
import { PushNotifications as plugin } from '@capacitor/push-notifications'
import { ApiError, apiPost, timeoutSignal } from '../api'
import { patchReadinessStore, readReadinessStore } from '../alarmReadiness'

const tokenKey = 'kp.native.push.token'
export const supported = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('PushNotifications')
export const registeredToken = () => localStorage.getItem(tokenKey)
let active = false
let owner: string | undefined
let epoch = 0
let listeners: Promise<void> | undefined
let writes = Promise.resolve()
let firebaseDeletion = Promise.resolve()
let finish: ((ok: boolean) => void) | undefined
let registering: Promise<boolean> | undefined

/** Read permission without opening an OS dialog. Only the explicit readiness action requests it. */
export async function permission(ask = false): Promise<NotificationPermission | 'unsupported'> {
  if (!supported()) return 'unsupported'
  const { receive } = ask ? await plugin.requestPermissions() : await plugin.checkPermissions()
  return receive === 'granted' || receive === 'denied' ? receive : 'default'
}

/** The Android runtime permission, global notification switch and alarm channel all gate delivery. */
export async function alarmPermission() {
  const grant = await permission()
  if (grant === 'denied') return 'appOff'
  if (grant !== 'granted') return grant
  const status = await network.notificationStatus()
  if (!status.enabled) return 'appOff'
  if (status.hasChannels) {
    await startNativePush()
    const { channels } = await plugin.listChannels()
    if (!channels.some(channel => channel.id === 'alarm' && (channel.importance ?? 0) > 0)) return 'channelOff'
  }
  return grant
}

async function listen() {
  await plugin.addListener('pushNotificationActionPerformed', ({ notification }) => {
    const path: unknown = notification.data?.url
    if (typeof path !== 'string' || !(path === '/' || path.startsWith('/?kpn=') || path.startsWith('/besuche/'))) return
    const url = new URL(path, location.origin)
    if (url.origin === location.origin && (url.pathname === '/' || url.pathname.startsWith('/besuche/'))) location.assign(url.href)
  })
  await plugin.addListener('registrationError', () => finish?.(false))
  await plugin.addListener('registration', ({ value }) => {
    if (!active || !allowsPushSession(owner) || readReadinessStore().optedOut) return
    const generation = epoch
    const complete = finish
    writes = writes.then(async () => {
      if (generation !== epoch || !allowsPushSession(owner)) return
      try {
        if (registeredToken() !== value) patchReadinessStore({ subscribedAt: null })
        localStorage.setItem(tokenKey, value)
        await apiPost('/api/push/native', { token: value, platform: Capacitor.getPlatform() }, undefined, 3000)
        if (generation === epoch) {
          patchReadinessStore({ subscribedAt: Date.now(), nativeUserId: owner })
          complete?.(true)
        }
      } catch (error) {
        if (generation === epoch && error instanceof ApiError && [401, 403, 409].includes(error.status)) {
          patchReadinessStore({ subscribedAt: null })
        }
        complete?.(false)
      }
    })
  })
  const { hasChannels } = await network.notificationStatus()
  if (!hasChannels) return
  await plugin.createChannel({ id: 'alarm', name: 'Alarm', importance: 4, sound: 'kp_alarm.wav', vibration: true, visibility: 1 })
  await plugin.createChannel({ id: 'hinweise', name: 'Hinweise', importance: 3 })
}

export function startNativePush() {
  if (supported()) listeners ??= listen()
  return listeners
}

export async function register(account?: string): Promise<boolean> {
  if (!allowsPushSession(account ?? owner)) return false
  if (account && owner !== account) {
    epoch++
    active = false
    finish?.(false)
    owner = account
  }
  if (!owner) return false
  const generation = epoch
  if (!supported() || readReadinessStore().optedOut || await permission() !== 'granted') return false
  await startNativePush()
  await Promise.all([writes, firebaseDeletion])
  if (generation !== epoch || !allowsPushSession(owner)) return false
  active = true
  registering ??= new Promise<boolean>(resolve => {
    const timer = setTimeout(() => done(false), 20000)
    const done = (ok: boolean) => { clearTimeout(timer); if (finish === done) finish = undefined; resolve(ok) }
    finish = done
    void plugin.register().catch(() => done(false))
  }).finally(() => { registering = undefined })
  return registering
}

export async function unregister(timeoutMs: number, reason: 'logout' | 'optOut') {
  active = false
  if (reason === 'logout') owner = undefined
  epoch++
  finish?.(false)
  const token = registeredToken()
  localStorage.removeItem(tokenKey)
  patchReadinessStore({ subscribedAt: null, nativeUserId: undefined })
  const signal = timeoutSignal(timeoutMs)
  if (supported() && token) {
    // Invalidate the installation independently. Undo and the next registration wait for Firebase.
    firebaseDeletion = network.deletePushToken().catch(() => {})
    // A POST already sent with this session must settle before its DELETE.
    writes = writes.then(async () => {
      if (signal?.aborted) return
      await fetch('/api/push/native', {
        method: 'DELETE', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, platform: Capacitor.getPlatform() }), signal,
      })
    }).catch(() => {})
  }
  if (reason === 'optOut') {
    await Promise.all([writes, firebaseDeletion])
    return
  }
  // The deadline includes time behind an admitted POST. Logout only needs the session-bound writes.
  if (!signal) return writes
  await Promise.race([writes, new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))])
}
