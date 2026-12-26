// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { appConfig } from '../../config/appConfig'
import { patchReadinessStore } from '../../lib/alarmReadiness'

// Sweep 09.11.2026, UX.8: «Mitteilungen ausschalten» sits beside «Später» on the Karte
// home's card, and a slip turned alarm push off without a word. It answers with the house undo
// toast now, and «Rückgängig» switches push on again.

const { disablePush, enablePush, push, register, testPush } = vi.hoisted(() => ({
  push: {
    available: true as boolean | null, user: { id: 'u1' } as { id: string; link_scoped?: boolean } | null,
    /** the browser's own subscription, and how this page's registration went */
    held: true as boolean | null, registration: 'ok' as import('../../lib/push').Registration | null, changed: new Set<() => void>(),
  },
  testPush: { running: false, changed: () => {}, send: vi.fn<typeof import('../../lib/push').sendTestPush>() },
  // never answers, as in a browser with no service worker (navigator.serviceWorker.ready)
  disablePush: vi.fn(() => new Promise<void>(() => {})), enablePush: vi.fn(() => Promise.resolve(true)), register: vi.fn(),
}))
vi.mock('../../lib/push', () => ({
  disablePush, enablePush,
  pushAvailable: () => Promise.resolve(push.available),
  ensurePushSubscription: register, renewPushSubscription: vi.fn(), sendTestPush: testPush.send,
  testPushRunning: () => testPush.running,
  pushSubscribed: () => Promise.resolve(push.held), pushRegistration: () => push.registration,
  onPushRegistration: (l: () => void) => { push.changed.add(l); return () => { push.changed.delete(l) } },
  subscribeTestPush: (l: () => void) => { testPush.changed = l; return () => { testPush.changed = () => {} } },
}))
vi.mock('../../lib/native/push', () => ({ alarmPermission: async () => 'granted' }))
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: push.user }) }))
vi.mock('../../lib/installPrompt', () => ({
  isStandalone: vi.fn(() => true), getInstallPlatform: () => 'ios', onInstallStateChange: () => () => {},
}))
vi.mock('../InstallGuide', () => ({ InstallGuide: () => null }))

const { AlarmNudgeCard } = await import('./AlarmReadiness')
const { Overlays } = await import('../../lib/ui')
const A = appConfig.copy.karte.device.alarm

beforeEach(() => { localStorage.clear(); disablePush.mockClear(); enablePush.mockClear(); register.mockClear() })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('registers exactly once when «Erlauben» grants permission on the device', async () => {
  vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(async () => 'granted') })
  render(<AlarmNudgeCard inIncident={false} phone />)
  fireEvent.click(await screen.findByRole('button', { name: A.allow }))
  await act(async () => { await vi.dynamicImportSettled() })
  expect(register).toHaveBeenCalledOnce()
})

// owner, 24.12.2026: his phone was on silent, and the app said nothing about it
it('the Testalarm asks for a locked phone, takes no second tap meanwhile, and then names the silent switch', async () => {
  vi.stubGlobal('Notification', { permission: 'granted' })
  patchReadinessStore({ subscribedAt: Date.now() })
  let done = (_: 'sent') => {}
  const running = (on: boolean) => { testPush.running = on; testPush.changed() }
  testPush.send.mockImplementation((onScheduled) => {
    running(true)
    onScheduled?.(10)
    return new Promise((r) => { done = (how) => { running(false); r(how) } })
  })
  const button = () => screen.findByRole('button', { name: A.test })
  const card = render(<AlarmNudgeCard inIncident={false} phone />)
  render(<Overlays />)
  fireEvent.click(await button())
  expect(await screen.findByText(A.testLock.replace('{n}', '10'))).toBeTruthy()
  expect(await button()).toHaveProperty('disabled', true)

  // «Einstellungen» closed and opened again: the same test is still on its way
  card.unmount()
  render(<AlarmNudgeCard inIncident={false} phone />)
  expect(await button()).toHaveProperty('disabled', true)
  await act(async () => done('sent'))
  expect(await screen.findByText(A.testSentPhone)).toBeTruthy()
  expect(await button()).toHaveProperty('disabled', false)
})

describe('«Mitteilungen ausschalten» on the readiness card', () => {
  it('says what it did and takes it back on «Rückgängig»', async () => {
    render(<><AlarmNudgeCard inIncident={false} phone /><Overlays /></>)
    fireEvent.click(await screen.findByRole('button', { name: A.optOut }))

    expect(await screen.findByText(A.optOutDone)).toBeTruthy()
    expect(disablePush).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.undo }))
    await vi.waitFor(() => expect(enablePush).toHaveBeenCalledOnce())
  })
})

// owner pick UX journeys B3·6 (25.11.2026): the Karte head reports the open app's last poll
describe('«Alarmabruf aktiv» in the Karte head', () => {
  it('shows nothing before a poll answered, green after a good one, red after a failed one', async () => {
    const { AlarmReadyPill } = await import('./AlarmReadiness')
    const { markAlarmPoll } = await import('../../lib/alarmPollHealth')
    const { container } = render(<AlarmReadyPill phone={false} />)
    expect(container.textContent).toBe('')
    act(() => markAlarmPoll(true))
    expect(screen.getByRole('button', { name: A.pillReady })).toBeTruthy()
    act(() => markAlarmPoll(false))
    expect(screen.getByRole('button', { name: A.pillDown })).toBeTruthy()
  })
})

// the sign of a browser that hears an alarm only while the app is open
describe('«Mitteilungen fehlen» in the Karte head', () => {
  const show = async (phone = false) => {
    const { AlarmReadyPill } = await import('./AlarmReadiness')
    const { markAlarmPoll } = await import('../../lib/alarmPollHealth')
    act(() => markAlarmPoll(true))
    render(<AlarmReadyPill phone={phone} />)
    await settle()
    return { markAlarmPoll, sign: () => screen.getByRole('button').getAttribute('data-alarm-ready') }
  }
  const settle = () => act(async () => { await Promise.resolve() })
  const registration = async (how: typeof push.registration) => { push.registration = how; push.changed.forEach((l) => l()); await settle() }
  const reset = () => Object.assign(push, { available: true, user: { id: 'u1' }, held: true, registration: 'ok' })
  beforeEach(reset)
  afterEach(reset)

  it.each(['denied', 'default'])('is amber at once while the permission is «%s», and red without a connection', async (permission) => {
    vi.stubGlobal('Notification', { permission })
    const { markAlarmPoll, sign } = await show()
    expect(sign()).toBe('warn')
    expect(screen.getByRole('button', { name: A.notReady }).textContent).toBe(A.notReady)
    act(() => markAlarmPoll(false))
    expect(sign()).toBe('down')
    expect(screen.getByRole('button', { name: A.pillDown })).toBeTruthy()
  })

  it('is an amber dot on a phone', async () => {
    vi.stubGlobal('Notification', { permission: 'denied' })
    const { sign } = await show(true)
    expect(sign()).toBe('warn')
    expect(screen.getByRole('button', { name: A.notReady }).textContent).toBe('')
  })

  it('is amber when the browser lost its subscription, however recent the registration', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' })
    patchReadinessStore({ subscribedAt: Date.now() })
    const { sign } = await show()
    expect(sign()).toBe('ready')
    push.held = false
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await settle()
    expect(sign()).toBe('warn')
  })

  it('opens on the same answer: the lost subscription is a red row with «Erneuern», green again once it is through', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' })
    patchReadinessStore({ subscribedAt: Date.now() })
    push.held = false
    await show()
    fireEvent.click(screen.getByRole('button', { name: A.notReady }))
    const row = () => document.querySelector('[data-alarm-row="subscription"]')
    await vi.waitFor(() => expect(row()?.getAttribute('data-state')).toBe('red'))
    expect(document.querySelector('[data-alarm-summary]')!.getAttribute('data-alarm-summary')).toBe('red')
    expect(row()!.textContent).toContain(A.subscriptionSub.none)
    fireEvent.click(screen.getByRole('button', { name: A.renew }))
    expect(register).toHaveBeenCalledExactlyOnceWith(true)
    push.held = true
    await registration('pending')
    await registration('ok')
    expect(row()).toBeNull()
    expect(document.querySelector('[data-alarm-summary]')!.getAttribute('data-alarm-summary')).not.toBe('red')
  })

  it('open details turn red with the sign when the subscription goes', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' })
    patchReadinessStore({ subscribedAt: Date.now() })
    push.held = true
    const { markAlarmPoll } = await show()
    await registration('ok')
    fireEvent.click(screen.getByRole('button', { name: A.pillReady }))
    await settle()
    const summary = () => document.querySelector('[data-alarm-summary]')!.getAttribute('data-alarm-summary')
    expect(summary()).not.toBe('red')
    push.held = false
    const at = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at + 61_000)
    act(() => markAlarmPoll(true))
    await vi.waitFor(() => expect(document.querySelector('[data-alarm-ready]')!.getAttribute('data-alarm-ready')).toBe('warn'))
    expect(summary()).toBe('red')
    clock.mockRestore()
  })

  it('waits for a registration under way, however long, and says what came of it', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('Notification', { permission: 'granted' })
      Object.assign(push, { held: false, registration: 'pending' })
      const { markAlarmPoll, sign } = await show()
      await act(async () => { await vi.advanceTimersByTimeAsync(50_000) })
      act(() => markAlarmPoll(true))
      expect(sign()).toBe('ready')
      await registration('failed')
      expect(sign()).toBe('warn')
      push.held = true
      patchReadinessStore({ subscribedAt: Date.now() })
      await registration('ok')
      expect(sign()).toBe('ready')
    } finally { vi.useRealTimers() }
  })

  it.each([
    ['push was switched off on purpose', () => { patchReadinessStore({ optedOut: true }) }],
    ['the station has not answered yet', () => { push.available = null }],
    ['the station sends no push, which nobody can change here', () => { push.available = false }],
    ['a link session has no push', () => { push.user = { id: 'u1', link_scoped: true } }],
    ['nobody is signed in', () => { push.user = null }],
  ])('stays green when %s', async (_, given) => {
    vi.stubGlobal('Notification', { permission: 'denied' })
    given()
    expect((await show()).sign()).toBe('ready')
  })
})

it('omits browser installation instructions in native readiness', async () => {
  const { isStandalone } = await import('../../lib/installPrompt')
  const { useAlarmReadiness } = await import('./useAlarmReadiness')
  const actual = await vi.importActual<typeof import('../../lib/installPrompt')>('../../lib/installPrompt')
  vi.mocked(isStandalone).mockImplementation(actual.isStandalone)
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  try {
    const { result } = renderHook(useAlarmReadiness)
    await vi.waitFor(() => expect(result.current.available).toBe(true))
    expect(result.current.rows.some(row => row.key === 'installed')).toBe(false)
  } finally {
    vi.unstubAllGlobals()
    vi.mocked(isStandalone).mockReturnValue(true)
  }
})

it('keeps the alarm indicator usable when the first native plan chunk is unavailable', async () => {
  const attempted = vi.fn()
  vi.doMock('./NativePlanPill', () => { attempted(); throw new TypeError('offline') })
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  try {
    const { AlarmReadyPill } = await import('./AlarmReadiness')
    const { markAlarmPoll } = await import('../../lib/alarmPollHealth')
    act(() => markAlarmPoll(false))
    render(<AlarmReadyPill phone />)
    await vi.waitFor(() => expect(attempted).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: A.pillDown })).toBeTruthy()
  } finally {
    vi.doUnmock('./NativePlanPill')
    vi.unstubAllGlobals()
  }
})
