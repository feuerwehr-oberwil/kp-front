// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { ClearableInput } from './ClearableInput'
import { appConfig } from '../config/appConfig'

afterEach(cleanup)

/** a field that commits when it is left, as the map panels' are */
function Field({ start, onCommit }: { start: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(start)
  return <ClearableInput aria-label="Text" value={v} onChange={setV} onCommit={onCommit} />
}

const clearX = () => screen.queryByRole('button', { name: appConfig.copy.clear })

// UX pattern sweep 29.11.2026: a ✕ empties a field and commits like leaving it would – once
describe('ClearableInput – the ✕ of a field that commits when it is left', () => {
  it('stands only while the field holds text', () => {
    render(<Field start="" onCommit={vi.fn()} />)
    expect(clearX()).toBeNull()
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Sektor' } })
    expect(clearX()).toBeTruthy()
  })

  it('pressed beside an unfocused field, empties it and commits the empty value at once', () => {
    const onCommit = vi.fn()
    render(<Field start="Sektor" onCommit={onCommit} />)
    fireEvent.click(clearX()!)
    expect((screen.getByLabelText('Text') as HTMLInputElement).value).toBe('')
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('')
  })

  it('inside the focused field, only empties it – leaving the field is the one commit', () => {
    const onCommit = vi.fn()
    render(<Field start="Sektor" onCommit={onCommit} />)
    const input = screen.getByLabelText('Text')
    input.focus()
    fireEvent.click(clearX()!)
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'Rettung' } })
    fireEvent.blur(input)
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('Rettung')
  })

  it('wears THE typed field unless the caller names the field\'s own class', () => {
    render(<><ClearableInput aria-label="A" value="" onChange={vi.fn()} /><ClearableInput aria-label="B" className="de-input" value="" onChange={vi.fn()} /></>)
    expect(screen.getByLabelText('A').className).toBe('ci-input ip-input')
    expect(screen.getByLabelText('B').className).toBe('ci-input de-input')
  })
})
