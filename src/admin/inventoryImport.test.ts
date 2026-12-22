import { describe, expect, it } from 'vitest'
import { inventorySlug, mergeImport, vehicleOfSheet } from './inventoryImport'
import type { VehicleInventory } from '../lib/inventory'

const stored: VehicleInventory = {
  schema: 'vehicle-inventory/1', id: 'rw', label: 'Rüstwagen', sides: [{ id: 'links', label: 'Links', w: 10, h: 5 }],
  places: [
    { label: 'Rolladen vorne', side: 'links', frame: [0, 0, 0.5, 0.5], items: [{ label: 'Tauchpumpe', at: [0.1, 0.1] }, { label: 'Seil' }] },
    { label: 'Dach', side: 'links', frame: [0, 0, 1, 0.1], items: [{ label: 'Leiter', at: [0.2, 0.05] }] },
  ],
}

describe('mergeImport', () => {
  it('keeps frames and spots by name, however the Excel writes it, and names what changes', () => {
    const { doc, change } = mergeImport(stored, { title: 'RW', places: [
      { label: 'ROLLADEN VORNE', items: [{ label: 'tauchpumpe', qty: '2' }, { label: 'Leiter', qty: '1' }] },
    ] }, { id: 'rw', label: 'Rüstwagen' })
    expect(doc.places).toEqual([{ label: 'ROLLADEN VORNE', side: 'links', frame: [0, 0, 0.5, 0.5], items: [
      { label: 'tauchpumpe', qty: '2', at: [0.1, 0.1] }, { label: 'Leiter', qty: '1' },
    ] }])
    // the Leiter moved to another compartment: its spot on the roof would now point at nothing
    expect(change).toEqual({ added: ['Leiter'], removed: ['Seil', 'Leiter'], spotsLost: ['Leiter'], framesLost: ['Dach'] })
    expect(doc.sides).toBe(stored.sides)
  })
  it('changes nothing when the same list is read again', () => {
    const { doc, change } = mergeImport(stored, { title: 'RW', places: stored.places.map((p) => ({ label: p.label, items: p.items.map((i) => ({ label: i.label })) })) }, { id: 'rw', label: 'Rüstwagen' })
    expect(doc.places).toEqual(stored.places)
    expect(Object.values(change).flat()).toEqual([])
  })
})

it('finds the vehicle a sheet is about, and an id for one the station has not entered', () => {
  const fleet = [{ id: 'trawa', label: 'TraWa' }, { id: 'tlf', label: 'TLF' }]
  expect(vehicleOfSheet('TraWa mit Modulen', fleet)).toEqual({ id: 'trawa', label: 'TraWa' })
  expect(vehicleOfSheet('Ölwehranhänger', fleet)).toEqual({ id: 'oelwehranhaenger', label: 'Ölwehranhänger' })
  expect(inventorySlug(' MS / Vogt! ')).toBe('ms-vogt')
})
