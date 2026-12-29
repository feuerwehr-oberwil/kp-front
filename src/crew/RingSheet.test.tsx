// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, apiGet, apiPost } from '../lib/api'
import { confirmDialog } from '../lib/ui'
import RingSheet from './RingSheet'

vi.mock('../lib/api', async (original) => ({ ...await original<typeof import('../lib/api')>(), apiGet: vi.fn(), apiPost: vi.fn() }))
vi.mock('../lib/ui', async (original) => ({ ...await original<typeof import('../lib/ui')>(), confirmDialog: vi.fn(async () => true) }))

const phone = { id: 'd', platform: 'android', app_version: '1', checks: {}, registered: true, muted: false, rings: true, last_seen_at: '2030-01-01T00:00:00Z' }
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
const sent = () => vi.mocked(apiPost).mock.calls.map(([, body]) => body as { external_ref: string; group_keys: string[]; expected_mode: string })

beforeEach(() => {
  localStorage.clear()
  answers['/api/crew/station/alarms'] = station('live')
  vi.mocked(apiGet).mockImplementation(async (path) => answers[path])
  vi.mocked(apiPost).mockReset()
  vi.mocked(confirmDialog).mockClear()
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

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
  vi.mocked(apiPost).mockResolvedValue({ alarm_id: 'x1', mode: 'live', phones: 1, without_phone: 1, not_on_list: 0, repeated: false, outcome: 'partial' })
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

/** The sheet with one group and the title «Ablösung»; `address` tells the orders of two tests apart. */
async function compose(address: string) {
  const { unmount } = render(<RingSheet incident={null} onClose={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Gruppe 1 · 2' }))
  fireEvent.click(screen.getByRole('button', { name: 'Ablösung' }))
  fireEvent.change(screen.getByLabelText('Adresse'), { target: { value: address } })
  return unmount
}
const said = { alarm_id: 'x1', mode: 'live', phones: 1, without_phone: 0, not_on_list: 0, repeated: false, outcome: 'all' }

it('keeps the reference of an unanswered order when the sheet was closed in between', async () => {
  vi.mocked(apiPost).mockRejectedValueOnce(new ApiError(0, '')).mockResolvedValue({ ...said, repeated: true })
  const close = await compose('Lindenweg 1')
  await ring()
  await screen.findByText(/Kein Telefon klingelt zweimal/)
  close()
  await compose('Lindenweg 1')
  await ring()
  expect(await screen.findByText(/schon beim ersten Versuch hinaus, an 1 Telefon/)).toBeTruthy()
  expect(sent()[1].external_ref).toBe(sent()[0].external_ref)
})

it('keeps that reference over a reload for ten minutes, then says that it is a new alarm', async () => {
  vi.mocked(apiPost).mockRejectedValue(new ApiError(0, ''))
  const close = await compose('Lindenweg 5')
  await ring()
  await screen.findByText(/innert 10 Minuten/)
  close()
  vi.resetModules()
  const reloaded = await import('./ring')
  const { external_ref, expected_mode, ...text } = sent()[0]
  await expect(reloaded.sendOrder(text as never, 'live')).rejects.toThrow()
  expect(sent()[1]).toMatchObject({ external_ref, expected_mode })

  const later = Date.now() + 11 * 60_000
  vi.spyOn(Date, 'now').mockImplementation(() => later)
  vi.mocked(confirmDialog).mockClear()
  await compose('Lindenweg 5')
  await ring()
  await waitFor(() => expect(sent()).toHaveLength(3))
  expect(vi.mocked(confirmDialog).mock.calls[0][0].message).toMatch(/neuer Alarm.*zweites Mal/)
  expect(sent()[2].external_ref).not.toBe(external_ref)
})

it('sends the alarm also where the storage of the device is full', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
  vi.mocked(apiPost).mockResolvedValue(said)
  await compose('Lindenweg 6')
  await ring()
  await screen.findByText('An 1 Telefon gesendet.')
})

it('does not send an order twice that is still under way', async () => {
  let answer = (_: unknown) => {}
  vi.mocked(apiPost).mockReturnValue(new Promise((done) => { answer = done }))
  const close = await compose('Lindenweg 2')
  await ring()
  await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1))
  close()
  await compose('Lindenweg 2')
  await ring()
  answer(said)
  await screen.findByText('An 1 Telefon gesendet.')
  expect(apiPost).toHaveBeenCalledTimes(1)
})

it('asks again with the new mode when the sender runs differently than shown, and sends what was confirmed', async () => {
  answers['/api/crew/station/alarms'] = station('shadow')
  const other = Object.assign(new ApiError(409, ''), { code: 'crew_sender_mode', data: { mode: 'live' } })
  vi.mocked(apiPost).mockRejectedValueOnce(other).mockResolvedValue(said)
  await compose('Lindenweg 3')
  await screen.findByText('Probebetrieb: Kein Telefon klingelt.')
  await ring()
  await screen.findByText('An 1 Telefon gesendet.')
  const asked = vi.mocked(confirmDialog).mock.calls.map(([o]) => o.message)
  expect(asked).toEqual(['Probebetrieb: Kein Telefon klingelt.', expect.stringMatching(/läuft jetzt anders.*klingelt laut/)])
  expect(sent().map((b) => b.expected_mode)).toEqual(['shadow', 'live'])
})

it('promises nothing while the mode of the sender is not known', async () => {
  vi.mocked(apiGet).mockImplementation(async (path) => { if (path === '/api/crew/station/alarms') throw new ApiError(0, ''); return answers[path] })
  vi.mocked(confirmDialog).mockResolvedValueOnce(false)
  await compose('Lindenweg 4')
  await screen.findByText(/Ob ein Telefon klingelt, ist offen/)
  await ring()
  await waitFor(() => expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/ist offen/) })))
  expect(apiPost).not.toHaveBeenCalled()
})

it('reads an answer it does not know as «unklar», never as «kommt nicht»', async () => {
  const known = answers['/api/crew/alarms/x1/answers'] as { people: object[] }
  vi.mocked(apiGet).mockImplementation(async (path) => (path.endsWith('/answers') ? { ...known, people: [{ person_id: 'a', name: 'Muster Anna', answer: 'later', rang: true }] } : answers[path]))
  render(<RingSheet incident={null} onClose={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: /Ölspur/ }))
  expect(await screen.findByText('unklar')).toBeTruthy()
})
