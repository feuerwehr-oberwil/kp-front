// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DueTruppRows } from './DueTrupps'
import { aktivTrupp, iso } from './AtemschutzView.setup'

afterEach(() => { vi.useRealTimers() })

it('holds the row until 4 s after the Kontakt is written, however long the question stands', async () => {
  vi.useFakeTimers()
  let answer = (_written: boolean) => {}
  const t = { ...aktivTrupp(), lastContactTime: iso(7 * 60_000) }
  const rows = (due: typeof t[]) => (
    <DueTruppRows due={due} trupps={[t]} alarmOf={() => ({ sev: 2, reason: 'contact', line: null })} colors={{}}
      onContact={() => new Promise((r) => { answer = r })} />
  )
  const { rerender } = render(rows([t]))
  fireEvent.click(screen.getByRole('button'))
  act(() => { vi.advanceTimersByTime(6000) })
  expect(screen.getByRole<HTMLButtonElement>('button').disabled).toBe(true)
  await act(async () => { answer(true) })
  rerender(rows([]))
  act(() => { vi.advanceTimersByTime(3900) })
  expect(screen.queryByRole('button')).not.toBeNull()
  act(() => { vi.advanceTimersByTime(200) })
  expect(screen.queryByRole('button')).toBeNull()
})
