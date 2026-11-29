// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useFieldDraft } from './useFieldDraft'

afterEach(cleanup)

function Field({ saved, write }: { saved: string; write: (v: string) => void }) {
  const f = useFieldDraft(saved, write)
  return <input aria-label="f" value={f.value} onChange={(e) => f.change(e.target.value)} onBlur={f.commit} />
}
const field = () => screen.getByLabelText('f') as HTMLInputElement

describe('useFieldDraft', () => {
  // a swipe down / a tap on the map unmounts the field with no blur (UX pattern sweep 29.11.2026)
  it('writes what was typed when the field goes without a blur', () => {
    const write = vi.fn()
    const { unmount } = render(<Field saved="" write={write} />)
    fireEvent.change(field(), { target: { value: 'Fahrer TLF' } })
    unmount()
    expect(write).toHaveBeenCalledExactlyOnceWith('Fahrer TLF')
  })

  it('writes once for a blur and the unmount after it', () => {
    const write = vi.fn()
    const { unmount } = render(<Field saved="" write={write} />)
    fireEvent.change(field(), { target: { value: 'Fahrer TLF' } })
    fireEvent.blur(field())
    unmount()
    expect(write).toHaveBeenCalledExactlyOnceWith('Fahrer TLF')
  })

  // block 32: another device's note shows, and a focus + blur here writes nothing back over it
  it('follows the synced value while untouched, and writes nothing on a bare blur', () => {
    const write = vi.fn()
    const { rerender, unmount } = render(<Field saved="alt" write={write} />)
    rerender(<Field saved="neu von Gerät B" write={write} />)
    expect(field().value).toBe('neu von Gerät B')
    fireEvent.focus(field())
    fireEvent.blur(field())
    unmount()
    expect(write).not.toHaveBeenCalled()
  })

  it('writes nothing when the text is back to the saved value', () => {
    const write = vi.fn()
    render(<Field saved="Fahrer" write={write} />)
    fireEvent.change(field(), { target: { value: 'Fahrer TLF' } })
    fireEvent.change(field(), { target: { value: 'Fahrer' } })
    fireEvent.blur(field())
    expect(write).not.toHaveBeenCalled()
  })

  it('keeps the typed text over a synced change while typing, and the written text until the save lands', () => {
    const write = vi.fn()
    const { rerender } = render(<Field saved="" write={write} />)
    fireEvent.change(field(), { target: { value: 'Zug 2' } })
    rerender(<Field saved="von B" write={write} />)
    expect(field().value).toBe('Zug 2')
    fireEvent.blur(field())
    // the write answers later: no flash of the old value meanwhile
    expect(field().value).toBe('Zug 2')
    rerender(<Field saved="Zug 2" write={write} />)
    expect(field().value).toBe('Zug 2')
  })

  // Sol review r1: edit A → B, the write lands, ↶ takes it back to A – the field shows A
  it('follows the synced value again once the write landed', () => {
    const write = vi.fn()
    const { rerender } = render(<Field saved="A" write={write} />)
    fireEvent.change(field(), { target: { value: 'B' } })
    fireEvent.blur(field())
    rerender(<Field saved="B" write={write} />)
    rerender(<Field saved="A" write={write} />)
    expect(field().value).toBe('A')
  })

  // lead's Sol check (#906, item 7): A → B → A here while another device wrote C – no write over C
  it('writes nothing for an edit typed back to where it began', () => {
    const write = vi.fn()
    const { rerender } = render(<Field saved="A" write={write} />)
    fireEvent.change(field(), { target: { value: 'B' } })
    rerender(<Field saved="C" write={write} />)
    fireEvent.change(field(), { target: { value: 'A' } })
    fireEvent.blur(field())
    expect(write).not.toHaveBeenCalled()
  })
})
