// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { iosLabCopy as c } from '../../config/copy/de/iosLab'
import type { AlarmNote } from '../../lib/native/iosLab'
import { setupShownKey } from '../../lib/openOfflineScreen'
import IosLabScreen from './IosLabScreen'
import { OfflineHost } from './OfflineHost'

const native = vi.hoisted(() => ({
  opened: undefined as ((note: AlarmNote) => void) | undefined,
  entries: [] as AlarmNote[],
  alarm: vi.fn(),
}))
vi.mock('@capacitor/core', async original => ({
  ...await original<typeof import('@capacitor/core')>(),
  registerPlugin: () => ({
    alarm: native.alarm,
    alarmLog: async () => ({ entries: native.entries }),
    addListener: async (_: string, listener: (note: AlarmNote) => void) => { native.opened = listener; return { remove: async () => {} } },
  }),
}))

const row = (action: string) => screen.getByRole('button', { name: `${c.tests.alarm.title}: ${action}` })
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); native.entries = []; native.alarm.mockReset() })

it('keeps the verdict and the measured delay on the row', async () => {
  native.entries = [{ kind: 'stop', due: 1_000_000, at: 1_004_000, trupp: 'Keller' }]
  const first = render(<IosLabScreen onClose={vi.fn()} />)
  fireEvent.click(row(c.start))
  await screen.findByText(/Gestoppt 4 s nach Fälligkeit/)
  fireEvent.click(screen.getByRole('button', { name: c.ok }))
  first.unmount()
  render(<IosLabScreen onClose={vi.fn()} />)
  expect(screen.getByText('Geht · Gestoppt 4 s nach Fälligkeit')).toBeTruthy()
})

it('says why an alarm was refused', async () => {
  native.alarm.mockRejectedValue(Object.assign(new Error('Alarms are not allowed'), { code: 'denied' }))
  render(<IosLabScreen start="alarm" onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: c.alarm.soon }))
  expect((await screen.findByRole('alert')).textContent).toBe(c.problem.denied)
})

it('opens on the alarm test when «Öffnen» brought the app to the front', async () => {
  localStorage.setItem(setupShownKey, '1')
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true, isPluginAvailable: (name: string) => name === 'IosLab' })
  render(<OfflineHost />)
  await waitFor(() => expect(native.opened).toBeDefined())
  expect(screen.queryByRole('main')).toBeNull()
  act(() => native.opened?.({ kind: 'open', due: 0, at: 0, trupp: 'Keller' }))
  expect(await screen.findByRole('main', { name: c.title })).toBeTruthy()
  expect(row(c.close).getAttribute('aria-expanded')).toBe('true')
})
