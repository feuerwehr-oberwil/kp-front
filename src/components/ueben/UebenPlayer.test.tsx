// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { UebenPlayer } from './UebenPlayer'

// One clip per chapter exercises the same boundary as «Weiter» in both catalogues.
async function openPlayer(autoAdvance = true) {
  const chapters = ['Karte', 'Trupps', 'Rapport'].map((title, i) => ({
    title, n: i + 1, clips: [{ id: title, title, n: 1, video: `${title}.mp4`, dur: 20, steps: [5] }],
  }))
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ chapters })))
  const { container } = render(<UebenPlayer base="/front" start="Karte" autoAdvance={autoAdvance} />)
  await screen.findByRole('heading', { name: /1\.1.*Karte/ })
  vi.useFakeTimers()
  const video = container.querySelector('video')
  if (!video) throw new Error('Missing player')
  return video
}

function tick(seconds: number) {
  for (let i = 0; i < seconds; i++) act(() => vi.advanceTimersByTime(1000))
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('waits for the end, then continues after five seconds on the same video element and stops at the last clip', async () => {
  const video = await openPlayer()
  fireEvent.timeUpdate(video, { target: { currentTime: 19 } })
  tick(5)
  expect(video.src).toMatch(/Karte\.mp4$/)
  fireEvent.ended(video)
  expect(screen.getByRole('timer').textContent).toBe('Weiter in 5 s')
  tick(4)
  act(() => vi.advanceTimersByTime(999))
  expect(screen.getByText('Weiter in 1 s')).toBeTruthy()
  expect(video.src).toMatch(/Karte\.mp4$/)
  act(() => vi.advanceTimersByTime(1))
  expect(video.src).toMatch(/Trupps\.mp4$/)
  expect(video.autoplay).toBe(true)
  fireEvent.ended(video)
  fireEvent.click(screen.getByRole('button', { name: /Jetzt weiter/ }))
  expect(video.src).toMatch(/Rapport\.mp4$/)
  fireEvent.ended(video)
  expect(screen.queryByText(/Weiter in/)).toBeNull()
  tick(5)
  expect(video.src).toMatch(/Rapport\.mp4$/)
})

it('cancels a pending advance on dismissal, replay or a manual clip change', async () => {
  const video = await openPlayer()
  fireEvent.ended(video)
  fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }))
  tick(5)
  expect(video.src).toMatch(/Karte\.mp4$/)
  fireEvent.ended(video)
  fireEvent.play(video)
  tick(5)
  expect(video.src).toMatch(/Karte\.mp4$/)
  fireEvent.ended(video)
  fireEvent.click(screen.getByRole('button', { name: /Weiter: 2\.1/ }))
  tick(5)
  expect(screen.getByRole('heading', { name: /2\.1.*Trupps/ })).toBeTruthy()
})

it('keeps the embedded player manual', async () => {
  const video = await openPlayer(false)
  fireEvent.ended(video)
  expect(screen.queryByText(/Weiter in/)).toBeNull()
  tick(5)
  expect(video.src).toMatch(/Karte\.mp4$/)
})
