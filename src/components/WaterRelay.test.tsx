// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AddRelayButton } from './WaterRelay'

it('disables adding a relay after the offline event and enables it again after the online event', () => {
  const add = vi.fn()
  const view = render(<AddRelayButton onClick={add} />)
  act(() => { window.dispatchEvent(new Event('offline')) })
  fireEvent.click(screen.getByRole('button', { name: 'Wassertransport nur mit Netz' }))
  expect(add).not.toHaveBeenCalled()
  act(() => { window.dispatchEvent(new Event('online')) })
  fireEvent.click(screen.getByRole('button', { name: 'Wassertransport berechnen' }))
  expect(add).toHaveBeenCalledOnce()
  view.unmount()
})
