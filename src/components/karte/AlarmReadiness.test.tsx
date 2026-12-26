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

const page = appConfig.copy.karte.devicePage
const sign = () => document.querySelector('[data-device-sign]')

describe('the sign in the Karte head', () => {
  it('shows nothing before a poll answered and after a good one, red after a failed one, and a tap opens the page', async () => {
    const { AlarmReadyPill } = await import('./AlarmReadiness')
    const { markAlarmPoll } = await import('../../lib/alarmPollHealth')
    const onOpen = vi.fn()
    render(<AlarmReadyPill onOpen={onOpen} />)
    expect(sign()).toBeNull()
    act(() => markAlarmPoll(true))
    expect(sign()).toBeNull()
    act(() => markAlarmPoll(false))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${page.down}`) }))
    expect(onOpen).toHaveBeenCalledOnce()
  })
})

// a browser that hears an alarm only while the app is open
describe('«Alarm fehlt» in the Karte head', () => {
  const show = async (more?: React.ReactNode) => {
    const { AlarmReadyPill } = await import('./AlarmReadiness')
    const { markAlarmPoll } = await import('../../lib/alarmPollHealth')
    act(() => markAlarmPoll(true))
    render(<><AlarmReadyPill onOpen={() => {}} />{more}</>)
    await settle()
    return { markAlarmPoll, kind: () => sign()?.getAttribute('data-device-sign') ?? null }
  }
  const settle = () => act(async () => { await Promise.resolve() })
  const registration = async (how: typeof push.registration) => { push.registration = how; push.changed.forEach((l) => l()); await settle() }
  const reset = () => Object.assign(push, { available: true, user: { id: 'u1' }, held: true, registration: 'ok' })
  beforeEach(reset)
  afterEach(reset)

  it.each(['denied', 'default'])('is amber at once while the permission is «%s», and red without a connection', async (permission) => {
    vi.stubGlobal('Notification', { permission })
    const { markAlarmPoll, kind } = await show()
    expect(kind()).toBe('warn')
    expect(sign()?.textContent).toBe(page.signAlarm)
    act(() => markAlarmPoll(false))
    expect(kind()).toBe('down')
    expect(sign()?.textContent).toBe(page.down)
  })

  it('is amber when the browser lost its subscription, however recent the registration', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' })
    patchReadinessStore({ subscribedAt: Date.now() })
    const { kind } = await show()
    expect(kind()).toBeNull()
    push.held = false
    // a return within the same millisecond is no new look, so it is repeated until one is
    await vi.waitFor(() => {
      act(() => { document.dispatchEvent(new Event('visibilitychange')) })
      expect(kind()).toBe('warn')
    })
  })

  it('says the same as the rows of the page: the lost subscription is red with «Erneuern», gone once it is through', async () => {
    const { AlarmReadinessRows } = await import('./AlarmReadiness')
    vi.stubGlobal('Notification', { permission: 'granted' })
    patchReadinessStore({ subscribedAt: Date.now() })
    push.held = false
    const { kind } = await show(<AlarmReadinessRows />)
    const row = () => document.querySelector('[data-alarm-row="subscription"]')
    await vi.waitFor(() => expect(row()?.getAttribute('data-state')).toBe('red'))
    expect(kind()).toBe('warn')
    expect(document.querySelector('[data-alarm-summary]')!.getAttribute('data-alarm-summary')).toBe('red')
    expect(row()!.textContent).toContain(A.subscriptionSub.none)
    fireEvent.click(screen.getByRole('button', { name: A.renew }))
    expect(register).toHaveBeenCalledExactlyOnceWith(true)
    push.held = true
    await registration('pending')
    await registration('ok')
    expect(row()).toBeNull()
    expect(kind()).toBeNull()
  })

  it('waits for a registration under way, however long, and says what came of it', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('Notification', { permission: 'granted' })
      Object.assign(push, { held: false, registration: 'pending' })
      const { markAlarmPoll, kind } = await show()
      await act(async () => { await vi.advanceTimersByTimeAsync(50_000) })
      act(() => markAlarmPoll(true))
      expect(kind()).toBeNull()
      await registration('failed')
      expect(kind()).toBe('warn')
      push.held = true
      patchReadinessStore({ subscribedAt: Date.now() })
      await registration('ok')
      expect(kind()).toBeNull()
    } finally { vi.useRealTimers() }
  })

  it.each([
    ['push was switched off on purpose', () => { patchReadinessStore({ optedOut: true }) }],
    ['the station has not answered yet', () => { push.available = null }],
    ['the station sends no push, which nobody can change here', () => { push.available = false }],
    ['a link session has no push', () => { push.user = { id: 'u1', link_scoped: true } }],
    ['nobody is signed in', () => { push.user = null }],
  ])('stays away when %s', async (_, given) => {
    vi.stubGlobal('Notification', { permission: 'denied' })
    given()
    expect((await show()).kind()).toBeNull()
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
    render(<AlarmReadyPill onOpen={() => {}} />)
    await vi.waitFor(() => expect(attempted).toHaveBeenCalled())
    expect(sign()?.getAttribute('data-device-sign')).toBe('down')
  } finally {
    vi.doUnmock('./NativePlanPill')
    vi.unstubAllGlobals()
  }
})
