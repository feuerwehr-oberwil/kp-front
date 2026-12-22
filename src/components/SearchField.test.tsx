// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { SearchField } from './SearchField'

afterEach(cleanup)

// design pass A1 (18.11.2026): a query is not prose – and a field whose Enter commits a name says so
describe('SearchField keyboard defaults', () => {
  it('switches autocorrect, spell check and capitals off and labels the return key «search»', () => {
    render(<SearchField value="" onChange={() => {}} aria-label="Suchen" />)
    const input = screen.getByLabelText('Suchen')
    expect(input.getAttribute('autocorrect')).toBe('off')
    expect(input.getAttribute('spellcheck')).toBe('false')
    expect(input.getAttribute('autocapitalize')).toBe('none')
    expect(input.getAttribute('enterkeyhint')).toBe('search')
  })

  it('lets a caller override them (the Gast door)', () => {
    render(<SearchField value="" onChange={() => {}} aria-label="Person" enterKeyHint="done" autoCapitalize="words" />)
    const input = screen.getByLabelText('Person')
    expect(input.getAttribute('enterkeyhint')).toBe('done')
    expect(input.getAttribute('autocapitalize')).toBe('words')
  })
})

/** a search in a container that closes on the Esc reaching it (a sheet, the Verlauf drawer) */
function InSheet({ start, noClear, onSheetEsc }: { start: string; noClear?: boolean; onSheetEsc: () => void }) {
  const [q, setQ] = useState(start)
  return (
    <div onKeyDown={(e) => { if (e.key === 'Escape') onSheetEsc() }}>
      <SearchField value={q} onChange={setQ} noClear={noClear} aria-label="Suchen" />
    </div>
  )
}

// UX pattern sweep 29.11.2026: the Verlauf's two-step Esc, in every search
describe('SearchField Escape', () => {
  it('with text: empties the field and goes no further', () => {
    const onSheetEsc = vi.fn()
    render(<InSheet start="Brand" onSheetEsc={onSheetEsc} />)
    const input = screen.getByLabelText('Suchen') as HTMLInputElement
    input.focus()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(input)
    expect(onSheetEsc).not.toHaveBeenCalled()
  })

  it('on an empty field: leaves it and lets the key close what is around it', () => {
    const onSheetEsc = vi.fn()
    render(<InSheet start="" onSheetEsc={onSheetEsc} />)
    const input = screen.getByLabelText('Suchen')
    input.focus()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(document.activeElement).not.toBe(input)
    expect(onSheetEsc).toHaveBeenCalledOnce()
  })

  it('a noClear search (its close ✕ beside it) closes on Esc and keeps the query', () => {
    const onSheetEsc = vi.fn()
    render(<InSheet start="Brand" noClear onSheetEsc={onSheetEsc} />)
    const input = screen.getByLabelText('Suchen') as HTMLInputElement
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('Brand')
    expect(onSheetEsc).toHaveBeenCalledOnce()
  })

  it('a caller that takes Escape itself keeps it', () => {
    const onChange = vi.fn()
    render(<SearchField value="Brand" onChange={onChange} aria-label="Suchen" onKeyDown={(e) => { if (e.key === 'Escape') e.preventDefault() }} />)
    fireEvent.keyDown(screen.getByLabelText('Suchen'), { key: 'Escape' })
    expect(onChange).not.toHaveBeenCalled()
  })
})
