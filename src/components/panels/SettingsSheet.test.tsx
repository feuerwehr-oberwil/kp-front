// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'
import { useReportOfflineState, type OfflineState } from './deviceState'
import { appConfig } from '../../config/appConfig'

// «Einstellungen»: one scroll – «Bedienung» first, the reset after the prefs it resets, then the row that
// says how this device is and opens the page «Dieses Gerät».

vi.mock('../../lib/auth', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../lib/auth')>()
  const value = { user: null, loading: false, probeUnreachable: false, sessionExpired: false, login: () => Promise.resolve(), logout: () => Promise.resolve() }
  return { ...mod, useAuth: () => value }
})

// the Alarm part's facts: green, or (per test) red – the device's real ones are jsdom's
const alarm = { state: 'ok' as 'ok' | 'red', role: 'editor' }
vi.mock('../karte/AlarmReadiness', async (importOriginal) => ({
  ...await importOriginal<typeof import('../karte/AlarmReadiness')>(), AlarmReadinessRows: () => null,
}))
vi.mock('../karte/useAlarmReadiness', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../karte/useAlarmReadiness')>()
  return {
    ...mod,
    useAlarmReadiness: () => ({
      rows: [{ key: 'installed', state: 'ok' }, { key: 'permission', state: alarm.state, fix: 'allow', sub: 'ask', at: null },
        ...(alarm.role === 'el' ? [{ key: 'role', state: 'warn', fix: null, sub: 'alarmOnly', at: null }] : [])],
      available: true, deviceReady: alarm.state === 'ok', store: { optedOut: false }, linkSession: false, role: alarm.role, refresh: () => {},
    }),
  }
})

const install = vi.hoisted(() => ({ standalone: true }))
vi.mock('../../lib/installPrompt', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/installPrompt')>(), isStandalone: () => install.standalone }))

const { HomeDeviceSheet } = await import('./SettingsSheet')
const cp = appConfig.copy.settings
const d = appConfig.copy.karte.devicePage

afterEach(() => { cleanup(); document.cookie = 'kp-front-prefs=; max-age=0; path=/'; vi.restoreAllMocks() })

const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

/** a stand-in for the Offline block: it reports its state as the real ones do */
function Block({ state }: { state: OfflineState }) {
  useReportOfflineState(state)
  return <p>OFFLINE-BLOCK</p>
}
const row = () => document.querySelector('[data-device-row]')!
const page = () => screen.queryByRole('dialog', { name: cp.deviceGroup })

describe('Einstellungen', () => {
  it('reads Bedienung → reset → Dieses Gerät, and offers no download', () => {
    render(<HomeDeviceSheet onClose={() => {}} readiness={<Block state="ok" />} />)
    const order = [screen.getByRole('heading', { name: cp.handGroup }), screen.getByText(cp.colorScheme), screen.getByText(cp.resetDevice), screen.getByText(cp.deviceGroup)]
    order.slice(1).forEach((el, i) => expect(follows(order[i], el)).toBe(true))
    expect(screen.queryByText(cp.blankSheet)).toBeNull()
  })

  it('says on the row how the device is while the page is shut, and opens the page over the sheet', () => {
    render(<HomeDeviceSheet onClose={() => {}} readiness={<Block state="ok" />} />)
    expect(row().getAttribute('data-device-row')).toBe('ready')
    expect(screen.getByText('OFFLINE-BLOCK').closest('[hidden]')).not.toBeNull()
    fireEvent.click(row())
    expect(within(screen.getByRole('dialog', { name: cp.deviceGroup })).getByRole('heading', { name: d.ready })).toBeTruthy()
    expect(within(screen.getByRole('dialog', { name: cp.deviceGroup })).getByText('OFFLINE-BLOCK')).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog', { name: cp.deviceGroup })).getByRole('button', { name: appConfig.copy.karte.offlineScreen.back }))
    expect(page()).toBeNull()
    expect(screen.getByRole('dialog', { name: cp.sheetTitle })).toBeTruthy()
  })

  it('names what is wrong, the alarm before the stored data', () => {
    render(<HomeDeviceSheet onClose={() => {}} readiness={<Block state="red" />} />)
    expect(row().textContent).toContain(appConfig.copy.karte.device.alarm.offlineMissing)
    cleanup()
    alarm.state = 'red'
    try {
      render(<HomeDeviceSheet onClose={() => {}} readiness={<Block state="red" />} />)
      expect(row().textContent).toContain(appConfig.copy.karte.device.alarm.alarmMissing)
      fireEvent.click(row())
      expect(within(screen.getByRole('dialog', { name: cp.deviceGroup })).getByRole('button', { name: d.fixAllow })).toBeTruthy()
    } finally { alarm.state = 'ok' }
  })

  it('does not say «für Alarme» for an account a new Einsatz does not wake', () => {
    alarm.role = 'el'
    try {
      render(<HomeDeviceSheet onClose={() => {}} readiness={<Block state="ok" />} />)
      expect(row().getAttribute('data-device-row')).toBe('ready')
      expect(row().textContent).not.toContain(d.readyBoth)
      expect(row().textContent).toContain('Neuer Einsatz')
    } finally { alarm.role = 'editor' }
  })

  it('never calls a browser tab ready: it can lose what it stored', () => {
    install.standalone = false
    try {
      render(<HomeDeviceSheet onClose={() => {}} readiness={<Block state="ok" />} />)
      expect(row().textContent).toContain(d.browser)
    } finally { install.standalone = true }
  })
})
