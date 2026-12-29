// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { loadCrewCopy } from '../config/copy/crew'
import type { CrewAlarm } from './alarms'
import { AlarmScreen } from './AlarmScreen'
import { CrewContext, type Crew } from './context'

const alarm: CrewAlarm = {
  id: 'a', test: false, title: 'Brand', address: '', text: '', place: null, groups: ['Alarmgruppe 1'], at: new Date().toISOString(), closed: false,
  answer: 'coming', unsent: false, counts: { coming: 1, not_coming: 0, open: 4 }, coming: null,
}
function show(officer: boolean) {
  const availability = vi.fn(async () => ({ people: null, groups: [{ key: 'g1', name: 'Alarmgruppe 1', short: null, available: 3, away: 1, unknown: 1 }, { key: 'g2', name: 'Alarmgruppe 2', short: null, available: 2, away: 0, unknown: 0 }] }))
  const state = { now: Date.now(), me: { officer }, phone: null, alarms: [] }
  const crew = { api: { availability }, phone: null, store: { get: () => state, subscribe: () => () => undefined } } as unknown as Crew
  render(<CrewContext.Provider value={crew}><AlarmScreen alarm={{ ...alarm, coming: officer ? ['Muster Eva'] : null }} onOther={() => undefined} onBack={() => undefined} onAnswer={async () => undefined} /></CrewContext.Provider>)
  return availability
}

beforeAll(loadCrewCopy)
afterEach(cleanup)

it('shows an officer how many of each alarm group are available, the called one marked', async () => {
  show(true)
  const [called, other] = [await screen.findByLabelText('3 von 5 verfügbar'), screen.getByLabelText('2 von 2 verfügbar')].map((n) => n.closest<HTMLElement>('.list-row') ?? n)
  expect(within(called).getByText('alarmiert')).toBeTruthy()
  expect(within(other).queryByText('alarmiert')).toBeNull()
})

it('neither shows the crew the groups nor asks the station for them', () => {
  expect(show(false)).not.toHaveBeenCalled()
  expect(screen.queryByText(/Alarmgruppen/)).toBeNull()
})
