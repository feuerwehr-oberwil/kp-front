// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Frame, VehicleInventory } from '../../lib/inventory'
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
/** where the arrow's tip is on the photo and whether it comes from below – the one shape drawn with a transform */
const arrow = () => {
  const [x, y, , flip] = document.querySelector('svg path[transform]')!.getAttribute('transform')!.match(/-?[\d.]+/g)!.map(Number)
  return { tip: [x, y], fromBelow: flip < 0 }
}

afterEach(cleanup)

describe('PlaceSheet', () => {
  it('shows one photo of the whole side, with the arrow at the tool', () => {
    render(<PlaceSheet target={{ vehicle: rw, place: front, item: front.items[0] }} onPick={() => {}} onClose={() => {}} />)
    expect(document.querySelectorAll('.ip-body img')).toHaveLength(1)
    expect(arrow()).toEqual({ tip: [400, 500], fromBelow: false })
  })
  it('points at the edge of the compartment while a tool has no point: its middle is another tool’s place', () => {
    render(<PlaceSheet target={{ vehicle: rw, place: front, item: front.items[1], name: 'Ziehfix', box: 'Kiste' }} onPick={() => {}} onClose={() => {}} />)
    expect(arrow()).toEqual({ tip: [400, 200], fromBelow: false })
    expect(screen.getByText('Rüstwagen · Rolladen vorne, in: Kiste')).toBeTruthy()
  })
  it.each<[string, Frame, number]>([
    ['under a box on the roof', [0.1, 0.02, 0.2, 0.1], 120],
    ['inside a locker as tall as the photo', [0.1, 0.02, 0.2, 0.96], 810],
  ])('comes from below where the photo ends above the compartment: %s', (_, frame, y) => {
    render(<PlaceSheet target={{ vehicle: rw, place: { ...front, frame } }} onPick={() => {}} onClose={() => {}} />)
    expect(arrow()).toEqual({ tip: [400, y], fromBelow: true })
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
