// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const io = vi.hoisted(() => ({ ask: vi.fn(), take: vi.fn() }))
vi.mock('./station', async (orig) => ({ ...(await orig<typeof import('./station')>()), askStation: io.ask, takeStation: io.take }))

import { stationCopy as C } from '../config/copy/de/station'
import { StationDoor } from './StationDoor'

afterEach(cleanup)
const search = (address: string) => {
  fireEvent.click(screen.getByText(C.type))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: address } })
  fireEvent.click(screen.getByRole('button', { name: C.search }))
}

it('a search that takes long can be left, and its late answer changes nothing', async () => {
  let answer = (_: unknown) => {}
  io.ask.mockReturnValue(new Promise((r) => { answer = r }))
  render(<StationDoor />)
  search('front.example.ch')
  fireEvent.click(screen.getByRole('button', { name: C.back }))
  expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('front.example.ch')
  await act(async () => { answer({ ok: true, url: 'https://front.example.ch', name: 'Musterwil' }) })
  expect(screen.queryByText('Musterwil')).toBeNull()
})

it('«Verbinden» shows that it works, and takes one tap', async () => {
  io.ask.mockResolvedValue({ ok: true, url: 'https://front.example.ch', name: 'Musterwil' })
  io.take.mockReturnValue(new Promise(() => {}))
  render(<StationDoor />)
  search('front.example.ch')
  const connect = await screen.findByRole<HTMLButtonElement>('button', { name: C.connect })
  fireEvent.click(connect)
  expect(connect.getAttribute('aria-busy')).toBe('true')
  fireEvent.click(connect)
  expect(io.take).toHaveBeenCalledTimes(1)
})
