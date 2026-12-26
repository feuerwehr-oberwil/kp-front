// @vitest-environment jsdom
import { useRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { glideRow } from './rowGlide'
import { useOpenRows } from './useOpenRows'

const stop = vi.fn()
const visible = vi.hoisted(() => ({ now: true }))
vi.mock('./rowGlide', () => ({ isGliding: () => false, rowInView: () => visible.now, glideRow: vi.fn(() => { visible.now = true; return stop }), holdRow: (_port: unknown, _row: unknown, change: () => void) => change() }))

type Props = { sections: Record<string, string>; point?: { id: string; nonce: number } | null }
function Rows({ sections, point }: Props) {
  const port = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null)
  const { openRows, setRowOpen, touch } = useOpenRows({ enabled: true, port, list, point, placeOf: (id) => sections[id], inset: () => 0, foot: () => 0 })
  return <div ref={port} data-testid="port"><div ref={list} onClickCapture={touch}>{Object.keys(sections).map((id) => <button key={id} data-row={id}>{id}</button>)}</div>
    {Object.keys(sections).map((id) => <i key={id} onClick={() => setRowOpen(id, !openRows.has(id))}>toggle {id}</i>)}</div>
}
const moves = () => vi.mocked(glideRow).mock.calls.map(([m]) => [m.row.dataset.row, m.to])
const toggle = (id: string) => fireEvent.click(screen.getByText(`toggle ${id}`))

let resized = () => {}
vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb } observe() {} disconnect() {} })

beforeEach(() => { visible.now = true; vi.mocked(glideRow).mockClear(); stop.mockClear() })
afterEach(cleanup)

describe('useOpenRows', () => {
  it('shows a row from elsewhere once: an open one at the top, a closed one in the middle', () => {
    const sections = { a: 'in', b: 'in' }
    const { rerender } = render(<Rows sections={sections} />)
    toggle('a')
    rerender(<Rows sections={sections} point={{ id: 'a', nonce: 1 }} />)
    toggle('a')
    rerender(<Rows sections={sections} point={{ id: 'b', nonce: 2 }} />)
    expect(moves()).toEqual([['a', undefined], ['a', 'top'], ['a', undefined], ['b', 'middle']])
    // the movement before it lets go of the list first
    expect(stop).toHaveBeenCalled()
  })

  it('shows a row that comes into the list later, as soon as it is there', () => {
    const point = { id: 'b', nonce: 1 }
    const { rerender } = render(<Rows sections={{ a: 'in' }} point={point} />)
    expect(moves()).toEqual([])
    rerender(<Rows sections={{ a: 'in', b: 'in' }} point={point} />)
    expect(moves()).toEqual([['b', 'middle']])
  })

  it('follows the open row touched last into its new section, and no other', () => {
    const { rerender, getByText } = render(<Rows sections={{ a: 'in', b: 'in' }} />)
    toggle('a'); toggle('b')
    fireEvent.click(getByText('a'))
    vi.mocked(glideRow).mockClear()
    rerender(<Rows sections={{ a: 'in', b: 'out' }} />)
    expect(moves()).toEqual([])
    rerender(<Rows sections={{ a: 'out', b: 'out' }} />)
    expect(moves()).toEqual([['a', undefined]])
  })

  it('keeps the open row in view when it grows, unless the finger scrolled it away before', () => {
    const { rerender } = render(<Rows sections={{ a: 'in', b: 'in' }} />)
    toggle('a')
    vi.mocked(glideRow).mockClear()
    visible.now = false; resized()
    expect(moves()).toEqual([['a', undefined]])
    // something above it pushes it down, with a commit of the board
    visible.now = false; rerender(<Rows sections={{ a: 'in', b: 'in' }} />)
    expect(moves()).toHaveLength(2)
    visible.now = false; fireEvent.scroll(screen.getByTestId('port')); resized()
    expect(moves()).toHaveLength(2)
    // a tap that makes it grow brings it back, a tap that does not leaves the list alone
    const a = screen.getByText('a')
    fireEvent.click(a); resized()
    expect(moves()).toHaveLength(2)
    Object.defineProperty(a, 'offsetHeight', { value: 400 })
    fireEvent.click(a); resized()
    expect(moves()).toHaveLength(3)
  })

  it('never pulls at a list that a finger moves, its momentum included', () => {
    render(<Rows sections={{ a: 'in' }} />)
    toggle('a')
    vi.mocked(glideRow).mockClear()
    const port = screen.getByTestId('port')
    fireEvent.touchMove(port); fireEvent.touchEnd(port); fireEvent.scroll(port)
    visible.now = false; resized()
    expect(moves()).toEqual([])
  })

  it('looks again once a glide has ended, for what changed meanwhile', () => {
    render(<Rows sections={{ a: 'in' }} />)
    toggle('a')
    visible.now = false
    vi.mocked(glideRow).mock.calls[0][0].onEnd?.()
    expect(moves()).toHaveLength(2)
  })

  it('tracks the row that is pointed at, also when another one moves in the same commit', () => {
    const { rerender } = render(<Rows sections={{ a: 'in', b: 'in' }} />)
    toggle('b'); toggle('a')
    vi.mocked(glideRow).mockClear()
    rerender(<Rows sections={{ a: 'out', b: 'in' }} point={{ id: 'b', nonce: 1 }} />)
    visible.now = false; resized()
    expect(moves()).toEqual([['b', 'top'], ['b', undefined]])
  })
})
