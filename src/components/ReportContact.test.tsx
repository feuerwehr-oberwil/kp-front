// @vitest-environment jsdom
//
// A person on the Rapport whose number is missing (ReportPreflight · ContactRow): amber while the
// person still stands there, and one tap that says there is none.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('./KrokiFramingPanel', () => ({ KrokiFramingPanel: () => null }))

import { ReportPreflight } from './ReportPreflight'
import { appConfig } from '../config/appConfig'
import type { ReportMeta } from '../lib/workspace'

afterEach(cleanup)
const P = appConfig.copy.preflight
const INCIDENT = { id: 'i1', title: 'Zimmerbrand', started_at: '2027-01-01T02:31:00Z', closed_at: null } as unknown as React.ComponentProps<typeof ReportPreflight>['incident']
const mount = (reportMeta: ReportMeta) => {
  const onSaveMeta = vi.fn()
  render(<ReportPreflight incident={INCIDENT} reportMeta={reportMeta} events={[]} annotatedPlanCount={0} truppCount={0}
    attendanceCount={0} mittelCount={0} mapContentCount={0} onSaveMeta={onSaveMeta} />)
  return onSaveMeta
}
const tel = () => screen.getByRole<HTMLInputElement>('textbox', { name: P.kontaktpersonTelefon })

it('asks for the number of a named person, and one tap answers that there is none', () => {
  const saved = mount({ kontaktperson: 'Beispiel Urs, Hauswart' })
  expect(tel().placeholder).toBe(P.telMissing)
  fireEvent.click(screen.getByRole('button', { name: P.telNone }))
  expect((saved.mock.lastCall![0] as ReportMeta).kontaktpersonTelefon).toBe(P.telNone)
  expect(tel().value).toBe(P.telNone)
  // an answer, not a number: nothing to dial, nothing left to ask
  expect(screen.queryByRole('link', { name: P.kontaktpersonCall })).toBeNull()
  expect(screen.queryByRole('button', { name: P.telNone })).toBeNull()
})

it('asks nothing while nobody is named', () => {
  mount({})
  expect(tel().placeholder).toBe(P.kontaktpersonTelefonPlaceholder)
  expect(screen.queryByRole('button', { name: P.telNone })).toBeNull()
})

it('lets a number from another device in while «Keine Nummer» has the focus', () => {
  const at = (reportMeta: ReportMeta) => <ReportPreflight incident={INCIDENT} reportMeta={reportMeta} events={[]} annotatedPlanCount={0} truppCount={0}
    attendanceCount={0} mittelCount={0} mapContentCount={0} onSaveMeta={vi.fn()} />
  const { rerender } = render(at({ kontaktperson: 'Beispiel Urs' }))
  act(() => screen.getByRole('button', { name: P.telNone }).focus())
  rerender(at({ kontaktperson: 'Beispiel Urs', kontaktpersonTelefon: '061 555 01 42' }))
  expect(tel().value).toBe('061 555 01 42')
  expect(screen.queryByRole('button', { name: P.telNone })).toBeNull()
})
