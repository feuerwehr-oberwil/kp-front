// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { Overlay } from '../lib/overlays'
import { SpokenWarning } from './SpokenWarning'

describe('SpokenWarning', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('stands empty before its word, and keeps the word while a save is retried', () => {
    const { rerender } = render(<SpokenWarning word="Offline" />)
    const region = screen.getByRole('status')
    expect(region.textContent).toBe('') // a region that arrives with its text is not read out
    rerender(<SpokenWarning word={null} />) // a save that starts at once does not swallow the word
    act(() => { vi.runAllTimers() })
    expect(region.textContent).toBe('Offline')
    for (const [word, said] of [[null, 'Offline'], ['Offline', 'Offline'], ['', '']] as const) {
      rerender(<SpokenWarning word={word} />)
      expect(screen.getByRole('status')).toBe(region)
      expect(region.textContent).toBe(said)
    }
  })

  it('is heard while a sheet is open', () => {
    render(<div><SpokenWarning word="Offline" /><p>board</p><Overlay open onClose={() => {}} className="ui-dialog" ariaLabel="Druck"><button type="button">OK</button></Overlay></div>)
    act(() => { vi.runAllTimers() })
    expect(screen.getByText('board').closest('[aria-hidden=true]')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('Offline') // getByRole skips what is hidden
  })
})
