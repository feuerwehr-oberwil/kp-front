// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { HandoverSignSheet } from './HandoverSignSheet'
import { appConfig } from '../config/appConfig'
import { clearAllDrafts } from '../lib/draftKeep'
import type { SignatureStrokes } from '../lib/reportSignature'

// the pad draws on a canvas jsdom cannot press: one button stands in for a stroke (SignatureSheet.test)
const STROKE: SignatureStrokes = { w: 100, h: 40, d: [[0, 0, 10, 10]] }
vi.mock('./SignaturePad', () => ({
  SignaturePad: ({ value, onChange }: { value: SignatureStrokes | null; onChange: (s: SignatureStrokes) => void }) => (
    <button data-testid="pad" data-strokes={value?.d.length ?? 0} onClick={() => onChange({ ...STROKE, d: [...(value?.d ?? []), ...STROKE.d] })} />
  ),
}))

afterEach(() => { cleanup(); clearAllDrafts() })

const S = appConfig.copy.signature
const sheet = (over: Partial<Parameters<typeof HandoverSignSheet>[0]> = {}) => (
  <HandoverSignSheet open onClose={() => {}} an="Frau Muster" when="24.12. 02:40" zustand={'Brand gelöscht.\n1. Dach nicht betreten.'}
    placeDate="Musterdorf, 24.12.2026" onSign={async () => true} {...over} />
)
const strokes = () => Number(screen.getByTestId('pad').getAttribute('data-strokes'))
const draw = () => fireEvent.click(screen.getByTestId('pad'))
const confirm = () => fireEvent.click(screen.getByRole('button', { name: S.confirm }))
const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: S.name })

describe('HandoverSignSheet · «Übergabe unterschreiben»', () => {
  it('shows what is signed and offers the receiver as the signer', () => {
    render(sheet())
    const dialog = screen.getByRole('dialog', { name: S.handoverSheetTitle })
    expect(dialog.textContent).toContain('24.12. 02:40')
    expect(dialog.textContent).toContain('1. Dach nicht betreten.')
    expect(nameField().value).toBe('Frau Muster')
  })

  it('hands over the name as written and the strokes, then closes', async () => {
    const onSign = vi.fn(async () => true)
    const onClose = vi.fn()
    render(sheet({ onSign, onClose }))
    fireEvent.change(nameField(), { target: { value: ' Muster Sabine ' } })
    draw()
    confirm()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(onSign).toHaveBeenCalledWith({ name: 'Muster Sabine', strokes: STROKE })
  })

  it('makes no signature without ink or without a name', () => {
    const onSign = vi.fn(async () => true)
    render(sheet({ onSign }))
    confirm() // no ink
    draw()
    fireEvent.change(nameField(), { target: { value: '  ' } })
    confirm() // no name
    expect(onSign).not.toHaveBeenCalled()
  })

  it('stays open when the signature could not be made, with its ink', async () => {
    const onClose = vi.fn()
    const onSign = vi.fn(async () => false)
    render(sheet({ onSign, onClose }))
    draw()
    confirm()
    await waitFor(() => expect(onSign).toHaveBeenCalledOnce())
    expect(onClose).not.toHaveBeenCalled()
    expect(strokes()).toBe(1)
  })
})

describe('HandoverSignSheet · the drawn ink', () => {
  it('comes back with its name after Esc closed the sheet', () => {
    const first = render(sheet())
    fireEvent.change(nameField(), { target: { value: 'Muster Sabine' } })
    draw()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    first.unmount()
    render(sheet())
    expect(strokes()).toBe(1)
    expect(nameField().value).toBe('Muster Sabine')
  })

  it('is gone after «Abbrechen», after a made signature, and for another receiver', async () => {
    let view = render(sheet())
    draw()
    fireEvent.click(screen.getByRole('button', { name: S.cancel }))
    view.unmount()
    view = render(sheet())
    expect(strokes()).toBe(0)

    draw()
    confirm()
    await waitFor(() => expect(strokes()).toBe(1))
    view.unmount()
    view = render(sheet())
    await waitFor(() => expect(strokes()).toBe(0))

    draw()
    view.unmount()
    render(sheet({ an: 'Polizei Musterdorf' }))
    expect(strokes()).toBe(0)
    expect(nameField().value).toBe('Polizei Musterdorf')
  })
})
