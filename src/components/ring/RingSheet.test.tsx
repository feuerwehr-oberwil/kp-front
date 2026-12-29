// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, apiGet, apiPost } from '../../lib/api'
import { confirmDialog } from '../../lib/ui'
import RingSheet from './RingSheet'
import type { Order } from './ring'

vi.mock('../../lib/api', async (original) => ({ ...await original<typeof import('../../lib/api')>(), apiGet: vi.fn(), apiPost: vi.fn() }))
vi.mock('../../lib/ui', async (original) => ({ ...await original<typeof import('../../lib/ui')>(), confirmDialog: vi.fn(async () => true) }))

const group = (key: string, name: string, phones: number, without_phone: number) => ({ key, name, short: null, kind: 'alarm', people: phones + without_phone, phones, without_phone })
const station = (mode: string | null, problem: string | null = null) => ({ configured: true, mode, problem, groups: problem ? [] : [group('g1', 'Gruppe 1', 1, 1), group('g2', 'Gruppe 2', 3, 0)] })
const people = [
  { person_id: 'b', name: 'Beispiel Beat', answer: null, rang: false, received: false },
  { person_id: 'c', name: 'Muster Carla', answer: 'later', rang: true, received: true },
  { person_id: 'a', name: 'Muster Anna', answer: 'coming', rang: true, received: true },
]
let answers: Record<string, unknown>
const said: Order = { alarm_id: 'x1', mode: 'live', phones: 1, without_phone: 0, not_on_list: 0, unlinked: 0, repeated: false, outcome: 'all' }
const sent = () => vi.mocked(apiPost).mock.calls.map(([, body]) => body as { external_ref: string; expected_mode: string })
const asked = () => vi.mocked(confirmDialog).mock.calls.map(([o]) => o)

beforeEach(() => {
  localStorage.clear()
  answers = {
    '/api/alarm-server': station('live'),
    '/api/personnel': [{ id: 'p1', display_name: 'Muster Anna', active: true, updated_at: 't' }],
    '/api/alarm-server/alarms/x1/answers': { counts: { coming: 1, not_coming: 0, open: 1 }, people },
  }
  vi.mocked(apiGet).mockImplementation(async (path) => answers[path])
  vi.mocked(apiPost).mockReset()
  vi.mocked(confirmDialog).mockClear()
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

/** The sheet with one group and the title «Ablösung»; `address` tells the orders of two tests apart. */
async function compose(address: string) {
  const { unmount } = render(<RingSheet incident={null} onClose={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Gruppe 1 · 2' }))
  fireEvent.click(screen.getByRole('button', { name: 'Ablösung' }))
  fireEvent.change(screen.getByLabelText('Adresse'), { target: { value: address } })
  return unmount
}
const ring = async () => fireEvent.click(await screen.findByRole('button', { name: '1 Telefon alarmieren' }))

it('repeats an unanswered order under its reference, also from a new sheet, and makes a new one for a changed order', async () => {
  vi.mocked(apiPost).mockRejectedValueOnce(new ApiError(502, '')).mockResolvedValue({ ...said, repeated: true })
  const close = await compose('Lindenweg 1')
  await ring()
  await screen.findByText(/Kein Telefon klingelt zweimal/)
  close()
  await compose('Lindenweg 1')
  await ring()
  expect(await screen.findByText(/schon beim ersten Versuch hinaus, an 1 Telefon/)).toBeTruthy()
  cleanup()
  await compose('Lindenweg 2')
  await ring()
  await waitFor(() => expect(sent()).toHaveLength(3))
  const [first, second, third] = sent().map((b) => b.external_ref)
  expect(second).toBe(first)
  expect(third).not.toBe(first)
})

it('keeps that reference over a reload, also much later', async () => {
  vi.mocked(apiPost).mockRejectedValue(new ApiError(0, ''))
  const close = await compose('Lindenweg 5')
  await ring()
  await screen.findByText(/Vielleicht gesendet/)
  close()
  vi.resetModules()
  const reloaded = await import('./ring')
  const { external_ref, expected_mode, ...text } = sent()[0]
  await expect(reloaded.sendOrder(text as never, 'live')).rejects.toThrow()
  expect(sent()[1]).toMatchObject({ external_ref, expected_mode })

  const later = Date.now() + 3 * 3_600_000
  vi.spyOn(Date, 'now').mockImplementation(() => later)
  await compose('Lindenweg 5')
  await ring()
  await waitFor(() => expect(sent()).toHaveLength(3))
  expect(sent()[2].external_ref).toBe(external_ref)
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
  const close = await compose('Lindenweg 7')
  await ring()
  await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1))
  close()
  await compose('Lindenweg 7')
  await ring()
  answer(said)
  await screen.findByText('An 1 Telefon gesendet.')
  expect(apiPost).toHaveBeenCalledTimes(1)
})

it('asks again with the present mode when the server runs differently than shown, and sends what was confirmed', async () => {
  answers['/api/alarm-server'] = station('shadow')
  const other = Object.assign(new ApiError(409, ''), { code: 'alarm_mode', data: { mode: 'live' } })
  vi.mocked(apiPost).mockRejectedValueOnce(other).mockResolvedValue(said)
  await compose('Lindenweg 3')
  await screen.findByText('Probebetrieb: Kein Telefon klingelt.')
  await ring()
  await screen.findByText('An 1 Telefon gesendet.')
  expect(asked().map((o) => o.message)).toEqual(['Probebetrieb: Kein Telefon klingelt.', expect.stringMatching(/läuft jetzt anders.*klingelt laut/)])
  expect(sent().map((b) => b.expected_mode)).toEqual(['shadow', 'live'])
})

it('promises nothing while the mode is not known', async () => {
  answers['/api/alarm-server'] = station(null, 'unreachable')
  render(<RingSheet incident={null} onClose={() => {}} />)
  expect(await screen.findByText(/Ob ein Telefon klingelt, ist offen/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Alarmieren' })).toHaveProperty('disabled', true)
})

it('names a number of phones only where it is known: for one group, never as a sum', async () => {
  await compose('Lindenweg 8')
  expect(screen.getByText('1 ohne Telefon')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Gruppe 2 · 3' }))
  fireEvent.change(screen.getByLabelText('Person suchen'), { target: { value: 'Anna' } })
  fireEvent.click(await screen.findByText('Muster Anna'))
  expect(screen.getByRole('button', { name: '2 Gruppen, 1 Person alarmieren' })).toBeTruthy()
})

it('says whom the alarm did not reach, then who comes; an unknown answer is «unklar»', async () => {
  vi.mocked(apiPost).mockResolvedValue({ ...said, without_phone: 1, unlinked: 2, outcome: 'partial' })
  await compose('Lindenweg 9')
  await ring()
  expect(await screen.findByText(/Nicht alle wissen davon: 1 ohne Telefon · 2 dem Alarmserver nicht bekannt/)).toBeTruthy()
  expect(await screen.findByText('kommt')).toBeTruthy()
  expect(screen.getByText('unklar')).toBeTruthy()
})
