// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it } from 'vitest'
import { loadCrewCopy } from '../config/copy/crew'
import type { CrewAlarm } from './alarms'
import { AlarmScreen } from './AlarmScreen'
import { CrewContext, type Crew } from './context'

const alarm: CrewAlarm = {
  id: 'a', test: false, title: 'Brand', address: '', text: '', place: null, groups: ['Alarmgruppe 1'], at: new Date().toISOString(), closed: false,
  answer: 'coming', unsent: false, refused: false, received: null, counts: { coming: 1, not_coming: 0, open: 4 }, coming: null, alarmGroups: null, nextGroup: null,
}
const alarmGroups = [
  { key: 'g1', name: 'Alarmgruppe 1', short: null, available: 3, total: 5, alarmed: true }, { key: 'g2', name: 'Alarmgruppe 2', short: null, available: 2, total: 2, alarmed: false },
]
function show(more: Partial<CrewAlarm>) {
  const state = { now: Date.now(), me: null, phone: null, alarms: [] }
  const crew = { api: {}, phone: null, store: { get: () => state, subscribe: () => () => undefined } } as unknown as Crew
  render(<CrewContext.Provider value={crew}><AlarmScreen alarm={{ ...alarm, ...more }} onOther={() => undefined} onBack={() => undefined} onAnswer={async () => undefined} /></CrewContext.Provider>)
}
const row = (count: string) => screen.getByLabelText(count).closest<HTMLElement>('.list-row')?.textContent

beforeAll(loadCrewCopy)
afterEach(cleanup)

it('shows an officer how many of each alarm group are available, the called and the next one marked', () => {
  show({ alarmGroups, nextGroup: 'g2' })
  expect(row('3 von 5 verfügbar')).toBe('Alarmgruppe 1alarmiert3 / 5')
  expect(row('2 von 2 verfügbar')).toBe('Alarmgruppe 2als Nächstes2 / 2')
})

it('marks no next group when the station names none, and shows the crew nothing of it', () => {
  show({ alarmGroups })
  expect(screen.queryByText('als Nächstes')).toBeNull()
  cleanup()
  show({})
  expect(screen.queryByText(/Alarmgruppen/)).toBeNull()
})
