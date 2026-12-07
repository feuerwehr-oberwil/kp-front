// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { alarmReady, readinessRows, readReadinessStore } from '../alarmReadiness'

const { plugin, post, status, deleteToken } = vi.hoisted(() => ({
  plugin: { listChannels: vi.fn(), checkPermissions: vi.fn(), requestPermissions: vi.fn(), register: vi.fn(), createChannel: vi.fn(), addListener: vi.fn() },
  post: vi.fn(), status: vi.fn(), deleteToken: vi.fn(),
}))
vi.mock('./areaNetwork', () => ({ network: { notificationStatus: status, deletePushToken: deleteToken } }))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => true } }))
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: plugin }))
vi.mock('../api', () => ({ ApiError: class extends Error {}, apiPost: post, timeoutSignal: (ms: number) => AbortSignal.timeout(ms) }))

let token = 'token'
let emit: (event: { value: string }) => void
beforeEach(() => {
  token = 'token'
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  plugin.checkPermissions.mockResolvedValue({ receive: 'granted' })
  plugin.addListener.mockImplementation((event, listener) => { if (event === 'registration') emit = listener })
  plugin.register.mockImplementation(async () => emit({ value: token }))
  vi.resetModules()
  vi.clearAllMocks()
  status.mockResolvedValue({ enabled: true, hasChannels: true })
  deleteToken.mockResolvedValue(undefined)
  localStorage.clear()
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

it('registers after an explicit grant, confirms rotated tokens and removes the current token on logout', async () => {
  const push = await import('./push')
  await push.startNativePush()
  expect(plugin.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: 'alarm', importance: 4, vibration: true, visibility: 1, sound: 'kp_alarm.wav' }))
  expect(plugin.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: 'hinweise', importance: 3 }))
  plugin.checkPermissions.mockResolvedValue({ receive: 'prompt' })
  expect(await push.register('one')).toBe(false)
  expect(plugin.requestPermissions).not.toHaveBeenCalled()
  plugin.requestPermissions.mockResolvedValue({ receive: 'granted' })
  expect(await push.permission(true)).toBe('granted')
  plugin.checkPermissions.mockResolvedValue({ receive: 'granted' })
  post.mockRejectedValueOnce(new Error('offline'))
  expect(await push.register()).toBe(false)
  expect(readReadinessStore().subscribedAt).toBeNull()
  expect(await push.register()).toBe(true)
  emit({ value: 'rotated' })
  await vi.waitFor(() => expect(post).toHaveBeenLastCalledWith('/api/push/native', { token: 'rotated', user_id: 'one', platform: 'android' }, undefined, 3000))
  expect(readReadinessStore().nativeUserId).toBe('one')
  expect(push.unregister()).toBe('rotated')
  expect(deleteToken).toHaveBeenCalledOnce()
  expect(readReadinessStore().subscribedAt).toBeNull()
  emit({value:'late'})
  await Promise.resolve()
  expect(post).toHaveBeenCalledTimes(3)
})

it('Undo during Firebase deletion registers the fresh token', async () => {
  const remove = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response())
  let releaseDeletion!: () => void
  const pendingDeletion = new Promise<void>(resolve => { releaseDeletion = resolve })
  token = 'original'
  deleteToken.mockImplementationOnce(async () => { await pendingDeletion; token = 'fresh' })
  try {
    const { disablePush, enablePush, ensurePushSubscription } = await import('../push')
    expect(await ensurePushSubscription(false, 'one')).toBe(true)
    const removal = disablePush()
    await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce())
    const undo = enablePush()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(plugin.register).toHaveBeenCalledTimes(1)
    releaseDeletion()
    await removal
    expect(await undo).toBe(true)
    expect(post).toHaveBeenLastCalledWith('/api/push/native', { token: 'fresh', user_id: 'one', platform: 'android' }, undefined, 3000)
  } finally { releaseDeletion() }
})

it('an online event during logout cannot recreate the departing registration', async () => {
  const { ensurePushSubscription, forgetPushRegistration } = await import('../push')
  const online = () => { void ensurePushSubscription(false, 'old') }
  window.addEventListener('online', online)
  try {
    expect(await ensurePushSubscription(false, 'old')).toBe(true)
    const removed = forgetPushRegistration(3000)
    window.dispatchEvent(new Event('online'))
    expect(await removed).toBe('token')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(post).toHaveBeenCalledTimes(1)
  } finally { window.removeEventListener('online', online) }
})

it('sign-in after stalled Firebase deletion confirms the new account within five seconds', async () => {
  const native = await import('./push')
  const { setPushSession } = await import('../nativePushSession')
  localStorage.setItem('kp.native.push.token', 'original')
  deleteToken.mockReturnValueOnce(new Promise<void>(() => {}))
  vi.useFakeTimers()
  native.unregister()
  setPushSession('new')
  const signedIn = native.register('new')
  await vi.advanceTimersByTimeAsync(5000)
  expect(await signedIn).toBe(true)
  expect(readReadinessStore().nativeUserId).toBe('new')
})

it.each([
  [true, 0, 'channelOff'], [false, 4, 'appOff'],
] as const)('blocked Android notifications give the settings fix (%s, %s)', async (enabled, importance, sub) => {
  const native = await import('./push')
  status.mockResolvedValue({ enabled, hasChannels: true })
  plugin.listChannels.mockResolvedValue({ channels: [{ id: 'alarm', importance }] })
  const rows = readinessRows({ native: true, standalone: true, platform: 'android', permission: await native.alarmPermission(),
    now: 100, subscribedAt: 100, role: 'editor', sessionUntil: null })
  expect(alarmReady(rows)).toBe(false)
  expect(rows[0]).toMatchObject({ sub, fix: 'notificationSettings' })
})

it('a gone test alarm clears server confirmation and offers registration', async () => {
  const { ensurePushSubscription, sendTestPush } = await import('../push')
  expect(await ensurePushSubscription(false, 'one')).toBe(true)
  post.mockImplementation(async path => path === '/api/push/test' ? { ok: false, outcome: 'gone' } : { ok: true })
  expect(await sendTestPush()).toBe('unregistered')
  expect(readReadinessStore().subscribedAt).toBeNull()
  const rows = readinessRows({ native: true, standalone: true, platform: 'android', permission: 'granted',
    now: Date.now(), subscribedAt: readReadinessStore().subscribedAt, role: 'editor', sessionUntil: null })
  expect(rows.find(row => row.key === 'subscription')?.fix).toBe('renew')
})
