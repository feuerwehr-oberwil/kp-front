// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SignatureSheet } from './SignatureSheet'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import { clearAllDrafts } from '../lib/draftKeep'
import type { SignatureStrokes } from '../lib/reportSignature'

// the pad draws on a canvas jsdom cannot press: one button stands in for a stroke, and the pad
// shows how many strokes it holds
const STROKE: SignatureStrokes = { w: 100, h: 40, d: [[0, 0, 10, 10]] }
vi.mock('./SignaturePad', () => ({
  SignaturePad: ({ value, onChange }: { value: SignatureStrokes | null; onChange: (s: SignatureStrokes) => void }) => (
    <button data-testid="pad" data-strokes={value?.d.length ?? 0} onClick={() => onChange({ ...STROKE, d: [...(value?.d ?? []), ...STROKE.d] })} />
  ),
}))

afterEach(() => { cleanup(); clearAllDrafts() })

const mount = (onSetEndNow?: () => void) => render(
  <SignatureSheet open onClose={() => {}} initialRole="el" signedRoles={{}}
    elName={{ name: 'Meier Anna' }} kdtName={{ name: '' }}
    summary={{ einsatz: 'Wasser · 12.11.2026', personen: 3, positionen: 1 }} placeDate="Oberwil, 14.11.2026"
    onSign={async () => true} personnel={[]} presentIds={new Set()} onSetEndNow={onSetEndNow} />,
)

describe('SignatureSheet · Einsatzende fehlt', () => {
  const S = appConfig.copy.signature

  it('offers «Jetzt eintragen» while the open Rapport has no Einsatzende', () => {
    const setNow = vi.fn()
    mount(setNow)
    expect(screen.getByText(S.endMissing)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: S.endNow }))
    expect(setNow).toHaveBeenCalledOnce()
  })

  it('says nothing once there is one (or the Rapport is closed)', () => {
    mount()
    expect(screen.queryByText(S.endMissing)).toBeNull()
  })
})

// UX pattern sweep 29.11.2026, block 16: a palm on the scrim, Esc, back or a role switch dropped
// the drawn ink. It is kept per role and signer until «Abbrechen».
describe('SignatureSheet · the drawn ink', () => {
  const S = appConfig.copy.signature
  const sheet = (elName = 'Meier Anna', onClose = () => {}) => (
    <SignatureSheet open onClose={onClose} initialRole="el" signedRoles={{}}
      elName={{ name: elName }} kdtName={{ name: '' }}
      summary={{ einsatz: 'Wasser · 12.11.2026', personen: 3, positionen: 1 }} placeDate="Oberwil, 14.11.2026"
      onSign={async () => true} personnel={[]} presentIds={new Set()} />
  )
  const strokes = () => Number(screen.getByTestId('pad').getAttribute('data-strokes'))
  const draw = () => fireEvent.click(screen.getByTestId('pad'))
  const role = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

  it('comes back after Esc closed the sheet', () => {
    const onClose = vi.fn()
    const first = render(sheet('Meier Anna', onClose))
    draw()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    first.unmount()
    render(sheet())
    expect(strokes()).toBe(1)
  })

  it('stays with its role across a role switch', () => {
    render(sheet())
    draw()
    role(S.roleKdt)
    expect(strokes()).toBe(0)
    role(S.roleEl)
    expect(strokes()).toBe(1)
  })

  it('is a fresh pad for another signer', () => {
    const first = render(sheet('Meier Anna'))
    draw()
    first.unmount()
    render(sheet('Huber Beat'))
    expect(strokes()).toBe(0)
  })

  // Sol review r1: one person's ink must never stand under another's name
  it('belongs to its signer: another name is a blank pad', () => {
    render(sheet())
    draw()
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.atemschutz.clearName }))
    expect(strokes()).toBe(0)
  })

  // Sol review r2: a typed name is any string – an inherited key must not read as ink
  it('takes any typed name, «constructor» too', () => {
    render(sheet('constructor'))
    expect(strokes()).toBe(0)
    draw()
    expect(strokes()).toBe(1)
  })

  // lead's Sol check (#906, item 5): two roster people of one name never share ink
  it('belongs to the roster person, not the display name', () => {
    const own = (personId: string) => (
      <SignatureSheet open onClose={() => {}} initialRole="el" signedRoles={{}}
        elName={{ name: 'Meier Anna', personId }} kdtName={{ name: '' }}
        summary={{ einsatz: 'Wasser · 12.11.2026', personen: 3, positionen: 1 }} placeDate="Oberwil, 14.11.2026"
        onSign={async () => true} personnel={[]} presentIds={new Set()} />
    )
    const first = render(own('p1'))
    draw()
    first.unmount()
    const other = render(own('p2'))
    expect(strokes()).toBe(0)
    other.unmount()
    render(own('p1'))
    expect(strokes()).toBe(1)
  })

  // lead's Sol check (#906, item 6): a made signature drops its own ink, never another signer's
  it('keeps another signer\'s ink when one signs', async () => {
    const onClose = vi.fn()
    const first = render(sheet('Meier Anna', onClose))
    draw()
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.atemschutz.clearName }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(S.namePlaceholder) }))
    fireEvent.change(screen.getByRole('textbox', { name: appConfig.copy.combo.searchOrType }), { target: { value: 'Huber Beat' } })
    fireEvent.click(screen.getByRole('button', { name: fillTemplate(appConfig.copy.combo.useTyped, { name: 'Huber Beat' }) }))
    draw()
    fireEvent.click(screen.getByRole('button', { name: S.confirm }))
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    first.unmount()
    render(sheet('Meier Anna'))
    expect(strokes()).toBe(1)
  })

  it('goes with «Abbrechen»', () => {
    const first = render(sheet())
    draw()
    fireEvent.click(screen.getByRole('button', { name: S.cancel }))
    first.unmount()
    render(sheet())
    expect(strokes()).toBe(0)
  })
})
