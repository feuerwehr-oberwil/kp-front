// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { loadCrewCopy } from '../config/copy/crew'
import { serverNowIso } from '../lib/serverClock'
import AlarmBar from './AlarmBar'
import { openMyMessages } from './start'

const heard = vi.hoisted((): Record<string, (data: unknown) => void> => ({}))
vi.mock('./start', async (original) => ({ ...await original<typeof import('./start')>(), openMyMessages: vi.fn() }))
vi.mock('../lib/native/crewPhone', () => ({
  crewPhone: () => ({
    state: async () => null, register: async () => undefined,
    alarms: async () => ({ alarms: [{ id: 'a', rev: 1, kind: 'alarm', title: 'Brand', address: '', text: '', group: '', lat: null, lng: null, received_at: serverNowIso(), rang: true }] }),
    addListener: async (event: string, listener: (data: unknown) => void) => { heard[event] = listener },
  }),
}))
vi.mock('./api', () => ({ crewApi: { me: async () => ({ person: { id: 'p' } }), alarms: async () => [] } }))

beforeAll(loadCrewCopy)
afterEach(cleanup)

it('over the Einsätze a tap on a message leads to the Mitteilungen, an unanswered alarm shows as a bar', async () => {
  render(<AlarmBar />)
  await screen.findByRole('alert')
  expect(openMyMessages).not.toHaveBeenCalled()
  act(() => heard.message({}))
  await vi.waitFor(() => expect(openMyMessages).toHaveBeenCalled())
})
