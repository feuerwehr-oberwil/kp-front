// @vitest-environment jsdom
// What «OK» commits on a date-time field (sweep 25.11.2026): a value the picker did not change is
// no change. It used to commit the wheels' minute, which cut the seconds (09:00:37 → 09:00:00)
// and, on the QR poster, wrote «Zeiten von … korrigiert (QR)» for a time nobody corrected.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stubMatchMedia } from '../test/dom.test-utils'
import { appConfig } from '../config/appConfig'
import { DateTimeField } from './TimeField'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
beforeEach(() => {
  Element.prototype.scrollTo ??= () => {}
  stubMatchMedia((q) => q.includes('coarse'))
})

const recorded = new Date(2026, 10, 12, 9, 0, 37).toISOString() // 09:00:37

function openField() {
  const onCommit = vi.fn()
  render(<DateTimeField value={recorded} days={[new Date(2026, 10, 12)]} ariaLabel="Einsatzende" onCommit={onCommit} />)
  fireEvent.click(screen.getByRole('button', { name: 'Einsatzende' }))
  return onCommit
}

it('an unchanged «OK» keeps the stored value, seconds and all, and reports no change', () => {
  const onCommit = openField()
  fireEvent.click(screen.getByRole('button', { name: appConfig.copy.wheel.ok }))
  expect(onCommit).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: appConfig.copy.wheel.ok })).toBeNull()
})

it('a changed minute still commits', () => {
  const onCommit = openField()
  const minute = screen.getByRole('listbox', { name: appConfig.copy.wheel.minute })
  fireEvent.click(within(minute).getAllByRole('option', { name: '10' })[0])
  fireEvent.click(screen.getByRole('button', { name: appConfig.copy.wheel.ok }))
  expect(onCommit).toHaveBeenCalledWith(new Date(2026, 10, 12, 9, 10).toISOString())
})

// WCAG 2.4.3: Escape takes the picker off the screen, and the focus was on <body> after it – the
// next Tab started at the top of the Rapport instead of at the field.
it('Escape gives the focus back to the field it was opened from', () => {
  stubMatchMedia(() => false) // a keyboard, not a finger: the picker opens on its text field
  openField()
  const typed = screen.getAllByRole('textbox')[0]
  typed.focus()
  fireEvent.keyDown(typed, { key: 'Escape' })
  expect(screen.queryByRole('button', { name: appConfig.copy.wheel.ok })).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Einsatzende' }))
})
