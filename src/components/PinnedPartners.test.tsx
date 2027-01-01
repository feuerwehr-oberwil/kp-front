// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PinnedPartners } from './PinnedPartners'

afterEach(cleanup)

const polizei = { org: 'Polizei', calledAt: new Date(2027, 0, 1, 22, 51).toISOString() }
const now = new Date(2027, 0, 1, 23, 0).getTime()

it('fills «Vor Ort» with one tap on the row', () => {
  const onTimes = vi.fn()
  render(<PinnedPartners partners={[polizei]} now={now} onTimes={onTimes} />)
  expect(screen.getByText('Aufgeboten · noch keine Meldung')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Polizei: Vor Ort' }))
  expect(onTimes).toHaveBeenCalledExactlyOnceWith('Polizei', { onSiteAt: expect.any(String) })
})

it('calls an organisation off from its sheet', () => {
  const onTimes = vi.fn()
  render(<PinnedPartners partners={[polizei]} now={now} onTimes={onTimes} />)
  fireEvent.click(screen.getByRole('button', { name: 'Polizei' }))
  fireEvent.click(screen.getByRole('button', { name: 'Abbestellt' }))
  expect(onTimes).toHaveBeenCalledExactlyOnceWith('Polizei', { calledOffAt: expect.any(String) })
})

it('only informs without the right to write', () => {
  render(<PinnedPartners partners={[polizei]} now={now} />)
  expect(screen.queryByRole('button')).toBeNull()
})
