// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { loadCrewCopy } from '../config/copy/crew'
import CrewApp from './CrewApp'

const heard = vi.hoisted((): Record<string, (data: unknown) => void> => ({}))
vi.mock('../lib/native/crewPhone', async (original) => ({
  ...await original<typeof import('../lib/native/crewPhone')>(),
  crewPhone: () => ({
    state: async () => ({ deviceId: 'd', registered: true, checks: { notifications: true, loud: true, battery: true, location: true }, sound: 'pager', area: { on: false, inside: null }, waiting: 0, muted: false }),
    alarms: async () => ({ alarms: [] }),
    addListener: async (event: string, listener: (data: unknown) => void) => { heard[event] = listener; return { remove: async () => undefined } },
  }),
}))
vi.mock('./api', async (original) => ({
  crewApi: {
    ...(await original<typeof import('./api')>()).crewApi,
    me: async () => ({ person: { id: 'p', name: 'Muster Eva' }, groups: [], officer: false, rings: true, devices: [], home_area_version: null, next_events: [], messages: [], alarms_open: [], status: { available: true, source: 'default', since: null, until: null, absences: [] } }),
    alarms: async () => [],
    messages: async () => [{ id: 'm', title: 'Kurs', text: '', author: 'Muster Max', mine: false, created_at: '2030-01-01T00:00:00Z', choices: [], answer_until: null, read: true, my_choice: null }],
  },
}))

beforeAll(loadCrewCopy)
afterEach(cleanup)

// Android sends no data with it, the iPhone the sender's own id
it.each([{}, { id: 'of-the-sender' }])('a tap on a message opens the Mitteilungen (%o)', async (data) => {
  render(<CrewApp />)
  await screen.findByRole('heading', { name: 'Verfügbar' })
  act(() => heard.message(data))
  await screen.findByRole('heading', { name: 'Mitteilungen' })
  await screen.findByText('Kurs')
})
