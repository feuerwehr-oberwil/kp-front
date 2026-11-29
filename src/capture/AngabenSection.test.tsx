// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { AngabenSection } from './AngabenSection'
import { appConfig } from '../config/appConfig'
import type { IncidentMeta } from '../lib/incidents'

afterEach(() => { cleanup(); sessionStorage.clear() })

const C = appConfig.copy.capture
const noop = () => {}

function setup(over: Partial<ComponentProps<typeof AngabenSection>> = {}) {
  const props: ComponentProps<typeof AngabenSection> = {
    open: true, onToggle: noop, sectionRef: noop, incident: { id: 'i1' } as IncidentMeta, rm: { summary: 'Brand gelöscht' },
    roster: [], rankOf: () => undefined, kontaktperson: 'Meier Hans', kontaktTel: undefined,
    savedPersonen: null, savedTiere: 2, setGerettete: vi.fn(), run: async () => null,
    flushMeta: vi.fn(async () => true), markPickedPresent: async () => {},
    ...over,
  }
  render(<AngabenSection {...props} />)
  return props
}

// UX pattern sweep 29.11.2026: the QR-Bogen's fields behave like their Rapport twins
describe('AngabenSection – the field ✕', () => {
  it('a typed one-liner shows THE field ✕ and empties the saved value; the Kurzbericht has none', async () => {
    const { flushMeta } = setup()
    const clears = screen.getAllByRole('button', { name: appConfig.copy.clear })
    expect(clears).toHaveLength(1) // Kontaktperson only: Telefon is empty, the Kurzbericht is prose
    fireEvent.click(clears[0])
    expect((screen.getByLabelText(C.kontaktperson) as HTMLInputElement).value).toBe('')
    await waitFor(() => expect(flushMeta).toHaveBeenCalledWith({ kontaktperson: '' }))
  })

  it('«Gerettete»: each count\'s ✕ stands, disabled while the count is empty (as on the Rapport)', () => {
    const { setGerettete } = setup()
    const resets = screen.getAllByRole('button', { name: appConfig.copy.stepper.reset })
    expect(resets.map((b) => (b as HTMLButtonElement).disabled)).toEqual([true, false])
    fireEvent.click(resets[1])
    expect(setGerettete).toHaveBeenCalledWith(null, null)
  })
})
