// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AddRelayButton } from './WaterRelay'

it('disables adding a relay in flight mode and enables it again on reconnect', () => {
  const add = vi.fn()
  const view = render(<AddRelayButton onClick={add} />)
  fireEvent(window, new Event('offline'))
  fireEvent.click(screen.getByRole('button', { name: 'Wassertransport nur mit Netz' }))
  expect(add).not.toHaveBeenCalled()
  // a line that has its relay already opens it again
  view.rerender(<AddRelayButton saved onClick={add} />)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Wassertransport berechnen' }).disabled).toBe(false)
  view.rerender(<AddRelayButton onClick={add} />)
  fireEvent(window, new Event('online'))
  fireEvent.click(screen.getByRole('button', { name: 'Wassertransport berechnen' }))
  expect(add).toHaveBeenCalledOnce()
  view.unmount()
})
