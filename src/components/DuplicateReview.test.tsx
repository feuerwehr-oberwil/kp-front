// @vitest-environment jsdom
// «Ist das derselbe Einsatz?» – what the operator can do with an Einsatz the server holds: look
// at the comparison, put it off, open the server's Einsatz, or publish a separate one. No way
// on sends anything except the explicit consent.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createOrKeep, flushCreates, heldCreates, setCreateOwner } from '../lib/api/localIncidents'
import { DuplicateReview } from './DuplicateReview'
import { Meldeleiste } from './Meldeleiste'

const alarm = {
  id: 'm1', title: 'Brand Dachstock', address: 'Teststrasse 2', started_at: '2026-12-21T13:03:00Z', source: 'divera',
  divera_id: 142, auto_opened: true, is_exercise: false, has_alarm_text: true,
}
const hold = (...matches: object[]) => Response.json({ detail: { code: 'possible_duplicate', message: 'x', matches } }, { status: 409 })
const fetch = vi.fn((_path: string, _init?: RequestInit) => Promise.resolve(Response.json({})))
const onOpenIncident = vi.fn()
const onPublished = vi.fn()
let incidentId = ''
let seq = 0

/** An Einsatz opened offline, held by the server for `matches`, with its review mounted. */
async function heldEinsatz(...matches: object[]) {
  const link = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  setCreateOwner(`operator-${++seq}`)
  const inc = await createOrKeep({ title: 'Brand Dachstock', address: 'Teststrasse 2', started_at: '2026-12-21T13:01:00Z' })
  incidentId = inc.id
  link.mockReturnValue(true)
  fetch.mockResolvedValueOnce(hold(...matches))
  await flushCreates()
  render(<><DuplicateReview activeId={inc.id} onOpenIncident={onOpenIncident} onPublished={onPublished} /><Meldeleiste /></>)
  await act(async () => {}) // the Verlauf count resolves
}
const sheet = () => screen.queryByRole('dialog')
const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => { vi.stubGlobal('fetch', fetch) })
afterEach(() => {
  cleanup()
  setCreateOwner(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const mock of [fetch, onOpenIncident, onPublished]) mock.mockClear()
})

it('opens by itself and shows the offline Einsatz beside the server\'s', async () => {
  await heldEinsatz(alarm)
  const cards = within(sheet()!).getAllByRole('article')
  expect(cards.map((c) => c.querySelector('.ip-badge')?.textContent)).toEqual(['Nur auf diesem Tablet', 'Divera · Server'])
  expect(cards.map((c) => c.querySelector('h3')?.textContent)).toEqual(['Brand Dachstock', 'Brand Dachstock'])
  expect(cards[1].textContent).toContain('Einsatz 142 · Alarmmeldung')
  expect(within(sheet()!).getAllByRole('button').map((b) => b.textContent)).toEqual(
    ['', 'Zuordnung prüfen', 'Als eigenen Einsatz synchronisieren', 'Später klären'],
  )
})

it('«Später klären» sends nothing and leaves the row that brings the question back', async () => {
  await heldEinsatz(alarm)
  tap('Später klären')
  expect(sheet()).toBeNull()
  expect(document.querySelector('.ml-title')?.textContent).toBe('Ist das derselbe Einsatz?')
  tap('Klären')
  expect(sheet()).not.toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(heldCreates().map((h) => h.incident.id)).toEqual([incidentId])
})

it('«Zuordnung prüfen» opens the server\'s Einsatz and keeps the offline one held', async () => {
  await heldEinsatz(alarm)
  tap('Zuordnung prüfen')
  expect(onOpenIncident).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }))
  expect(sheet()).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(heldCreates().map((h) => h.incident.id)).toEqual([incidentId])
})

it('«Als eigenen Einsatz synchronisieren» consents to the matches on screen and asks again for a new one', async () => {
  await heldEinsatz(alarm)
  // the server meanwhile holds a second match: the consent for m1 alone is not taken
  fetch.mockResolvedValueOnce(hold(alarm, { ...alarm, id: 'm2', divera_id: null, auto_opened: false, source: 'manual', has_alarm_text: false }))
  tap('Als eigenen Einsatz synchronisieren')
  await waitFor(() => expect(within(sheet()!).getAllByRole('article')).toHaveLength(3))
  expect(within(sheet()!).getByRole('alert').textContent).toContain('weiterer Einsatz')
  expect(onPublished).not.toHaveBeenCalled()

  // the button wears its busy word until the answer is in: wait for its name before the next tap
  fireEvent.click(await screen.findByRole('button', { name: 'Als eigenen Einsatz synchronisieren' }))
  await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1))
  expect(fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('X-Create-Reviewed'))).toEqual([null, 'm1', 'm1,m2'])
  expect(sheet()).toBeNull()
  expect(document.querySelector('.ml-title')).toBeNull()
})
