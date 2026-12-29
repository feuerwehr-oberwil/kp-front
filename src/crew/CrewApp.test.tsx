// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { loadCrewCopy } from '../config/copy/crew'
import { ApiError } from '../lib/api'
import { idbDel } from '../lib/idb'
import type { CrewPhoneAlarm } from '../lib/native/crewPhone'
import { serverNowIso } from '../lib/serverClock'
import CrewApp from './CrewApp'
import { setInvite, setSignInMark } from './start'

const CHECKS = vi.hoisted(() => ({ notifications: true, loud: true, battery: true, location: true }))
/** what this phone received and allows, and what the page called on it */
const phone = vi.hoisted(() => ({ heard: {} as Record<string, (data: unknown) => void>, alarms: [] as unknown[], checks: {}, watched: false, waiting: 0, asked: [] as string[] }))
const api = vi.hoisted(() => ({ alarms: vi.fn(async (): Promise<unknown[]> => []), signIn: vi.fn(), testAlarm: vi.fn(), homeArea: vi.fn() }))
vi.mock('../lib/native/crewPhone', async (original) => {
  // like Android: the place is in order only once an area is watched
  const state = async () => ({ deviceId: 'd', registered: true, checks: { ...phone.checks, location: phone.watched }, sound: 'pager', area: { on: phone.watched, inside: null }, waiting: phone.waiting, muted: false })
  return {
    ...await original<typeof import('../lib/native/crewPhone')>(),
    crewPhone: () => ({
      state, register: async () => undefined, stop: async () => undefined, ask: async ({ what }: { what: string }) => { phone.asked.push(what); return state() },
      setAreas: async () => { phone.watched = true }, alarms: async () => ({ alarms: phone.alarms }),
      addListener: async (event: string, listener: (data: unknown) => void) => { phone.heard[event] = listener; return { remove: async () => undefined } },
    }),
  }
})
vi.mock('./api', async (original) => ({
  crewApi: {
    ...(await original<typeof import('./api')>()).crewApi, ...api,
    me: async () => ({ person: { id: 'p', name: 'Muster Eva' }, groups: [], officer: false, rings: true, devices: [{ id: 'd', registered: true }], home_area_version: 'v', next_events: [], messages: [], alarms_open: [], status: { available: true, source: 'default', since: null, until: null, absences: [] } }),
    messages: async () => [{ id: 'm', title: 'Kurs', text: '', author: 'Muster Max', mine: false, created_at: '2030-01-01T00:00:00Z', choices: [], answer_until: null, read: true, my_choice: null }],
  },
}))
vi.mock('./CrewMaps', () => ({ TownMap: () => null, PlaceMap: () => null }))

const received = (id: string, more: Partial<CrewPhoneAlarm> = {}): CrewPhoneAlarm => ({ id, rev: 1, kind: 'alarm', title: `Alarm ${id}`, address: '', text: '', group: '', lat: null, lng: null, received_at: serverNowIso(), rang: true, ...more })
const home = () => screen.findByRole('heading', { name: 'Verfügbar' })

beforeAll(loadCrewCopy)
beforeEach(async () => {
  api.alarms.mockResolvedValue([])
  Object.assign(phone, { alarms: [], checks: CHECKS, watched: true, waiting: 0, asked: [] })
  api.homeArea.mockResolvedValue({ version: 'v', area: { type: 'Polygon', coordinates: [[[8, 47], [8.1, 47], [8.1, 47.1], [8, 47]]] } })
  await Promise.all(['crew.kept', 'crew.homeArea'].map(idbDel))
})
afterEach(() => { cleanup(); setInvite(''); setSignInMark(null) })

// Android sends no data with it, the iPhone the sender's own id
it.each([{}, { id: 'of-the-sender' }])('a tap on a message opens the Mitteilungen (%o)', async (data) => {
  render(<CrewApp />)
  await home()
  act(() => phone.heard.message(data))
  await screen.findByRole('heading', { name: 'Mitteilungen' })
  await screen.findByText('Kurs')
})

it('keeps the unanswered alarm on the screen when another one arrives, and shows that one above it', async () => {
  phone.alarms = [received('A')]
  render(<CrewApp />)
  await screen.findByRole('heading', { name: 'Alarm A' })
  phone.alarms = [received('B'), received('A')]
  act(() => phone.heard.alarm({ id: 'B' }))
  await screen.findByRole('button', { name: /Weiterer Alarm.*Alarm B/ })
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Alarm A')
})

it('says that the station refused an answer, never shows it as given, and lets the member answer again', async () => {
  phone.alarms = [received('A', { answer: 'coming', refused: true })]
  render(<CrewApp />)
  await screen.findByText('Die Feuerwehr hat deine Antwort nicht angenommen. Bitte antworte nochmals.')
  expect(screen.getByRole('button', { name: /^Ich komme(?! nicht)/ })).toHaveProperty('disabled', false)
  expect(screen.getByRole('button', { name: /^Ich komme nicht/ })).toHaveProperty('disabled', false)
  expect(screen.queryByText(/Noch nicht gesendet/)).toBeNull()
})

it('shows an answer that still waits as given and not sent yet', async () => {
  Object.assign(phone, { alarms: [received('A', { answer: 'coming' })], waiting: 1 })
  render(<CrewApp />)
  fireEvent.click((await screen.findAllByText('Alarm A'))[0])
  await screen.findByText(/Noch nicht gesendet/)
  expect(screen.queryByText(/nicht angenommen/)).toBeNull()
})

it('puts a personal link first, and a refused one gives the signed-in member their page back', async () => {
  phone.alarms = [received('A')]
  setSignInMark('m')
  setInvite('einladung')
  api.signIn.mockRejectedValue(new ApiError(410, ''))
  render(<CrewApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Anmelden' }))
  await screen.findByRole('heading', { name: 'Alarm A' })
  expect(api.signIn).toHaveBeenCalledWith('einladung')
})

it('asks before a new sign-in costs an answer that still waits, and uses no invite after a no', async () => {
  phone.waiting = 1
  setSignInMark('m')
  setInvite('einladung')
  api.signIn.mockReset()
  render(<CrewApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Anmelden' }))
  await screen.findByText(/noch nicht bei der Feuerwehr sind: 1/)
  fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Anmelden' })).toHaveProperty('disabled', false))
  expect(api.signIn).not.toHaveBeenCalled()
})

it.each([
  ['a fresh one counts, with its tone', { rang: true }, /angekommen und hat geklingelt/],
  ['a fresh one counts, and the missing tone is said', { rang: false }, /angekommen, aber ohne Ton/],
])('the test alarm is this phone\'s own receipt: %s', async (_, more, said) => {
  phone.alarms = [received('old', { kind: 'test', answer: 'coming' })]
  render(<CrewApp />)
  await home()
  fireEvent.click(screen.getByRole('button', { name: 'Einstellungen' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Testalarm starten' }))
  // the station lists it while this phone got nothing
  api.alarms.mockResolvedValue([{ ...received('new'), kind: 'test', dispatched_at: serverNowIso(), closed_at: null, groups: [], my_answer: 'coming', counts: { coming: 0, not_coming: 0, open: 0 }, coming: null, alarm_groups: null, next_group: null }])
  const before = api.alarms.mock.calls.length
  act(() => phone.heard.answer({ alarmId: 'old', answer: 'coming', sent: true }))
  await waitFor(() => expect(api.alarms.mock.calls.length).toBeGreaterThan(before))
  await act(async () => { await Promise.all(api.alarms.mock.results.map((r) => r.value)) })
  expect(screen.getByText(/Gleich klingelt es/)).toBeTruthy()
  phone.alarms = [received('new', { kind: 'test', answer: 'coming', ...more }), ...phone.alarms]
  act(() => phone.heard.state({}))
  await screen.findByText(said)
})

it('the set-up installs the area before it asks whether the place is in order', async () => {
  Object.assign(phone, { watched: false })
  render(<CrewApp />)
  await home()
  phone.checks = { ...CHECKS, battery: false }
  act(() => phone.heard.state({}))
  fireEvent.click(await screen.findByRole('button', { name: 'Beheben' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Später' }))
  await screen.findByRole('heading', { name: 'Von selbst verfügbar' })
  fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }))
  await screen.findByRole('heading', { name: 'Testalarm' })
  expect(phone).toMatchObject({ asked: ['location'], watched: true })
})
