// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { AnwesenheitView } from './AnwesenheitView'
import { appConfig } from '../config/appConfig'
import { WIDE_QUERY } from '../lib/breakpoints'
import { closePresence, openPresence } from '../lib/attendanceIntervals'
import { stubMatchMedia } from '../test/dom.test-utils'
import type { AttendanceState, Person } from '../types'

const A = appConfig.copy.anwesenheit
const T0 = '2026-12-25T08:00:00.000Z'
const person = (id: string, displayName: string): Person => ({ id, displayName, active: true, updatedAt: 't' })
const people = [person('d', 'Dietrich Eva'), person('a', 'Amrein Beat'), person('c', 'Christen Uli'), person('b', 'Bieri Anna')]

/** the workspace in miniature: `undo` puts the attendance back as it was before the last tap */
let undo: () => void
function Host() {
  const [attendance, setAttendance] = useState<AttendanceState>({ a: openPresence(undefined, T0, 'Amrein Beat') })
  const write = (f: (cur: AttendanceState) => AttendanceState) => {
    undo = () => setAttendance(attendance)
    setAttendance(f)
  }
  return (
    <AnwesenheitView people={people} attendance={attendance} canEdit loading={false} error={false}
      blockedIds={new Set()} truppOfPerson={new Map()} onJumpToTrupp={() => {}} onReload={() => {}}
      onMarkPresent={(p) => write((cur) => ({ ...cur, [p.id]: openPresence(cur[p.id], T0, p.displayName) }))}
      onMarkLeft={(p) => write((cur) => ({ ...cur, [p.id]: closePresence(cur[p.id], T0, p.displayName) }))}
      onClear={(p) => write((cur) => { const next = { ...cur }; delete next[p.id]; return next })} />
  )
}
const row = (name: string) => screen.getByRole('button', { name: new RegExp(`${name}$`) })
/** the names in a state's group, in document order */
const group = (state: string) => {
  const section = screen.getByRole('region', { name: new RegExp(`^${state} \\d`) })
  return [...section.querySelectorAll('[data-person] button')].map((el) => el.textContent?.replace(/^.*: /, ''))
}

describe('the crew list on a wide screen', () => {
  beforeEach(() => { vi.useFakeTimers(); stubMatchMedia((q) => q === WIDE_QUERY) })
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

  it('stands in groups, each A–Z; «gegangen» has one only once somebody has gone', () => {
    render(<Host />)
    const heads = () => screen.getAllByRole('region').map((el) => el.querySelector('h3 > span')?.textContent)
    expect(heads()).toEqual([`${A.statusPresent} 1`, `${A.statusFrei} 3`])
    expect(group(A.statusFrei)).toEqual(['Bieri Anna', 'Christen Uli', 'Dietrich Eva'])
    fireEvent.click(row('Bieri Anna'))
    fireEvent.click(row('Bieri Anna'))
    expect(heads()).toEqual([`${A.statusPresent} 1`, `${A.statusFrei} 2`, `${A.statusLeft} 1`])
  })

  it('a tap moves the person: the row keeps the focus, the heading names who came, undo moves back', () => {
    render(<Host />)
    row('Bieri Anna').focus()
    fireEvent.click(row('Bieri Anna'))
    expect(group(A.statusFrei)).toEqual(['Christen Uli', 'Dietrich Eva'])
    expect(document.activeElement).toBe(row('Bieri Anna'))
    const came = (state: string) => within(screen.getByRole('region', { name: new RegExp(`^${state} \\d`) })).getByRole('status').textContent
    expect(came(A.statusPresent)).toBe('Bieri Anna')
    act(() => undo())
    expect(group(A.statusFrei)).toHaveLength(3)
    expect(came(A.statusFrei)).toBe('Bieri Anna')
    act(() => { vi.advanceTimersByTime(5000) })
    expect(came(A.statusFrei)).toBe('')
  })

  it('a tap out of a search hands the emptied field back, as in the one list', () => {
    render(<Host />)
    const search = screen.getByPlaceholderText(A.searchPlaceholder)
    fireEvent.change(search, { target: { value: 'Bieri' } })
    row('Bieri Anna').focus()
    fireEvent.click(row('Bieri Anna'))
    expect(document.activeElement).toBe(search)
    expect((search as HTMLInputElement).value).toBe('')
  })

  it('a tap that filters its row away takes no focus later, when another device brings the person back', () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: A.onlyPresent }))
    row('Amrein Beat').focus()
    fireEvent.click(row('Amrein Beat'))
    expect(screen.queryByRole('button', { name: /Amrein Beat$/ })).toBeNull()
    const search = screen.getByPlaceholderText(A.searchPlaceholder)
    search.focus()
    act(() => undo())
    expect(row('Amrein Beat')).toBeTruthy()
    expect(document.activeElement).toBe(search)
  })

  it('the search changes between head and row with its text, focus and caret', () => {
    render(<Host />)
    const field = () => screen.getByPlaceholderText<HTMLInputElement>(A.searchPlaceholder)
    expect(field().closest('header')).not.toBeNull()
    fireEvent.change(field(), { target: { value: 'Bieri' } })
    field().focus()
    field().setSelectionRange(1, 3)
    stubMatchMedia(() => false)
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(field().closest('header')).toBeNull()
    expect(document.activeElement).toBe(field())
    expect([field().value, field().selectionStart, field().selectionEnd]).toEqual(['Bieri', 1, 3])
  })
})
