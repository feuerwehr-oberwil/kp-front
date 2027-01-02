// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { KpRueckDetails, KpRueckLink } from '../lib/incidents'
import type { AttendanceState, Person } from '../types'
import { KpRueckAddressLine } from './KpRueckAddressLine'
import { KpRueckAssigned } from './KpRueckAssigned'
import { KpRueckContactOffer } from './KpRueckContactOffer'

afterEach(cleanup)
const link: KpRueckLink = { status: 'linked', number: 14, as_of: '2026-12-01T19:20:00', silent: false, report_open: null }
const anna = { id: 'p1', displayName: 'Muster Anna' } as Person
const details: KpRueckDetails = {
  people: [{ name: 'Muster Anna', personnel_id: 'p1', ref: 'k1' }, { name: 'Probe Carla', personnel_id: null, ref: 'k2' }],
  vehicles: ['TLF', 'MTW'], photos: [], contact: null, contact_from_rueck: false, contact_from_rueck_at: null, address: null,
}
const list = (more: Partial<Parameters<typeof KpRueckAssigned>[0]> = {}) => {
  const props = { details, link, people: [anna], attendance: {} as AttendanceState, canEdit: true, onMarkPresent: vi.fn(), onAddGuest: vi.fn(), ...more }
  render(<KpRueckAssigned {...props} />)
  return props
}

it('lists who KP Rück assigned, and «da» records them: a known name as present, another as a Gast', () => {
  const { onMarkPresent, onAddGuest } = list()
  expect(screen.getByText('Fahrzeuge: TLF, MTW')).toBeTruthy()
  expect(screen.getByText('KP Rück · Stand 19:20')).toBeTruthy()
  const [known, guest] = screen.getAllByRole('button')
  fireEvent.click(known)
  fireEvent.click(guest)
  expect(onMarkPresent).toHaveBeenCalledWith(anna)
  expect(onAddGuest).toHaveBeenCalledWith('Probe Carla', undefined, { kpRueck: 'k2' })
})

it('takes a recorded name off the list', () => {
  list({ attendance: { p1: { displayNameSnapshot: 'Muster Anna' } } as unknown as AttendanceState })
  expect(screen.queryByText('Muster Anna')).toBeNull()
  expect(screen.getByText('Probe Carla')).toBeTruthy()
})

it('keeps the list without a connection, with its time, and «da» still works', () => {
  const { onMarkPresent } = list({ link: { ...link, silent: true } })
  expect(screen.getByText('KP Rück · keine Verbindung · Stand 19:20')).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button')[0])
  expect(onMarkPresent).toHaveBeenCalled()
})

it('offers the contact, and «Eigene behalten» only where there is one to keep', async () => {
  const onAnswer = vi.fn(async () => undefined)
  const contact = { name: 'Probe Carla', phone: '000 000 00 00', conflict: false, ask: true, at: '2026-12-01T19:05:00', rev: 'r' }
  const { rerender } = render(<KpRueckContactOffer contact={contact} filled={false} silent={false} onAnswer={onAnswer} />)
  expect(screen.queryByText('Eigene behalten')).toBeNull()
  fireEvent.click(screen.getByText('Übernehmen'))
  expect(onAnswer).toHaveBeenCalledWith(true)
  rerender(<KpRueckContactOffer contact={{ ...contact, conflict: true }} filled silent={false} onAnswer={onAnswer} />)
  expect(screen.getByText('Eigene behalten')).toBeTruthy()
  expect(screen.getByText(/hier steht etwas anderes · 19:05/)).toBeTruthy()
  rerender(<KpRueckContactOffer contact={{ ...contact, conflict: true }} filled={false} silent={false} onAnswer={onAnswer} />)
  expect(screen.getByText(/hier gelöscht · 19:05/)).toBeTruthy()
  await waitFor(() => expect(screen.getByText('Leer lassen')).toHaveProperty('disabled', false))
  fireEvent.click(screen.getByText('Leer lassen'))
  expect(onAnswer).toHaveBeenLastCalledWith(false)
  rerender(<KpRueckContactOffer contact={{ ...contact, name: '', phone: '' }} filled silent onAnswer={onAnswer} />)
  expect(screen.getByText('In KP Rück gelöscht')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Hier auch löschen' })).toBeTruthy()
  expect(screen.getByRole('group').className).toContain('is-silent')
})

it('keeps showing a contact and an address that were kept apart, with «Übernehmen» only', () => {
  const onAnswer = vi.fn(async () => undefined)
  const contact = { name: 'Probe Carla', phone: '', conflict: false, ask: false, at: null, rev: 'r' }
  const { rerender } = render(<KpRueckContactOffer contact={contact} filled silent={false} onAnswer={onAnswer} />)
  expect(screen.getByText('Probe Carla')).toBeTruthy()
  expect(screen.getAllByRole('button').map((one) => one.textContent)).toEqual(['Übernehmen'])
  const address = { address: 'Teststrasse 1', ask: false, at: null, moved_m: null, rev: 'r' }
  rerender(<KpRueckAddressLine address={address} silent={false} canEdit onAnswer={onAnswer} />)
  expect(screen.getByText('In KP Rück: Teststrasse 1')).toBeTruthy()
  fireEvent.click(screen.getByText('Übernehmen'))
  expect(onAnswer).toHaveBeenCalledWith(true)
  rerender(<KpRueckAddressLine address={{ ...address, moved_m: 222 }} silent={false} canEdit={false} onAnswer={onAnswer} />)
  expect(screen.getByText('In KP Rück: Gleiche Adresse, 222 m neben unserem Pin')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

it('gives a name that only looks like a member no «da»', () => {
  list({ details: { ...details, people: [{ name: 'Muster Anna', personnel_id: null, ref: 'k1' }] } })
  expect(screen.getByText(/nur der Name bekannt/)).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})
