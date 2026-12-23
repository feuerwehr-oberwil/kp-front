// @vitest-environment jsdom
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmButton, ConfirmPrompt } from './ui'

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('ConfirmPrompt — the armed half shared by ConfirmButton and the Links ⋮ menu', () => {
  it('reverts by itself after 8 s, and a parent re-render does not restart the clock', () => {
    vi.useFakeTimers()
    const onCancel = vi.fn()
    const { rerender } = render(<ConfirmPrompt question="Feld löschen?" confirmLabel="Löschen" onConfirm={vi.fn()} onCancel={onCancel} />)
    act(() => { vi.advanceTimersByTime(5000) })
    rerender(<ConfirmPrompt question="Feld löschen?" confirmLabel="Löschen" onConfirm={vi.fn()} onCancel={onCancel} />)
    act(() => { vi.advanceTimersByTime(3000) })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('confirms only on the explicit answer', () => {
    const onConfirm = vi.fn()
    render(<ConfirmPrompt question="Feld löschen?" confirmLabel="Löschen" danger onConfirm={onConfirm} onCancel={vi.fn()} />)
    expect(onConfirm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})

describe('ConfirmButton – the answer carries the name of what was tapped, never «Ja, …»', () => {
  const answers = (el: React.ReactElement) => {
    render(el)
    fireEvent.click(screen.getByRole('button'))
    return screen.getAllByRole('button').map((b) => b.textContent)
  }

  it('says the words of a text trigger', () => {
    expect(answers(<ConfirmButton label="Aufheben" question="Verbindung aufheben?" onConfirm={vi.fn()} />))
      .toEqual(['Aufheben', 'Abbrechen'])
  })

  it('says the name of an icon trigger, or the shorter word it was given', () => {
    expect(answers(<ConfirmButton label={<i />} ariaLabel="Feld entfernen" question="Feld entfernen?" onConfirm={vi.fn()} />))
      .toEqual(['Feld entfernen', 'Abbrechen'])
    cleanup()
    expect(answers(<ConfirmButton label={<i />} ariaLabel="Polizei löschen" confirmLabel="Löschen" question="Polizei löschen?" onConfirm={vi.fn()} />))
      .toEqual(['Löschen', 'Abbrechen'])
  })
})
