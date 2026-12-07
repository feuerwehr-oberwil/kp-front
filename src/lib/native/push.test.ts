// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { alarmReady, readinessRows, readReadinessStore } from '../alarmReadiness'

const { plugin, post, status } = vi.hoisted(() => ({
  plugin: { listChannels: vi.fn(), checkPermissions: vi.fn(), requestPermissions: vi.fn(), register: vi.fn(), unregister: vi.fn(), createChannel: vi.fn(), addListener: vi.fn() },
  post: vi.fn(), status: vi.fn(),
}))
vi.mock('./areaNetwork', () => ({ network: { notificationStatus: status } }))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => true } }))
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: plugin }))
vi.mock('../api', () => ({ ApiError: class extends Error {}, apiPost: post, timeoutSignal: () => undefined }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  status.mockResolvedValue({ enabled: true, hasChannels: true })
  localStorage.clear()
})

it('registers after an explicit grant, confirms rotated tokens and removes the current token on logout', async () => {
  let emit = (_token: {value: string}) => {}
  plugin.addListener.mockImplementation((event, handler) => { if (event === 'registration') emit = handler })
  plugin.register.mockImplementation(async () => emit({ value: 'initial' }))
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
  await vi.waitFor(() => expect(post).toHaveBeenLastCalledWith('/api/push/native', { token: 'rotated', platform: 'android' }, undefined, 3000))
  expect(readReadinessStore().nativeUserId).toBe('one')
  const remove = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response())
  try {
    await push.unregister(3000, 'logout')
    expect(remove).toHaveBeenCalledWith('/api/push/native', expect.objectContaining({ method: 'DELETE', body: JSON.stringify({token:'rotated', platform:'android'}) }))
    expect(plugin.unregister).toHaveBeenCalledOnce()
    expect(readReadinessStore().subscribedAt).toBeNull()
    emit({value:'late'})
    await Promise.resolve()
    expect(post).toHaveBeenCalledTimes(3)
  } finally { remove.mockRestore() }
})


it('opt-out followed by opt-in registers again without a new login', async () => {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  const remove = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response())
  try {
    const { disablePush, enablePush, ensurePushSubscription } = await import('../push')
    plugin.checkPermissions.mockResolvedValue({ receive: 'granted' })
    plugin.addListener.mockImplementation((event, handler) => {
      if (event === 'registration') plugin.register.mockImplementation(async () => handler({ value: 'token' }))
    })
    expect(await ensurePushSubscription(false, 'one')).toBe(true)
    await disablePush()
    expect(await enablePush()).toBe(true)
    expect(post).toHaveBeenCalledTimes(2)
  } finally { remove.mockRestore(); vi.unstubAllGlobals() }
})

it.each([
  [true, 0, 'channelOff'], [false, 4, 'appOff'],
] as const)('blocked Android notifications give the settings fix (%s, %s)', async (enabled, importance, sub) => {
  const native = await import('./push')
  plugin.checkPermissions.mockResolvedValue({ receive: 'granted' })
  status.mockResolvedValue({ enabled, hasChannels: true })
  plugin.listChannels.mockResolvedValue({ channels: [{ id: 'alarm', importance }] })
  const rows = readinessRows({ native: true, standalone: true, platform: 'android', permission: await native.alarmPermission(),
    now: 100, subscribedAt: 100, role: 'editor', sessionUntil: null })
  expect(alarmReady(rows)).toBe(false)
  expect(rows[0]).toMatchObject({ sub, fix: 'notificationSettings' })
})

it('a gone test alarm clears server confirmation and offers registration', async () => {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  try {
    const { ensurePushSubscription, sendTestPush } = await import('../push')
    plugin.checkPermissions.mockResolvedValue({ receive: 'granted' })
    plugin.addListener.mockImplementation((event, handler) => {
      if (event === 'registration') plugin.register.mockImplementation(async () => handler({ value: 'token' }))
    })
    expect(await ensurePushSubscription(false, 'one')).toBe(true)
    post.mockImplementation(async path => path === '/api/push/test' ? { ok: false, outcome: 'gone' } : { ok: true })
    expect(await sendTestPush()).toBe('unregistered')
    expect(readReadinessStore().subscribedAt).toBeNull()
    const rows = readinessRows({ native: true, standalone: true, platform: 'android', permission: 'granted',
      now: Date.now(), subscribedAt: readReadinessStore().subscribedAt, role: 'editor', sessionUntil: null })
    expect(rows.find(row => row.key === 'subscription')?.fix).toBe('renew')
  } finally { vi.unstubAllGlobals() }
})
