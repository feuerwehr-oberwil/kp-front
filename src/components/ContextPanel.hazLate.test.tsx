// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import unData from '../../public/un-hazard.json'
import { appConfig } from '../config/appConfig'
import type { UnHazardEntry } from '../lib/unHazard'
import type { SymbolPatch, SymbolView } from './ContextPanel'

// The Gefahrentafel's pair, committed on a slow start: the ADR table (lib/unHazard) lands after
// the substance was typed. A module of its own per test, because the table lands only once.
const { copy } = appConfig
let ContextPanel: typeof import('./ContextPanel').ContextPanel
let land: () => void
beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal('fetch', () => new Promise(() => {})) // still on its way
  const hazard = await import('../lib/unHazard')
  land = () => act(() => hazard.__setUnHazardData(unData as UnHazardEntry[]))
  ;({ ContextPanel } = await import('./ContextPanel'))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const ACETAT = 'METHYLAMYLACETAT' // UN 1233, on no station's short list

function openTafel(fields: Record<string, string>) {
  let stored = fields
  let readOnly = false
  const props = { subject: 'symbol' as const, onClose: vi.fn(), onDelete: vi.fn(), protectedKeys: new Set(['UN-Nr.', 'Stoff']) }
  const entity = (): SymbolView => ({ id: 'g1', symbol: 'FW Gefahr Tafel', fields: stored })
  const onPatch = (patch: SymbolPatch) => { if (patch.fields) { stored = patch.fields } }
  const panel = () => <ContextPanel {...props} readOnly={readOnly} entity={entity()} onPatch={onPatch} />
  const view = render(panel())
  const again = () => view.rerender(panel())
  const unField = () => within(screen.getByText('UN-Nr.', { selector: '.kv-key-ro' }).closest<HTMLElement>('.field')!).getByRole('textbox')
  return {
    stored: () => stored,
    unField,
    typeStoff: (value: string) => {
      fireEvent.click(document.querySelector('.combo-pick')!)
      fireEvent.change(screen.getByPlaceholderText(copy.contextPanel.stoffSearch), { target: { value } })
      fireEvent.click(screen.getByRole('button', { name: copy.combo.useTyped.replace('{name}', value) }))
      again()
    },
    typeUn: (value: string) => {
      fireEvent.change(unField(), { target: { value } })
      fireEvent.blur(unField())
      again()
    },
    /** another device's edit, or the lock, reaching the open panel */
    elsewhere: (next: Record<string, string>) => { stored = next; again() },
    lock: () => { readOnly = true; again() },
  }
}

describe('ContextPanel – the Gefahrentafel before the ADR table has loaded', () => {
  it('fills the UN-Nr. of a typed Stoff when the table lands, and never leaves the previous one standing', () => {
    const tafel = openTafel({ 'UN-Nr.': '1203', Stoff: '' })
    tafel.typeStoff(ACETAT)
    expect(tafel.stored()).toEqual({ 'UN-Nr.': '', Stoff: ACETAT })
    land()
    expect(tafel.stored()).toEqual({ 'UN-Nr.': '1233', Stoff: ACETAT })
    expect(tafel.unField()).toHaveProperty('value', '1233')
  })

  it('replaces the Stoff of a typed UN-Nr. the same way, also after another field was left', () => {
    const tafel = openTafel({ 'UN-Nr.': '1203', Stoff: 'BENZIN oder OTTOKRAFTSTOFF' })
    tafel.typeUn('1233')
    fireEvent.blur(tafel.unField())
    land()
    expect(tafel.stored()).toEqual({ 'UN-Nr.': '1233', Stoff: ACETAT })
  })

  it('leaves the pair alone when another device emptied it, even with the caret in the UN-Nr.', () => {
    const tafel = openTafel({ 'UN-Nr.': '1203', Stoff: '' })
    tafel.typeStoff(ACETAT)
    tafel.unField().focus()
    tafel.elsewhere({ 'UN-Nr.': '', Stoff: '' })
    land()
    expect(tafel.stored()).toEqual({ 'UN-Nr.': '', Stoff: '' })
  })

  it('writes nothing once the panel is read-only', () => {
    const tafel = openTafel({ 'UN-Nr.': '1203', Stoff: '' })
    tafel.typeStoff(ACETAT)
    tafel.lock()
    land()
    expect(tafel.stored()).toEqual({ 'UN-Nr.': '', Stoff: ACETAT })
  })
})
