// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppLockRow } from './AppLockRow'

const phone = vi.hoisted(() => ({
  state: vi.fn(async () => ({ can: true, on: false, kind: 'face' })),
  set: vi.fn(async ({ on }: { on: boolean }) => ({ on })),
}))
vi.mock('../../lib/native/features', () => ({ has: () => true, AppLock: phone }))
afterEach(() => { cleanup(); vi.clearAllMocks() })
const show = async () => { await act(async () => { render(<AppLockRow />) }) }
const pressed = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed') === 'true'

it('names what the phone has, and stays off when its person refuses the question', async () => {
  await show()
  expect(screen.getByText('Mit Face ID öffnen')).toBeTruthy()
  phone.set.mockResolvedValueOnce({ on: false })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'An' })) })
  expect(pressed('Aus')).toBe(true)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'An' })) })
  expect(pressed('An')).toBe(true)
})

it('is absent on a phone without a code', async () => {
  phone.state.mockResolvedValueOnce({ can: false, on: false, kind: 'code' })
  await show()
  expect(document.querySelector('.set-row')).toBeNull()
})
