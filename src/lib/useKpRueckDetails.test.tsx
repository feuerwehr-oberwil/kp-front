// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { answerKpRueck, getKpRueckDetails, type KpRueckDetails, type KpRueckLink } from './incidents'
import type { AttendanceState, Person } from '../types'
import { assignedNotHere, useKpRueckDetails } from './useKpRueckDetails'

vi.mock('./incidents', () => ({ getKpRueckDetails: vi.fn(), answerKpRueck: vi.fn(async () => undefined), takeKpRueckPhoto: vi.fn() }))
const read = vi.mocked(getKpRueckDetails)
const link = (): KpRueckLink => ({ status: 'linked', number: 14, as_of: null, silent: false, report_open: null })
const details = (vehicle: string): KpRueckDetails => (
  { people: [], vehicles: [vehicle], photos: [], contact: null, contact_from_rueck_at: null, address: { address: 'Poststrasse 6', ask: true, at: null, moved_m: null, rev: vehicle } })

beforeEach(() => { read.mockResolvedValue(details('TLF')) })
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('reads again with a new state of the link, and keeps the last one while offline', async () => {
  const { result, rerender } = renderHook((l: KpRueckLink) => useKpRueckDetails({ id: 'i1', link: l, enabled: true }), { initialProps: link() })
  await waitFor(() => expect(result.current.details?.vehicles).toEqual(['TLF']))
  read.mockRejectedValueOnce(new Error('offline'))
  rerender(link())
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  expect(result.current.details?.vehicles).toEqual(['TLF'])
})

it('reads the state again after a refused answer, and says that it was refused', async () => {
  const { result } = renderHook(() => useKpRueckDetails({ id: 'i1', link: STEADY, enabled: true }))
  await waitFor(() => expect(result.current.details).not.toBeNull())
  vi.mocked(answerKpRueck).mockRejectedValueOnce(new Error('409'))
  read.mockResolvedValue(details('DLK'))
  await act(() => expect(result.current.answer('address', true)).rejects.toThrow('409'))
  expect(answerKpRueck).toHaveBeenCalledWith('i1', { field: 'address', rev: 'TLF', take: true })
  expect(result.current.details?.vehicles).toEqual(['DLK'])
})
const STEADY = link()

it('asks for nothing in a session that does not write the record', () => {
  const { result } = renderHook(() => useKpRueckDetails({ id: 'i1', link: STEADY, enabled: false }))
  expect(read).not.toHaveBeenCalled()
  expect(result.current.details).toBeNull()
})

it('takes nobody off the list by name: a member by the id, a Gast once per name', () => {
  const anna = { id: 'p1', displayName: 'Muster Anna' } as Person
  const assigned = [
    { name: 'A. Muster', personnel_id: 'p1' }, { name: 'Muster Anna', personnel_id: null },
    { name: 'Neu Nora', personnel_id: null }, { name: 'Neu Nora', personnel_id: null },
  ]
  const here = (...names: [string, string][]) =>
    Object.fromEntries(names.map(([id, displayNameSnapshot]) => [id, { status: 'present', displayNameSnapshot }])) as AttendanceState
  const names = (attendance: AttendanceState) => assignedNotHere(assigned, [anna], attendance).map((one) => [one.name, one.nameOfMember])
  expect(names(here(['gast-1', 'Neu Nora']))).toEqual([['Muster Anna', false], ['Muster Anna', true], ['Neu Nora', false]])
  expect(names(here(['p1', 'Muster Anna']))).toEqual([['Muster Anna', true], ['Neu Nora', false], ['Neu Nora', false]])
})
