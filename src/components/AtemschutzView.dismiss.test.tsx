// @vitest-environment jsdom
// How the Trupp form closes (UX pattern sweep 29.11.2026, block 4 – ui-conventions · Editor
// sheets): any close of «Bearbeiten» with a change SAVES; only «Abbrechen» discards; a new Trupp's
// close keeps its draft. Shared setup: AtemschutzView.setup.tsx.
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { appConfig } from '../config/appConfig'
import { resetPopoverGuard } from '../lib/overlays/popoverGuard'
import { registerAtemschutzViewHooks, az, aktivTrupp, firstBtn, mount, pickAuftrag, typeGuest } from './AtemschutzView.setup'

vi.mock('../lib/useIsPhone', async (original) => ({ ...await original<typeof import('../lib/useIsPhone')>(), useIsPhone: vi.fn(() => false) }))
registerAtemschutzViewHooks()

const openEdit = async () => {
  fireEvent.click(screen.getByRole('button', { name: az.cardMenu }))
  fireEvent.click(await screen.findByRole('menuitem', { name: az.edit }))
}
const closeX = () => fireEvent.click(screen.getByRole('button', { name: appConfig.copy.closeDialog }))
const formOpen = () => screen.queryByRole('dialog', { name: az.formEditTitle }) != null

describe('«Bearbeiten» – every close but «Abbrechen» saves', () => {
  it('saves a change on the ✕ and closes', async () => {
    const editTrupp = vi.fn()
    mount({ editTrupp })
    await openEdit()
    pickAuftrag('Retten')
    closeX()
    await vi.waitFor(() => expect(editTrupp).toHaveBeenCalledTimes(1))
    expect(editTrupp).toHaveBeenCalledWith('tr1', expect.objectContaining({ auftrag: 'retten' }))
    expect(formOpen()).toBe(false)
  })

  it('saves a change on Esc', async () => {
    const editTrupp = vi.fn()
    mount({ editTrupp })
    await openEdit()
    pickAuftrag('Retten')
    // the card menu's 350 ms popover tail would veto this Escape (overlays/popoverGuard)
    resetPopoverGuard()
    fireEvent.keyDown(screen.getByRole('dialog', { name: az.formEditTitle }), { key: 'Escape' })
    await vi.waitFor(() => expect(editTrupp).toHaveBeenCalledTimes(1))
  })

  it('writes nothing when nothing changed', async () => {
    const editTrupp = vi.fn()
    mount({ editTrupp })
    await openEdit()
    closeX()
    expect(editTrupp).not.toHaveBeenCalled()
    expect(formOpen()).toBe(false)
  })

  // Sol review r1: the stored Ausrüstung in another order than the station's list is no edit
  it('writes nothing for an untouched Ausrüstung in another order', async () => {
    const editTrupp = vi.fn()
    mount({ editTrupp, trupps: [{ ...aktivTrupp(), equipment: ['wbk', 'retthaube'] }] })
    await openEdit()
    closeX()
    expect(editTrupp).not.toHaveBeenCalled()
  })

  // Sol review r3: a finished run's locked Eingangsdruck of 0 is no edit either
  it('writes nothing for an untouched finished Trupp with a stored 0 bar', async () => {
    const editTrupp = vi.fn()
    mount({ editTrupp, trupps: [{ ...aktivTrupp(), status: 'raus', entryPressureBar: 0, exitTime: new Date().toISOString() }] })
    await openEdit()
    closeX()
    expect(editTrupp).not.toHaveBeenCalled()
  })

  it('«Abbrechen» discards the change', async () => {
    const editTrupp = vi.fn()
    mount({ editTrupp })
    await openEdit()
    pickAuftrag('Retten')
    fireEvent.click(screen.getByRole('button', { name: az.cancel }))
    expect(editTrupp).not.toHaveBeenCalled()
    await openEdit()
    const retten = screen.getByRole('button', { name: 'Retten' })
    expect(retten.getAttribute('aria-pressed') ?? retten.getAttribute('aria-checked')).not.toBe('true')
  })
})

describe('a new Trupp – the ✕ keeps the draft', () => {
  it('creates nothing and gives the typed crew back on the next open', () => {
    const createTrupp = vi.fn()
    mount({ trupps: [], createTrupp })
    fireEvent.click(firstBtn(az.newTrupp))
    typeGuest('Gast Gerda')
    closeX()
    expect(createTrupp).not.toHaveBeenCalled()
    fireEvent.click(firstBtn(az.newTrupp))
    expect(screen.getAllByText('Gast Gerda').length).toBeGreaterThan(0)
  })
})
