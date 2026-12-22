// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { iosLabCopy as c } from '../../config/copy/de/iosLab'
import type { AlarmNote, LabEntry } from '../../lib/native/iosLab'
import { setupShownKey } from '../../lib/openOfflineScreen'
import IosLabScreen from './IosLabScreen'
import { OfflineHost } from './OfflineHost'

const native = vi.hoisted(() => ({
  opened: undefined as ((entry: LabEntry) => void) | undefined,
  entries: [] as AlarmNote[],
  alarm: vi.fn(),
}))
vi.mock('@capacitor/core', async original => ({
  ...await original<typeof import('@capacitor/core')>(),
  registerPlugin: () => ({
    alarm: native.alarm,
    alarmLog: async () => ({ entries: native.entries }),
    addListener: async (_: string, listener: (entry: LabEntry) => void) => { native.opened = listener; return { remove: async () => {} } },
  }),
}))

const row = (action: string, test: 'alarm' | 'widget' = 'alarm') => screen.getByRole('button', { name: `${c.tests[test].title}: ${action}` })
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); native.entries = []; native.opened = undefined; native.alarm.mockReset() })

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
  render(<IosLabScreen entry={{ kind: 'open', at: 0 }} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: c.alarm.soon }))
  expect((await screen.findByRole('alert')).textContent).toBe(c.problem.denied)
})

it.each([['open', 'alarm'], ['widget', 'widget'], ['control', 'widget']] as const)('opens the matching test when «%s» brought the app to the front', async (kind, test) => {
  localStorage.setItem(setupShownKey, '1')
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true, isPluginAvailable: (name: string) => name === 'IosLab' })
  render(<OfflineHost />)
  await waitFor(() => expect(native.opened).toBeDefined())
  expect(screen.queryByRole('main')).toBeNull()
  act(() => native.opened?.({ kind, at: 1 }))
  expect(await screen.findByRole('main', { name: c.title })).toBeTruthy()
  expect(row(c.close, test).getAttribute('aria-expanded')).toBe('true')
})
