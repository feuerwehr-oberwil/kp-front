// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { Overlay } from './Overlay'
import { markEscapeUsed } from './layer'
import { DockInfo } from '../../components/DockInfo'

afterEach(cleanup)

describe('Overlay', () => {
  it('renders its children inside a labelled dialog when open', () => {
    render(<Overlay open onClose={vi.fn()} className="ip-sheet ui-dialog" ariaLabel="Test">Körper</Overlay>)
    expect(screen.getByRole('dialog', { name: 'Test' })).toBeTruthy()
    expect(screen.getByText('Körper')).toBeTruthy()
  })

  it('renders nothing when closed', () => {
    render(<Overlay open={false} onClose={vi.fn()} className="ip-sheet ui-dialog" ariaLabel="Test">x</Overlay>)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes on Escape by default', () => {
    const onClose = vi.fn()
    render(<Overlay open onClose={onClose} className="ip-sheet ui-dialog" ariaLabel="Test">x</Overlay>)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does NOT close on Escape when dismissEscape={false} (the surface owns Esc)', () => {
    const onClose = vi.fn()
    render(<Overlay open onClose={onClose} className="ip-sheet ui-dialog" ariaLabel="Test" dismissEscape={false}>x</Overlay>)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  // Regression: the «Eintrag» composer opens from a pointerup handler, and iPadOS then delivers the
  // compatibility click of that same tap — which Base UI read as an outside press, so the sheet
  // closed within the tap that opened it and the tablet button looked dead. See dismissGrace.
  it('survives the synthetic outside press that follows the opening tap', () => {
    const onClose = vi.fn()
    render(<Overlay open onClose={onClose} className="ip-sheet ui-dialog" ariaLabel="Test">x</Overlay>)
    fireEvent.click(document.body)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Test' })).toBeTruthy()
  })
})

describe('Overlay · beside the work', () => {
  const setup = (onEscape?: () => boolean) => {
    const onClose = vi.fn(), onLeave = vi.fn(), work = vi.fn()
    render(<>
      <button onClick={work}>Karte</button>
      <Overlay open beside onClose={onClose} onLeave={onLeave} onEscape={onEscape} className="journal-drawer" ariaLabel="Test"><input aria-label="Feld" /></Overlay>
    </>)
    return { onClose, onLeave, work, outside: screen.getByText('Karte') }
  }
  const settle = () => new Promise((r) => setTimeout(r, 30))
  const press = (el: Element) => { fireEvent.pointerDown(el); fireEvent.mouseDown(el); fireEvent.pointerUp(el); fireEvent.mouseUp(el); fireEvent.click(el) }

  it('lets a press outside through, stays open and gives the focus away', () => {
    const { onClose, onLeave, work, outside } = setup()
    screen.getByLabelText('Feld').focus()
    press(outside)
    expect(work).toHaveBeenCalledOnce()
    expect(onLeave).toHaveBeenCalledOnce()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(false)
  })

  it('an Escape outside is the surface’s first, and closes only when nobody used it', async () => {
    const { onClose, outside } = setup()
    await settle() // the opening focus lands a frame later
    press(outside)
    const ladder = (e: KeyboardEvent) => markEscapeUsed(e)
    window.addEventListener('keydown', ladder)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await settle()
    window.removeEventListener('keydown', ladder)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await settle()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('an Escape that folds a tool’s ⓘ closes the ⓘ alone', async () => {
    const onClose = vi.fn()
    render(<><DockInfo text="Tippen zum Setzen" /><Overlay open beside onClose={onClose} className="journal-drawer" ariaLabel="Test">x</Overlay></>)
    await settle()
    const info = screen.getByLabelText('Tippen zum Setzen')
    press(info); info.focus()
    expect(screen.getByRole('tooltip')).toBeTruthy()
    fireEvent.keyDown(info, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    await settle()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(info, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('an Escape on <body> after work in the overlay is still the overlay’s, not the surface’s', async () => {
    const inner = vi.fn(() => true)
    const { onClose } = setup(inner)
    const ladder = vi.fn()
    window.addEventListener('keydown', ladder)
    fireEvent.pointerDown(screen.getByLabelText('Feld'))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await settle()
    window.removeEventListener('keydown', ladder)
    expect(inner).toHaveBeenCalledOnce()
    expect(ladder).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})
