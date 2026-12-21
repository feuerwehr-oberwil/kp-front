// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import { confirmHandover, readHandover } from '../lib/viewLink'
import { LinkHandover } from './LinkHandover'

vi.mock('../lib/viewLink', () => ({ readHandover: vi.fn(), confirmHandover: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('does not queue a failed confirmation or show success before an explicit retry', async () => {
  const az = appConfig.copy.atemschutz
  vi.mocked(readHandover).mockResolvedValue({ confirmed_at: null })
  vi.mocked(confirmHandover).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ confirmed_at: new Date(2026, 11, 21, 14, 36).toISOString() })
  render(<LinkHandover incidentId="incident" />)
  const tap = screen.getByRole('button', { name: az.handoverConfirm })
  expect(confirmHandover).not.toHaveBeenCalled()
  fireEvent.click(tap)
  expect((await screen.findByRole('alert')).textContent).toBe(az.handoverFailed)
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(confirmHandover).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.click(tap)
  expect(await screen.findByText(/14:36 Uhr/)).toBeTruthy()
})

it('warns a standing link about the screen without offering a QR handover', () => {
  render(<LinkHandover screenMaySleep />)
  expect(screen.getByText(appConfig.copy.atemschutz.screenMaySleep)).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  expect(readHandover).not.toHaveBeenCalled()
})
