// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PartnerSection } from './PartnerSection'
import { appConfig } from '../config/appConfig'

afterEach(cleanup)

const C = appConfig.copy.capture
const mount = (savePartner = vi.fn(), setPartnerDraft = vi.fn(), partnerDraft = '') => render(
  <PartnerSection open onToggle={() => {}} sectionRef={() => {}} busy={false}
    partners={[{ org: 'Polizei', note: 'Zug 2' }]} partnerRows={[{ org: 'Polizei', i: 0, custom: false }]}
    partnerDraft={partnerDraft} setPartnerDraft={setPartnerDraft} commitPartner={() => {}}
    savePartner={savePartner} removePartner={() => {}} run={async () => null} />,
)
const note = () => screen.getByRole('textbox', { name: `Polizei – ${C.partnerNote}` }) as HTMLInputElement

// UX pattern sweep 29.11.2026: the QR-Bogen's partner lines are THE one-line field, and a line
// typed is written when it goes – with a blur or without one (a swipe, the section closing)
describe('PartnerSection · the typed lines', () => {
  it('writes a typed note when the field goes without a blur', () => {
    const save = vi.fn()
    const { unmount } = mount(save)
    fireEvent.change(note(), { target: { value: 'Zug 3' } })
    unmount()
    expect(save).toHaveBeenCalledExactlyOnceWith(0, { note: 'Zug 3' })
  })

  it('wears the field ✕, which empties the note and writes it at once', () => {
    const save = vi.fn()
    mount(save)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.clear }))
    expect(note().value).toBe('')
    expect(save).toHaveBeenCalledExactlyOnceWith(0, { note: undefined })
  })

  it('gives the add field its ✕ once something is typed', () => {
    const setDraft = vi.fn()
    mount(vi.fn(), setDraft, 'Ambulanz')
    // the note's ✕ and the add field's
    const clears = screen.getAllByRole('button', { name: appConfig.copy.clear })
    expect(clears).toHaveLength(2)
    fireEvent.click(clears[1])
    expect(setDraft).toHaveBeenCalledWith('')
  })
})
