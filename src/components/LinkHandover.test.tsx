// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import { ensureNotifyPermission } from '../lib/alarm'
import { useSafetyPickAnswer } from '../lib/safetyPick'
import { confirmHandover, readHandover } from '../lib/viewLink'
import type { Trupp } from '../types'
import { LinkHandover } from './LinkHandover'
import { Meldeleiste } from './Meldeleiste'
import { SafetyMissingMeldung } from './SafetyMissingMeldung'

vi.mock('../lib/alarm', async (load) => ({ ...await load<typeof import('../lib/alarm')>(), ensureNotifyPermission: vi.fn(async () => true) }))
vi.mock('../lib/viewLink', () => ({ readHandover: vi.fn(), confirmHandover: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers() })

const az = appConfig.copy.atemschutz
const stamp = { confirmed_at: new Date(2026, 11, 21, 14, 36).toISOString() }
const tap = () => screen.findByRole('button', { name: az.handoverConfirm })

it('does not queue a failed confirmation or take the question away before an explicit retry', async () => {
  vi.mocked(readHandover).mockResolvedValue({ confirmed_at: null })
  vi.mocked(confirmHandover).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(stamp)
  render(<><LinkHandover incidentId="incident" /><Meldeleiste /></>)
  fireEvent.click(await tap())
  // the first tap on a handed-over phone: the board's own ask never sees it
  expect(ensureNotifyPermission).toHaveBeenCalledOnce()
  expect(await screen.findByText(az.handoverFailed)).toBeTruthy()
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(confirmHandover).toHaveBeenCalledTimes(1)
  expect(screen.getByText(az.handoverAsk)).toBeTruthy()
  fireEvent.click(await tap())
  await waitFor(() => expect(screen.queryByText(az.handoverAsk)).toBeNull())
})

it('never asks a phone that took over before, also when the first read fails, and keeps the note about its screen', async () => {
  vi.useFakeTimers()
  vi.mocked(readHandover).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(stamp)
  render(<><LinkHandover incidentId="incident" screenMaySleep /><Meldeleiste /></>)
  for (const ms of [0, 5_000, 10_000]) {
    await act(() => vi.advanceTimersByTimeAsync(ms))
    expect(screen.queryByText(az.handoverAsk)).toBeNull()
    expect(screen.getByRole('note')).toBeTruthy()
  }
  // asked again once, then never more
  expect(readHandover).toHaveBeenCalledTimes(2)
})

it('warns a standing link about the screen without offering a QR handover', () => {
  render(<><LinkHandover screenMaySleep /><Meldeleiste /></>)
  expect(screen.getByRole('note').textContent).toBe(az.screenMaySleep)
  expect(screen.queryByRole('button')).toBeNull()
  expect(readHandover).not.toHaveBeenCalled()
})

it('keeps the missing Sicherungstrupp as one line that opens its choice, and as its full row after the answer', async () => {
  vi.mocked(readHandover).mockResolvedValue({ confirmed_at: null })
  vi.mocked(confirmHandover).mockResolvedValue(stamp)
  const board = vi.fn()
  renderHook(() => useSafetyPickAnswer(board))
  const at = '2026-11-17T02:00:00Z'
  const inside: Trupp = { id: 'a', no: 1, name: 'Weber Nina', status: 'aktiv', entryPressureBar: 300, entryTime: at, lastContactTime: at, auftrag: 'loeschen' }
  render(<><LinkHandover incidentId="incident" screenMaySleep /><SafetyMissingMeldung trupps={[inside]} canPick /><Meldeleiste /></>)
  await tap()
  const line = screen.getByRole('button', { name: `${az.notfall.noSafetyHint} · 1 drin · ${az.safetyPick}` })
  // the sentence about the screen stands in the question, not a second time on the board
  expect(screen.getAllByText(az.screenMaySleep)).toHaveLength(1)
  expect(screen.queryByRole('button', { name: /weitere Meldung/ })).toBeNull()
  fireEvent.click(line)
  fireEvent.click(await screen.findByRole('menuitem', { name: az.safetyPickNew }))
  expect(board).toHaveBeenCalledOnce()
  fireEvent.click(await tap())
  expect(await screen.findByRole('button', { name: az.safetyPick })).toBeTruthy()
})
