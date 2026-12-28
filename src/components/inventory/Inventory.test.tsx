// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findTools, type Frame, type InventoryItem, type VehicleInventory } from '../../lib/inventory'
import InventorySheet from './InventorySheet'
import { ToolHits } from './ToolHits'
import { SideView } from './VehiclePhoto'

const rw: VehicleInventory = {
  schema: 'vehicle-inventory/1', id: 'rw', label: 'Rüstwagen',
  sides: [{ id: 'links', label: 'Links', w: 2000, h: 1000 }, { id: 'rechts', label: 'Rechts', w: 2000, h: 1000 }],
  places: [
    { label: 'Rolladen vorne', side: 'links', frame: [0.1, 0.2, 0.2, 0.6], items: [{ label: 'Tauchpumpe', at: [0.2, 0.5] }, { label: 'Kiste mit: Ziehfix / Keile' }] },
    { label: 'Rolladen rechts', side: 'rechts', frame: [0.5, 0.2, 0.2, 0.6], items: [{ label: 'Ziehhaken', at: [0.6, 0.5] }] },
    { label: 'Heck', items: [{ label: 'Bolzenschneider' }] },
  ],
}
const [front] = rw.places
const phone = { current: false }
vi.mock('../../lib/inventory', async () => ({ ...(await vi.importActual<typeof import('../../lib/inventory')>('../../lib/inventory')), useInventory: () => [rw] }))
vi.mock('../../lib/useIsPhone', async () => ({ ...(await vi.importActual<typeof import('../../lib/useIsPhone')>('../../lib/useIsPhone')), useIsPhone: () => phone.current }))

/** where the arrow's tip is on the photo and whether it comes from below – the one shape drawn with a transform */
const arrow = () => {
  const path = document.querySelector('svg path[transform]')
  if (!path) return null
  const [x, y, , flip] = path.getAttribute('transform')!.match(/-?[\d.]+/g)!.map(Number)
  return { tip: [x, y], fromBelow: flip < 0 }
}

beforeEach(() => { phone.current = false })
afterEach(cleanup)

describe('the arrow', () => {
  const draw = (item?: InventoryItem, frame = front.frame) => {
    const place = { ...front, frame }
    render(<SideView vehicle={{ ...rw, places: [place] }} side={rw.sides[0]} place={place} item={item} />)
  }
  it('points at the tool', () => {
    draw(front.items[0])
    expect(arrow()).toEqual({ tip: [400, 500], fromBelow: false })
  })
  it('points at the edge of the compartment while a tool has no point: its middle is another tool’s place', () => {
    draw(front.items[1])
    expect(arrow()).toEqual({ tip: [400, 200], fromBelow: false })
  })
  it.each<[string, Frame, number]>([
    ['under a box on the roof', [0.1, 0.02, 0.2, 0.1], 120],
    ['inside a locker as tall as the photo', [0.1, 0.02, 0.2, 0.96], 810],
  ])('comes from below where the photo ends above the compartment: %s', (_, frame, y) => {
    draw(front.items[1], frame)
    expect(arrow()).toEqual({ tip: [400, y], fromBelow: true })
  })
})

describe('«Geräte»', () => {
  const open = () => render(<InventorySheet onClose={() => {}} />)
  const search = (q: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: q } })

  it('stays one sheet from the vehicle to the tool, and goes back one level at a time', () => {
    open()
    fireEvent.click(within(screen.getByAltText('Rüstwagen, Links').parentElement!).getByRole('button', { name: 'Rolladen vorne' }))
    expect(arrow()).toBeNull()
    fireEvent.click(screen.getByText('Tauchpumpe'))
    expect(arrow()).toEqual({ tip: [400, 500], fromBelow: false })
    expect(screen.getByText('Kiste mit: Ziehfix / Keile')).toBeTruthy()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Rüstwagen' }))
    expect(screen.getByText('Heck')).toBeTruthy()
  })
  it('shows the best hit at once, another on a tap, and the vehicle again when the search is emptied', () => {
    open()
    search('zieh')
    expect(arrow()).toEqual({ tip: [400, 200], fromBelow: false })
    fireEvent.click(screen.getByText('Ziehhaken'))
    expect(arrow()).toEqual({ tip: [1200, 500], fromBelow: false })
    search('')
    expect(arrow()).toBeNull()
    expect(screen.getByText('Heck')).toBeTruthy()
  })
  it('shows a phone one side at a time, and what has no photo under both', () => {
    phone.current = true
    open()
    expect(screen.queryByText('Rolladen rechts')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Rechts' }))
    expect(screen.getByText('Rolladen rechts')).toBeTruthy()
    fireEvent.click(screen.getByText('Heck'))
    expect(screen.getByText('Von diesem Fach fehlt noch ein Foto')).toBeTruthy()
    expect(screen.getByText('Bolzenschneider')).toBeTruthy()
  })
})

it('unfolds one hit on Material in its row and hands the tool over to be recorded', () => {
  const onRecord = vi.fn()
  render(<ToolHits hits={findTools([rw], 'zieh')} label="Auf den Fahrzeugen" onRecord={onRecord} />)
  fireEvent.click(screen.getByText('Ziehhaken'))
  fireEvent.click(screen.getByText('Ziehfix'))
  expect(document.querySelectorAll('svg path[transform]')).toHaveLength(1)
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Als Material erfassen' }))
  expect(onRecord).toHaveBeenCalledWith('Ziehfix', rw)
})
