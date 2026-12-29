// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { loadCrewCopy } from '../config/copy/crew'
import { onIphone, type CrewPhonePlugin, type CrewPhoneState } from '../lib/native/crewPhone'
import { confirmDialog } from '../lib/ui'
import { CrewContext, type Crew } from './context'
import { setMuted } from './mute'
import { Setup } from './Setup'

vi.mock('../lib/ui', async (original) => ({ ...await original<typeof import('../lib/ui')>(), confirmDialog: vi.fn() }))
vi.mock('../lib/native/crewPhone', async (original) => ({ ...await original<typeof import('../lib/native/crewPhone')>(), onIphone: vi.fn(() => false) }))

const state = { checks: { notifications: true, loud: false, battery: true, location: true } } as CrewPhoneState
function crew() {
  const kept = { phone: state, me: null, alarms: [] }
  const phone = { setMuted: vi.fn(async ({ muted }: { muted: boolean }) => ({ ...state, muted })), ask: vi.fn() }
  const store = { get: () => kept, subscribe: () => () => undefined, setPhone: vi.fn(), refresh: vi.fn(async () => undefined) }
  return { phone, store, crew: { api: {}, phone: phone as unknown as CrewPhonePlugin, store } as unknown as Crew }
}

beforeAll(loadCrewCopy)
afterEach(() => { cleanup(); vi.mocked(confirmDialog).mockReset() })

it('switches the alarms off only after the question, and on without one', async () => {
  const { phone, store, crew: c } = crew()
  vi.mocked(confirmDialog).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  await setMuted(c, true)
  expect(phone.setMuted).not.toHaveBeenCalled()
  await setMuted(c, true)
  expect(phone.setMuted).toHaveBeenLastCalledWith({ muted: true })
  expect(store.setPhone).toHaveBeenLastCalledWith(expect.objectContaining({ muted: true }))
  await setMuted(c, false)
  expect(phone.setMuted).toHaveBeenLastCalledWith({ muted: false })
  expect(confirmDialog).toHaveBeenCalledTimes(2)
})

it('offers an iPhone no «Erlauben» for what only Apple allows', () => {
  vi.mocked(onIphone).mockReturnValue(true)
  render(<CrewContext.Provider value={crew().crew}><Setup onDone={() => undefined} /></CrewContext.Provider>)
  expect(screen.getByRole('heading').textContent).toBe('Klingelt nur, wenn der Ton an ist')
  expect(screen.queryByRole('button', { name: 'Erlauben' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Weiter' }))
  expect(screen.getByRole('heading').textContent).toBe('Testalarm')
})
