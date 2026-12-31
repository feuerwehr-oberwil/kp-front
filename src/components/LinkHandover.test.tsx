// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import { alarmSample, ensureNotifyPermission } from '../lib/alarm'
import { useSafetyPickAnswer } from '../lib/safetyPick'
import { confirmHandover, readHandover } from '../lib/viewLink'
import type { Trupp } from '../types'
import { LinkHandover } from './LinkHandover'
import { Meldeleiste } from './Meldeleiste'
import { SafetyMissingMeldung } from './SafetyMissingMeldung'

vi.mock('../lib/alarm', async (load) => ({ ...await load<typeof import('../lib/alarm')>(), ensureNotifyPermission: vi.fn(async () => true), alarmSample: vi.fn(async () => {}) }))
vi.mock('../lib/viewLink', () => ({ readHandover: vi.fn(), confirmHandover: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers() })

const az = appConfig.copy.atemschutz
const stamp = { confirmed_at: new Date(2026, 11, 21, 14, 36).toISOString() }
const at = '2026-11-17T02:00:00Z'
const rules = { intervalMin: 5, graceSec: 60, doctrine: {} }
const start = { place: 'Brand · Hauptstrasse 12', trupps: [] as Trupp[], rules }
const tap = () => screen.findByRole('button', { name: az.handoverConfirm })

it('opens on the start page, and its button leads to the board whatever the server says', async () => {
  vi.mocked(readHandover).mockResolvedValue({ confirmed_at: null })
  vi.mocked(confirmHandover).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(stamp)
  render(<><LinkHandover incidentId="incident" {...start} /><Meldeleiste /></>)
  const page = await screen.findByRole('dialog', { name: az.guide.startTitle })
  expect(page.textContent).toContain(start.place)
  fireEvent.keyDown(page, { key: 'Escape' })
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.click(await tap())
  expect(ensureNotifyPermission).toHaveBeenCalledOnce()
  expect(alarmSample).toHaveBeenCalledOnce()
  // failed: the question stands in the strip, never queued, until an explicit retry
  expect(await screen.findByText(az.handoverFailed)).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(confirmHandover).toHaveBeenCalledTimes(1)
  fireEvent.click(await tap())
  await waitFor(() => expect(screen.queryByText(az.handoverFailed)).toBeNull())
  expect(alarmSample).toHaveBeenCalledOnce()
})

it('never covers a board somebody already works on: the answer comes late, the question goes to the strip', async () => {
  let answer: (r: { confirmed_at: null }) => void = () => {}
  vi.mocked(readHandover).mockReturnValue(new Promise((done) => { answer = done }))
  render(<><LinkHandover incidentId="incident" {...start} /><Meldeleiste /></>)
  fireEvent.pointerDown(document.body)
  await act(async () => answer({ confirmed_at: null }))
  expect(await screen.findByText(az.handoverAsk)).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps quiet during a Notfall, and does not come back over the board that was worked on', async () => {
  vi.mocked(readHandover).mockResolvedValue({ confirmed_at: null })
  const view = (quiet: boolean) => <><LinkHandover incidentId="incident" {...start} quiet={quiet} /><Meldeleiste /></>
  const { rerender } = render(view(false))
  await screen.findByRole('dialog')
  rerender(view(true))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.pointerDown(document.body)
  expect(screen.queryByText(az.handoverAsk)).toBeNull()
  rerender(view(false))
  expect(await screen.findByText(az.handoverAsk)).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('says on the start page what the covered head warns of', async () => {
  vi.mocked(readHandover).mockResolvedValue({ confirmed_at: null })
  render(<LinkHandover incidentId="incident" {...start} warning="Nicht synchronisiert" />)
  expect((await screen.findByRole('dialog')).textContent).toContain('Nicht synchronisiert')
})

it('says on the start page who is next, and who is overdue', async () => {
  vi.mocked(readHandover).mockResolvedValue({ confirmed_at: null })
  const crew = (id: string, name: string, agoSec: number): Trupp => {
    const t = new Date(Date.now() - agoSec * 1000).toISOString()
    return { id, no: 1, name, status: 'aktiv', entryPressureBar: 300, entryTime: t, lastContactTime: t, auftrag: 'loeschen', funkkanal: 11 }
  }
  const view = (trupps: Trupp[]) => <LinkHandover incidentId="incident" {...start} trupps={trupps} />
  const { rerender } = render(view([crew('a', 'Weber', 60), crew('b', 'Schmid', 180)]))
  const page = await screen.findByRole('dialog')
  expect(page.textContent).toContain('2 Trupps drin')
  expect(page.textContent).toContain('Als Nächstes: Schmid')
  expect(page.textContent).toContain('Kanal 11')
  rerender(view([crew('a', 'Weber', 60), crew('b', 'Schmid', 400)]))
  expect(page.textContent).toContain('Schmid ist überfällig')
})

it('never asks a phone that took over before, also when the first read fails, and keeps the note about its screen', async () => {
  vi.useFakeTimers()
  vi.mocked(readHandover).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(stamp)
  render(<><LinkHandover incidentId="incident" screenMaySleep {...start} /><Meldeleiste /></>)
  for (const ms of [0, 5_000, 10_000]) {
    await act(() => vi.advanceTimersByTimeAsync(ms))
    expect(screen.queryByText(az.handoverAsk)).toBeNull()
    expect(screen.getByRole('note')).toBeTruthy()
  }
  // asked again once, then never more
  expect(readHandover).toHaveBeenCalledTimes(2)
})

it('warns a standing link about the screen without offering a QR handover', () => {
  render(<><LinkHandover screenMaySleep {...start} /><Meldeleiste /></>)
  expect(screen.getByRole('note').textContent).toBe(az.screenMaySleep)
  expect(screen.queryByRole('button')).toBeNull()
  expect(readHandover).not.toHaveBeenCalled()
})

it('keeps the missing Sicherungstrupp as one line that opens its choice, and as its full row after the answer', async () => {
  vi.mocked(readHandover).mockResolvedValue({ confirmed_at: null })
  vi.mocked(confirmHandover).mockResolvedValue(stamp)
  const board = vi.fn()
  renderHook(() => useSafetyPickAnswer(board))
  const inside: Trupp = { id: 'a', no: 1, name: 'Weber Nina', status: 'aktiv', entryPressureBar: 300, entryTime: at, lastContactTime: at, auftrag: 'loeschen' }
  render(<><LinkHandover incidentId="incident" screenMaySleep {...start} /><SafetyMissingMeldung trupps={[inside]} canPick /><Meldeleiste /></>)
  fireEvent.pointerDown(document.body)
  // past the start page before the answer: the question is in the strip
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
