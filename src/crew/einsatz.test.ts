// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { apiGet } from '../lib/api'
import type { IncidentMeta } from '../lib/incidents'
import { hasCachedUser } from '../lib/userCache'
import type { CrewAlarm } from './alarms'
import { findEinsatz } from './einsatz'
import { openEinsaetze } from './start'
import type { CrewStore } from './store'

vi.mock('../lib/api', () => ({ apiGet: vi.fn() }))
vi.mock('../lib/userCache', () => ({ hasCachedUser: vi.fn() }))
vi.mock('./start', () => ({ CREW_PATH: '/crew', openEinsaetze: vi.fn() }))

const NOW = Date.parse('2026-01-10T02:00:00Z')
const running = { id: 'i', status: 'offen', is_archived: false } as IncidentMeta
const open = { id: 'a', at: new Date(NOW).toISOString(), test: false, closed: false, answer: null } as CrewAlarm
const store = (alarms: CrewAlarm[]) => ({ ready: async () => undefined, get: () => ({ alarms, now: NOW }) }) as unknown as CrewStore

beforeEach(() => {
  vi.clearAllMocks()
  history.replaceState(null, '', '/')
  vi.mocked(hasCachedUser).mockResolvedValue(true)
  vi.mocked(apiGet).mockResolvedValue([{ ...running, id: 'old', is_archived: true }, running])
})

it('the start of the app opens the running Einsatz, once', async () => {
  expect(await findEinsatz(store([]))).toEqual({ found: running })
  await findEinsatz(store([]))
  expect(openEinsaetze).toHaveBeenCalledTimes(1)
})

it('an alarm without an answer comes first, and who asked for their page stays there', async () => {
  await findEinsatz(store([open]))
  history.replaceState(null, '', '/crew')
  await findEinsatz(store([]))
  expect(openEinsaetze).not.toHaveBeenCalled()
})

it('a phone without a KP Front login never asks for the Einsätze', async () => {
  vi.mocked(hasCachedUser).mockResolvedValue(false)
  expect(await findEinsatz(store([]))).toEqual({ found: null })
  expect(apiGet).not.toHaveBeenCalled()
})
