// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { apiGet } from '../lib/api'
import type { IncidentMeta } from '../lib/incidents'
import { hasCachedUser } from '../lib/userCache'
import type { CrewAlarm } from './alarms'
import { findEinsatz } from './einsatz'
import { incomingInvite, openEinsaetze } from './start'
import type { CrewStore } from './store'

vi.mock('../lib/api', () => ({ apiGet: vi.fn() }))
vi.mock('../lib/userCache', () => ({ hasCachedUser: vi.fn() }))
vi.mock('./start', () => ({ CREW_PATH: '/crew', openEinsaetze: vi.fn(), incomingInvite: vi.fn(() => '') }))

const NOW = Date.parse('2026-01-10T02:00:00Z')
const running = { id: 'i', status: 'offen', is_archived: false } as IncidentMeta
const open = { id: 'a', at: new Date(NOW).toISOString(), test: false, closed: false, answer: null } as CrewAlarm
/** `later` = what only the station knows, once it is asked */
function store(alarms: CrewAlarm[], { later = alarms, called = null }: { later?: CrewAlarm[]; called?: { id: string | null } | null } = {}) {
  let answered = () => {}, now = alarms
  const asked = new Promise<void>((done) => { answered = () => { now = later; done() } })
  return { answered: () => answered(), ready: async () => undefined, asked: () => asked, get: () => ({ alarms: now, now: NOW, called }) } as unknown as CrewStore & { answered: () => void }
}
/** The station was asked, and what waited for it ran. */
async function find(of: ReturnType<typeof store>) {
  const { found } = await findEinsatz(of)
  of.answered()
  await of.asked()
  return found
}

beforeEach(() => {
  vi.clearAllMocks()
  history.replaceState(null, '', '/')
  vi.mocked(hasCachedUser).mockResolvedValue(true)
  vi.mocked(apiGet).mockResolvedValue([{ ...running, id: 'old', is_archived: true }, running])
})

it('the start of the app opens the running Einsatz, once', async () => {
  expect(await find(store([]))).toEqual(running)
  await find(store([]))
  expect(openEinsaetze).toHaveBeenCalledTimes(1)
})

it('an alarm without an answer comes first, and who asked for their page stays there', async () => {
  await find(store([open]))
  history.replaceState(null, '', '/crew')
  await find(store([]))
  expect(openEinsaetze).not.toHaveBeenCalled()
})

it('waits for the station, which may know an alarm that this phone does not', async () => {
  const slow = store([], { later: [open] })
  await findEinsatz(slow)
  expect(openEinsaetze).not.toHaveBeenCalled()
  slow.answered()
  await slow.asked()
  expect(openEinsaetze).not.toHaveBeenCalled()
})

it('an invitation that is opened meanwhile keeps the page', async () => {
  const slow = store([])
  await findEinsatz(slow)
  vi.mocked(incomingInvite).mockReturnValueOnce('einladung')
  slow.answered()
  await slow.asked()
  expect(openEinsaetze).not.toHaveBeenCalled()
})

it('a tapped message comes before the Einsatz', async () => {
  await find(store([], { called: { id: null } }))
  expect(openEinsaetze).not.toHaveBeenCalled()
})

it('a phone without a KP Front login never asks for the Einsätze', async () => {
  vi.mocked(hasCachedUser).mockResolvedValue(false)
  expect(await findEinsatz(store([]))).toEqual({ found: null })
  expect(apiGet).not.toHaveBeenCalled()
})
