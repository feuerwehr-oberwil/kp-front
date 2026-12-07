// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { alarmReady, readinessRows, readReadinessStore } from '../alarmReadiness'

const { plugin, post, status, deleteToken } = vi.hoisted(() => ({
  plugin: { listChannels: vi.fn(), checkPermissions: vi.fn(), requestPermissions: vi.fn(), register: vi.fn(), createChannel: vi.fn(), addListener: vi.fn() },
  post: vi.fn(), status: vi.fn(), deleteToken: vi.fn(),
}))
vi.mock('./areaNetwork', () => ({ network: { notificationStatus: status, deletePushToken: deleteToken } }))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => true } }))
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: plugin }))
vi.mock('../api', () => ({ ApiError: class extends Error {}, apiPost: post, timeoutSignal: (ms: number) => AbortSignal.timeout(ms) }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  status.mockResolvedValue({ enabled: true, hasChannels: true })
  deleteToken.mockResolvedValue(undefined)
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
    expect(deleteToken).toHaveBeenCalledOnce()
    expect(readReadinessStore().subscribedAt).toBeNull()
    emit({value:'late'})
    await Promise.resolve()
    expect(post).toHaveBeenCalledTimes(3)
  } finally { remove.mockRestore() }
})


it('Undo during Firebase deletion registers the fresh token', async () => {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  const remove = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response())
  let releaseDeletion!: () => void
  const pendingDeletion = new Promise<void>(resolve => { releaseDeletion = resolve })
  let currentToken = 'original'
  deleteToken.mockImplementationOnce(async () => { await pendingDeletion; currentToken = 'fresh' })
  try {
    const { disablePush, enablePush, ensurePushSubscription } = await import('../push')
    plugin.checkPermissions.mockResolvedValue({ receive: 'granted' })
    plugin.addListener.mockImplementation((event, handler) => {
      if (event === 'registration') plugin.register.mockImplementation(async () => handler({ value: currentToken }))
    })
    expect(await ensurePushSubscription(false, 'one')).toBe(true)
    const removal = disablePush()
    await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce())
    const undo = enablePush()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(plugin.register).toHaveBeenCalledTimes(1)
    releaseDeletion()
    await removal
    expect(await undo).toBe(true)
    expect(post).toHaveBeenLastCalledWith('/api/push/native', { token: 'fresh', platform: 'android' }, undefined, 3000)
  } finally { releaseDeletion(); remove.mockRestore(); vi.unstubAllGlobals() }
})

it('logout waits for the pending opt-out DELETE after the local token is cleared', async () => {
  const push = await import('./push')
  localStorage.setItem('kp.native.push.token', 'original')
  let finishDelete!: (response: Response) => void
  const remove = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => new Promise(resolve => { finishDelete = resolve }))
  try {
    const optOut = push.unregister(3000, 'optOut')
    await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce())
    expect(push.registeredToken()).toBeNull()
    const loggedOut = vi.fn()
    const logout = push.unregister(3000, 'logout').then(loggedOut)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(loggedOut).not.toHaveBeenCalled()
    finishDelete(new Response())
    await Promise.all([optOut, logout])
    expect(loggedOut).toHaveBeenCalledOnce()
  } finally { remove.mockRestore() }
})

it('an online event during logout cannot POST for the departing account', async () => {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  const { ensurePushSubscription, forgetPushRegistration } = await import('../push')
  const { setPushSession } = await import('../nativePushSession')
  const native = await import('./push')
  plugin.checkPermissions.mockResolvedValue({ receive: 'granted' })
  let emit = (_token: { value: string }) => {}
  plugin.addListener.mockImplementation((event, handler) => { if (event === 'registration') emit = handler })
  plugin.register.mockImplementation(async () => emit({ value: 'token' }))
  let finishDelete!: (response: Response) => void
  const remove = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => new Promise(resolve => { finishDelete = resolve }))
  const online = () => { void ensurePushSubscription(false, 'old') }
  window.addEventListener('online', online)
  try {
    expect(await ensurePushSubscription(false, 'old')).toBe(true)
    const logout = forgetPushRegistration(3000)
    emit({ value: 'during-logout' })
    await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce())
    window.dispatchEvent(new Event('online'))
    finishDelete(new Response())
    await logout
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(plugin.register).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledTimes(1)
    setPushSession('new')
    expect(await native.register('old')).toBe(false)
    expect(await native.register('new')).toBe(true)
    expect(readReadinessStore().nativeUserId).toBe('new')
  } finally { window.removeEventListener('online', online); remove.mockRestore(); vi.unstubAllGlobals() }
})

it('logout reaches its server deadline while Firebase deletion is stalled', async () => {
  const native = await import('./push')
  localStorage.setItem('kp.native.push.token', 'original')
  deleteToken.mockReturnValueOnce(new Promise<void>(() => {}))
  const remove = vi.spyOn(globalThis, 'fetch').mockImplementationOnce((_url, init) =>
    new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('timeout')))))
  try {
    await native.unregister(20, 'logout')
    expect(remove.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(deleteToken).toHaveBeenCalledOnce()
  } finally { remove.mockRestore() }
}, 1000)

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
