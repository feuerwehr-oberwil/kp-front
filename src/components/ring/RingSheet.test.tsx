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
const sent = () => vi.mocked(apiPost).mock.calls.map(([, body]) => body as { expected_mode: string })
const asked = () => vi.mocked(confirmDialog).mock.calls.map(([o]) => o)

beforeEach(() => {
  answers = {
    '/api/alarm-server': station('live'),
    '/api/personnel': [{ id: 'p1', display_name: 'Muster Anna', active: true, updated_at: 't' }],
    '/api/alarm-server/alarms/x1/answers': { counts: { coming: 1, not_coming: 0, open: 1 }, people },
  }
  vi.mocked(apiGet).mockImplementation(async (path) => answers[path])
  vi.mocked(apiPost).mockReset()
  vi.mocked(confirmDialog).mockClear()
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

/** The sheet with one group and the title «Ablösung». */
async function compose(address: string) {
  render(<RingSheet incident={null} onClose={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Gruppe 1 · 2' }))
  fireEvent.click(screen.getByRole('button', { name: 'Ablösung' }))
  fireEvent.change(screen.getByLabelText('Adresse'), { target: { value: address } })
}
const ring = async () => fireEvent.click(await screen.findByRole('button', { name: '1 Telefon alarmieren' }))

it('says «vielleicht gesendet» without an answer; the repeat says that it went out before', async () => {
  vi.mocked(apiPost).mockRejectedValueOnce(new ApiError(502, '')).mockResolvedValue({ ...said, repeated: true })
  await compose('Lindenweg 1')
  await ring()
  await screen.findByText(/«Ablösung» ist vielleicht gesendet.*Kein Telefon klingelt zweimal/)
  await ring()
  expect(await screen.findByText(/ging schon hinaus, an 1 Telefon/)).toBeTruthy()
  expect(sent()[1]).toEqual(sent()[0])
})

it('keeps «vielleicht gesendet» when the next try is refused: only a confirmed alarm clears it', async () => {
  const refused = Object.assign(new ApiError(409, 'Der Alarmversand ist ausgeschaltet'), { code: 'alarm_refused' })
  vi.mocked(apiPost).mockRejectedValueOnce(new ApiError(0, '')).mockRejectedValueOnce(refused).mockResolvedValue({ ...said, repeated: true })
  await compose('Lindenweg 11')
  await ring()
  await screen.findByText(/vielleicht gesendet/)
  await ring()
  await waitFor(() => expect(sent()).toHaveLength(2))
  await screen.findByText('Der Alarmversand ist ausgeschaltet')
  expect(screen.getByText(/vielleicht gesendet/)).toBeTruthy()
  expect(screen.queryByText(/ging nicht hinaus/)).toBeNull()
  await ring()
  expect(await screen.findByText(/ging schon hinaus/)).toBeTruthy()
})

it('keeps the doubt on the order that has it, not on an edited one', async () => {
  const refused = Object.assign(new ApiError(409, 'Der Alarmversand ist ausgeschaltet'), { code: 'alarm_refused' })
  vi.mocked(apiPost).mockRejectedValueOnce(new ApiError(502, '')).mockRejectedValueOnce(refused).mockResolvedValue(said)
  await compose('Lindenweg 12')
  await ring()
  await screen.findByText(/«Ablösung» ist vielleicht gesendet/)
  fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Nachalarm' } })
  await ring()
  expect(await screen.findByText(/ging nicht hinaus.*ausgeschaltet/)).toBeTruthy()
  expect(screen.getByText(/vielleicht gesendet/).textContent).toMatch(/«Ablösung»/)
  // the new one goes out: the older one is still not known
  await ring()
  await screen.findByText(/Geht an 1 Telefon/)
  expect(screen.getByText(/«Ablösung» ist vielleicht gesendet/)).toBeTruthy()
})

it('says that the alarm goes to phones, never that it was sent', async () => {
  vi.mocked(apiPost).mockResolvedValue(said)
  await compose('Lindenweg 6')
  await ring()
  expect((await screen.findByText(/Geht an 1 Telefon/)).textContent).not.toMatch(/gesendet/)
})

it('says from when its count is while the alarm server does not answer', async () => {
  vi.useFakeTimers({ now: new Date(2026, 0, 5, 14, 5), shouldAdvanceTime: true })
  await compose('Lindenweg 10')
  expect(screen.queryByText(/sind von/)).toBeNull()
  answers['/api/alarm-server'] = station(null, 'unreachable')
  await vi.advanceTimersByTimeAsync(31_000)
  expect(await screen.findByText(/Gruppen und Telefone sind von 14:05/)).toBeTruthy()
  // what was chosen stays
  expect(screen.getByRole('button', { name: '1 Telefon alarmieren' })).toBeTruthy()
  answers['/api/alarm-server'] = station('live')
  await vi.advanceTimersByTimeAsync(31_000)
  await waitFor(() => expect(screen.queryByText(/sind von/)).toBeNull())
})

it('asks again with the present mode when the server runs differently than shown, and sends what was confirmed', async () => {
  answers['/api/alarm-server'] = station('shadow')
  const other = Object.assign(new ApiError(409, ''), { code: 'alarm_mode', data: { mode: 'live' } })
  vi.mocked(apiPost).mockRejectedValueOnce(other).mockResolvedValue(said)
  await compose('Lindenweg 3')
  await screen.findByText('Probebetrieb: Kein Telefon klingelt.')
  await ring()
  await screen.findByText(/Geht an 1 Telefon/)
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
