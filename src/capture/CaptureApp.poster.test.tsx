// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import CaptureApp from './CaptureApp'
import { captureApi } from '../lib/captureClient'
import { appConfig } from '../config/appConfig'

// The empty crew poster (owner's mock pick kpf-04 C, 13.12.2026): it says that the list re-reads
// by itself, when it last read, and offers the same read by hand.
describe('CaptureApp · the empty poster', () => {
  const C = appConfig.copy.capture
  beforeEach(() => {
    window.history.pushState({}, '', '/e/posterTesttoken01')
    vi.spyOn(captureApi, 'incidents').mockResolvedValue([])
    vi.spyOn(captureApi, 'roster').mockResolvedValue([])
    vi.spyOn(captureApi, 'config').mockResolvedValue({})
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.history.pushState({}, '', '/')
  })

  it('says it refreshes itself, when it last checked, and «Jetzt prüfen» reads the list again', async () => {
    render(<CaptureApp />)
    await screen.findByText(C.listLive)
    expect(screen.getByText(/^Zuletzt geprüft \d\d:\d\d Uhr$/)).toBeTruthy()
    const reads = vi.mocked(captureApi.incidents).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: C.listCheckNow }))
    await waitFor(() => expect(vi.mocked(captureApi.incidents).mock.calls.length).toBe(reads + 1))
    await screen.findByRole('button', { name: C.listCheckNow }) // back from «Wird geprüft …»
  })

  it('a tap while a poll reads stays «Wird geprüft …» until that read is back', async () => {
    let answer: (list: []) => void = () => {}
    vi.mocked(captureApi.incidents)
      .mockResolvedValueOnce([]) // the page's first load
      .mockImplementationOnce(() => new Promise((done) => { answer = done })) // the poll's first round
    render(<CaptureApp />)
    await screen.findByText(C.listLive)
    await waitFor(() => expect(vi.mocked(captureApi.incidents).mock.calls.length).toBe(2))
    fireEvent.click(screen.getByRole('button', { name: C.listCheckNow }))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByRole('button', { name: C.listChecking })).toBeTruthy()
    answer([])
    await screen.findByRole('button', { name: C.listCheckNow })
  })

  it('a failed tap says so; the time stays the last good read', async () => {
    render(<CaptureApp />)
    await screen.findByText(C.listLive)
    await waitFor(() => expect(vi.mocked(captureApi.incidents).mock.calls.length).toBe(2))
    const shown = screen.getByText(/^Zuletzt geprüft/).textContent
    vi.mocked(captureApi.incidents).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.click(screen.getByRole('button', { name: C.listCheckNow }))
    expect(await screen.findByText(C.listCheckFailed)).toBeTruthy()
    expect(screen.getByText(/^Zuletzt geprüft/).textContent).toBe(shown)
  })
})
