// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { readReadinessStore } from '../alarmReadiness'

const { plugin, post } = vi.hoisted(() => ({
  plugin: { checkPermissions: vi.fn(), requestPermissions: vi.fn(), register: vi.fn(), unregister: vi.fn(), createChannel: vi.fn(), addListener: vi.fn() },
  post: vi.fn(),
}))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => true } }))
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: plugin }))
vi.mock('../api', () => ({ ApiError: class extends Error {}, apiPost: post, timeoutSignal: () => undefined }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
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
    await push.unregister(3000)
    expect(remove).toHaveBeenCalledWith('/api/push/native', expect.objectContaining({ method: 'DELETE', body: JSON.stringify({token:'rotated', platform:'android'}) }))
    expect(plugin.unregister).toHaveBeenCalledOnce()
    expect(readReadinessStore().subscribedAt).toBeNull()
    emit({value:'late'})
    await Promise.resolve()
    expect(post).toHaveBeenCalledTimes(3)
  } finally { remove.mockRestore() }
})
