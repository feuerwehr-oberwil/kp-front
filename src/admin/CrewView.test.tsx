// @vitest-environment jsdom
import { act as run, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, apiDelete, apiGet, apiPost } from '../lib/api'
import { CrewView } from './CrewView'

vi.mock('../lib/api', async (original) => ({ ...await original<typeof import('../lib/api')>(), apiGet: vi.fn(), apiPost: vi.fn(), apiDelete: vi.fn() }))

const phone = (id: string) => ({ id, platform: 'android', app_version: '1', checks: {}, rings: true, last_seen_at: '2030-01-01T00:00:00Z' })
const member = (id: string, name: string, devices: unknown[]) => ({ person_id: id, name, groups: [], rings: true, phone_ready: devices.length > 0, invite_open_until: null, last_contact_at: null, devices })
const answers: Record<string, unknown> = {
  '/api/crew/members': [member('a', 'Muster Anna', [phone('p1'), phone('p2')]), member('b', 'Beispiel Beat', [])],
  '/api/crew/dispatch/groups': [],
  '/api/crew/sync': { files: {}, roster: {}, last_success: null, last_error: null },
}
const link = { person_id: 'b', name: 'Beispiel Beat', invite_id: 'i1', state: 'new', url: 'https://station.example/crew#abc', mail: 'not_sent' }

beforeEach(() => {
  vi.mocked(apiGet).mockImplementation(async (path) => answers[path])
  vi.mocked(apiPost).mockReset()
  vi.mocked(apiDelete).mockReset()
})
afterEach(cleanup)

const act = async (name: string, action: string) => {
  fireEvent.click(await screen.findByRole('button', { name: `Aktionen für ${name}` }))
  fireEvent.click(await screen.findByText(action))
}

it('asks again for an unanswered invitation under the same id, and replaces only for «Neuer Link»', async () => {
  vi.mocked(apiPost).mockRejectedValueOnce(new ApiError(500, 'Kaputt')).mockResolvedValue([link])
  render(<CrewView />)
  await act('Beispiel Beat', 'Einladen')
  await screen.findByRole('alert')
  await act('Beispiel Beat', 'Einladen')
  await screen.findByText('Mail nicht gesendet')
  fireEvent.click(screen.getByRole('button', { name: 'Neuer Link' }))
  fireEvent.click((await screen.findAllByRole('button', { name: 'Neuer Link' })).slice(-1)[0])
  await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(3))
  const [first, retry, fresh] = vi.mocked(apiPost).mock.calls.map(([, body]) => body as { operation_id: string; replaces?: string })
  expect(retry).toEqual(first)
  expect(first.replaces).toBeUndefined()
  expect(fresh).toMatchObject({ person_id: 'b', replaces: 'i1' })
  expect(fresh.operation_id).not.toBe(first.operation_id)
})

it('loads the list again each minute while the page is seen, and on return to it', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const loads = () => vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/api/crew/members').length
  try {
    render(<CrewView />)
    await screen.findByText('Muster Anna')
    await run(() => vi.advanceTimersByTimeAsync(2_000))
    const first = loads()
    await run(() => vi.advanceTimersByTimeAsync(60_000))
    expect(loads()).toBe(first + 1)
    seen.mockReturnValue('hidden')
    await run(() => vi.advanceTimersByTimeAsync(120_000))
    expect(loads()).toBe(first + 1)
    seen.mockReturnValue('visible')
    await run(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(loads()).toBe(first + 2)
  } finally { vi.useRealTimers(); seen.mockRestore() }
})

it('ends every phone of a member only after the second step', async () => {
  vi.mocked(apiDelete).mockResolvedValue(undefined)
  render(<CrewView />)
  await act('Muster Anna', 'Alle Telefone abmelden')
  expect(apiDelete).not.toHaveBeenCalled()
  fireEvent.click(await screen.findByRole('button', { name: 'Abmelden' }))
  await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/api/crew/members/a/phones'))
})
