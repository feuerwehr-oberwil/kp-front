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
  const props = { subject: 'symbol' as const, onClose: vi.fn(), onDelete: vi.fn(), protectedKeys: new Set(['UN-Nr.', 'Stoff']) }
  const entity = (): SymbolView => ({ id: 'g1', symbol: 'FW Gefahr Tafel', fields: stored })
  const onPatch = (patch: SymbolPatch) => { if (patch.fields) { stored = patch.fields } }
  const view = render(<ContextPanel {...props} entity={entity()} onPatch={onPatch} />)
  const again = () => view.rerender(<ContextPanel {...props} entity={entity()} onPatch={onPatch} />)
  return {
    stored: () => stored,
    typeStoff: (value: string) => {
      fireEvent.click(document.querySelector('.combo-pick')!)
      fireEvent.change(screen.getByPlaceholderText(copy.contextPanel.stoffSearch), { target: { value } })
      fireEvent.click(screen.getByRole('button', { name: copy.combo.useTyped.replace('{name}', value) }))
      again()
    },
    typeUn: (value: string) => {
      const un = within(screen.getByText('UN-Nr.', { selector: '.kv-key-ro' }).closest<HTMLElement>('.field')!).getByRole('textbox')
      fireEvent.change(un, { target: { value } })
      fireEvent.blur(un)
      again()
    },
    close: () => view.unmount(),
  }
}

describe('ContextPanel – the Gefahrentafel before the ADR table has loaded', () => {
  it('keeps the UN-Nr. and resolves the Stoff when the table lands', () => {
    const tafel = openTafel({ 'UN-Nr.': '1203', Stoff: '' })
    tafel.typeStoff(ACETAT)
    expect(tafel.stored()).toEqual({ 'UN-Nr.': '1203', Stoff: ACETAT })
    land()
    expect(tafel.stored()).toEqual({ 'UN-Nr.': '1233', Stoff: ACETAT })
  })

  it('resolves a typed UN-Nr. the same way', () => {
    const tafel = openTafel({ 'UN-Nr.': '1203', Stoff: 'BENZIN oder OTTOKRAFTSTOFF' })
    tafel.typeUn('1233')
    land()
    expect(tafel.stored()).toEqual({ 'UN-Nr.': '1233', Stoff: ACETAT })
  })

  it('leaves no number of the previous substance when the panel closes first', () => {
    const tafel = openTafel({ 'UN-Nr.': '1203', Stoff: 'BENZIN oder OTTOKRAFTSTOFF' })
    tafel.typeStoff(ACETAT)
    tafel.close()
    expect(tafel.stored()).toEqual({ 'UN-Nr.': '', Stoff: ACETAT })
  })
})
