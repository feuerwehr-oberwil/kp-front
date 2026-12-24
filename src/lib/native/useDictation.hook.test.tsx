// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDictation } from './useDictation'

type Heard = { text: string; final: boolean; problem?: string }
const phone = vi.hoisted(() => ({
  hear: undefined as ((o: Heard) => void) | undefined,
  dictate: vi.fn(() => Promise.resolve()), toast: vi.fn(),
}))
vi.mock('./features', () => ({
  canDictate: () => true,
  Capture: {
    dictate: phone.dictate,
    addListener: (_: 'heard', hear: (o: Heard) => void) => { phone.hear = hear; return Promise.resolve({ remove: () => { if (phone.hear === hear) phone.hear = undefined; return Promise.resolve() } }) },
  },
}))
vi.mock('../ui', () => ({ toast: phone.toast }))

function Sheet({ start = '' }) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState(start)
  const [caret, setCaret] = useState(start.length)
  const { on, toggle } = useDictation({ field, words: () => [], text, caret, onText: (next, at) => { setText(next); setCaret(at) } })
  return (
    <>
      <textarea ref={field} value={text} onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionEnd) }} onSelect={(e) => setCaret(e.currentTarget.selectionEnd)} />
      <button onClick={toggle}>{on ? 'stop' : 'speak'}</button>
    </>
  )
}
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox')
const hear = (o: Heard) => act(async () => phone.hear?.(o))
const tap = () => act(async () => { fireEvent.click(screen.getByRole('button')) })

beforeEach(() => { phone.dictate.mockClear(); phone.toast.mockClear() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('useDictation', () => {
  it('keeps the words that come after the tap that ended it', async () => {
    render(<Sheet />)
    await tap()
    await tap()
    await hear({ text: 'Brand im Dachstock', final: true })
    expect(field().value).toBe('Brand im Dachstock')
    expect(phone.toast).not.toHaveBeenCalled()
  })

  it('puts the focus and the words into its field, at the caret, and leaves the rest', async () => {
    render(<Sheet start="Rauch gemeldet" />)
    field().setSelectionRange(5, 5)
    fireEvent.select(field())
    act(() => field().blur())
    expect(document.activeElement).toBe(document.body)
    await tap()
    expect(document.activeElement).toBe(field())
    await hear({ text: 'im Keller', final: false })
    expect(field().value).toBe('Rauch im Keller gemeldet')
    expect(field().selectionStart).toBe(15)
    await hear({ text: 'im Keller dicht', final: false })
    expect(field().value).toBe('Rauch im Keller dicht gemeldet')
  })

  it('says it when nothing was understood, also when the phone never answers', async () => {
    render(<Sheet />)
    await tap()
    await tap()
    await hear({ text: '', final: true })
    expect(phone.toast).toHaveBeenCalledTimes(1)
    await tap()
    vi.useFakeTimers()
    act(() => { fireEvent.click(screen.getByRole('button')) })
    act(() => { vi.advanceTimersByTime(5000) })
    expect(phone.toast).toHaveBeenCalledTimes(2)
  })

  it('says why it ended by itself', async () => {
    render(<Sheet />)
    await tap()
    await hear({ text: '', final: true, problem: 'Deutsch fehlt' })
    expect(phone.toast).toHaveBeenCalledWith('Deutsch fehlt', expect.anything())
    expect(screen.getByRole('button').textContent).toBe('speak')
  })

  it('starts again when tapped while the last words are on their way', async () => {
    render(<Sheet />)
    await tap()
    await tap()
    await tap()
    await hear({ text: 'Brand', final: true })
    expect(phone.dictate).toHaveBeenLastCalledWith({ action: 'start', words: [] })
    await hear({ text: 'gelöscht', final: false })
    expect(field().value).toBe('Brand gelöscht')
  })

  it('leaves the text alone once the person types', async () => {
    render(<Sheet />)
    await tap()
    await hear({ text: 'Brand', final: false })
    fireEvent.change(field(), { target: { value: 'Brand!' } })
    await hear({ text: 'Brand im', final: false })
    expect(field().value).toBe('Brand!')
    expect(phone.dictate).toHaveBeenLastCalledWith({ action: 'stop' })
  })
})
