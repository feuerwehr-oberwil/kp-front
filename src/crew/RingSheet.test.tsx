// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, apiGet, apiPost } from '../lib/api'
import RingSheet from './RingSheet'

vi.mock('../lib/api', async (original) => ({ ...await original<typeof import('../lib/api')>(), apiGet: vi.fn(), apiPost: vi.fn() }))
vi.mock('../lib/ui', async (original) => ({ ...await original<typeof import('../lib/ui')>(), confirmDialog: async () => true }))

const phone = { id: 'd', platform: 'android', app_version: '1', checks: {}, rings: true, last_seen_at: '2030-01-01T00:00:00Z' }
const station = (mode: string) => ({ sender: { mode, at: '2030-01-01T00:00:00Z' }, alarms: [
  { id: 'x1', kind: 'alarm', mode: 'live', title: 'Ölspur', address: '', dispatched_at: '2030-01-01T00:00:00Z', closed_at: null, counts: { coming: 1, not_coming: 0, open: 1 } },
] })
const answers: Record<string, unknown> = {
  '/api/crew/dispatch/groups': [{ key: 'g1', name: 'Gruppe 1', short: null, kind: 'alarm', people: 2 }],
  '/api/crew/members': [
    { person_id: 'a', name: 'Muster Anna', groups: ['g1'], rings: true, devices: [phone] },
    { person_id: 'b', name: 'Beispiel Beat', groups: ['g1'], rings: true, devices: [] },
  ],
  '/api/crew/alarms/x1/answers': {
    alarm_id: 'x1', kind: 'alarm', mode: 'live', counts: { coming: 1, not_coming: 0, open: 1 },
    people: [{ person_id: 'b', name: 'Beispiel Beat', answer: null, rang: false }, { person_id: 'a', name: 'Muster Anna', answer: 'coming', rang: true }],
  },
}
const sent = () => vi.mocked(apiPost).mock.calls.map(([, body]) => body as { external_ref: string; group_keys: string[] })

beforeEach(() => {
  answers['/api/crew/station/alarms'] = station('live')
  vi.mocked(apiGet).mockImplementation(async (path) => answers[path])
  vi.mocked(apiPost).mockReset()
})
afterEach(cleanup)

const ring = async () => fireEvent.click(await screen.findByRole('button', { name: '1 Telefon alarmieren' }))

it('repeats an unanswered order under its reference, and makes a new one for a changed order', async () => {
  vi.mocked(apiPost).mockRejectedValue(new ApiError(0, ''))
  render(<RingSheet incident={null} onClose={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Gruppe 1 · 2' }))
  fireEvent.click(screen.getByRole('button', { name: 'Nachalarm' }))
  await ring()
  await screen.findByText(/Kein Telefon klingelt zweimal/)
  await ring()
  await waitFor(() => expect(sent()).toHaveLength(2))
  await waitFor(() => expect(screen.getByRole('button', { name: '1 Telefon alarmieren' })).toHaveProperty('disabled', false))
  fireEvent.click(screen.getByRole('button', { name: 'Ablösung' }))
  await ring()
  await waitFor(() => expect(sent()).toHaveLength(3))
  const [first, second, third] = sent().map((b) => b.external_ref)
  expect(second).toBe(first)
  expect(third).not.toBe(first)
})

it('says who has no phone, before and after, and then who comes', async () => {
  vi.mocked(apiPost).mockResolvedValue({ alarm_id: 'x1', mode: 'live', phones: 1, without_phone: 1, not_on_list: 0, outcome: 'partial' })
  render(<RingSheet incident={null} onClose={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Gruppe 1 · 2' }))
  expect(await screen.findByText('1 ohne Telefon')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Nachalarm' }))
  await ring()
  expect((await screen.findByText(/Nicht alle wissen davon: 1 ohne Telefon/)).dataset.outcome).toBe('partial')
  expect(await screen.findByText('kommt')).toBeTruthy()
})

it('says before the order that nothing rings while the sender is not live', async () => {
  answers['/api/crew/station/alarms'] = station('shadow')
  render(<RingSheet incident={null} onClose={() => {}} />)
  expect(await screen.findByText('Probebetrieb: Kein Telefon klingelt.')).toBeTruthy()
})

it('shows who comes to an alarm that came another way', async () => {
  render(<RingSheet incident={null} onClose={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: /Ölspur/ }))
  expect(await screen.findByText('Muster Anna')).toBeTruthy()
  expect(apiPost).not.toHaveBeenCalled()
})
