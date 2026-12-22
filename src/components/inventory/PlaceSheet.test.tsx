// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VehicleInventory } from '../../lib/inventory'
import PlaceSheet from './PlaceSheet'
import { ToolHits } from './ToolHits'
import { findTools } from '../../lib/inventory'

const rw: VehicleInventory = {
  schema: 'vehicle-inventory/1', id: 'rw', label: 'Rüstwagen',
  sides: [{ id: 'links', label: 'Links', w: 2000, h: 1000 }],
  places: [
    { label: 'Rolladen vorne', side: 'links', frame: [0.1, 0.2, 0.2, 0.6], items: [{ label: 'Tauchpumpe', at: [0.2, 0.5] }, { label: 'Kiste mit: Ziehfix / Keile' }] },
    { label: 'Heck', items: [{ label: 'Bolzenschneider' }] },
  ],
}
const [front, rear] = rw.places
/** the arrow is the one shape drawn with a transform */
const arrows = () => document.querySelectorAll('svg path[transform]')
const pictures = () => document.querySelectorAll('.ip-body img')

afterEach(cleanup)

describe('PlaceSheet', () => {
  // the owner's note of 22.12.2026: «first image top compartment without arrow, second image
  // enlarged tool with arrow»
  it('frames the compartment on the whole side without an arrow, and points at the tool below', () => {
    render(<PlaceSheet target={{ vehicle: rw, place: front, item: front.items[0] }} onPick={() => {}} onClose={() => {}} />)
    expect(pictures()).toHaveLength(2)
    expect(arrows()).toHaveLength(1)
    expect(pictures()[0].parentElement!.querySelector('path[transform]')).toBeNull()
  })
  it('shows a tool without a point as its enlarged compartment, with no arrow to nowhere', () => {
    render(<PlaceSheet target={{ vehicle: rw, place: front, item: front.items[1], name: 'Ziehfix', box: 'Kiste' }} onPick={() => {}} onClose={() => {}} />)
    expect(pictures()).toHaveLength(2)
    expect(arrows()).toHaveLength(0)
    expect(screen.getByText('Rüstwagen · Rolladen vorne, in: Kiste')).toBeTruthy()
  })
  it('says that a photo is missing, and lists a compartment that was opened on its own', () => {
    const onPick = vi.fn()
    render(<PlaceSheet target={{ vehicle: rw, place: rear }} onPick={onPick} onClose={() => {}} />)
    expect(screen.getByText('Von diesem Fach fehlt noch ein Foto')).toBeTruthy()
    fireEvent.click(screen.getByText('Bolzenschneider'))
    expect(onPick).toHaveBeenCalledWith({ vehicle: rw, place: rear, item: rear.items[0] })
  })
})

it('opens the photo from a hit and hands the tool over to be recorded', async () => {
  const onRecord = vi.fn()
  render(<ToolHits hits={findTools([rw], 'zieh')} label="Auf den Fahrzeugen" onRecord={onRecord} />)
  fireEvent.click(screen.getByText('Ziehfix'))
  // the sheet is loaded on the first tap
  fireEvent.click(await screen.findByRole('button', { name: 'Als Material erfassen' }, { timeout: 5_000 }))
  expect(onRecord).toHaveBeenCalledWith('Ziehfix', rw)
})
