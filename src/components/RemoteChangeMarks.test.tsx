// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { Entity } from '../types'
import type { RemoteChanges } from '../lib/remoteChanges'
import { RemoteChangeMarks } from './RemoteChangeMarks'
import { tagPlace } from '../lib/remoteTagPlace'

// a map of 100 × 100 px where a coordinate IS its pixel
const map = {
  on: () => {}, off: () => {}, getBounds: () => '', getBearing: () => 0,
  getContainer: () => ({ clientWidth: 100, clientHeight: 100 }), project: ([x, y]: [number, number]) => ({ x, y }),
}
vi.mock('react-map-gl/maplibre', () => ({
  useMap: () => ({ current: { getMap: () => map } }), Layer: () => null,
  Source: ({ children }: { children: ReactNode }) => <>{children}</>, Marker: ({ children, anchor }: { children: ReactNode; anchor?: string }) => <div data-anchor={anchor}>{children}</div>,
}))
let now: RemoteChanges = { held: false, items: [] }
vi.mock('../lib/remoteChanges', async (real) => ({ ...(await real<typeof import('../lib/remoteChanges')>()), useRemoteChanges: () => now }))
afterEach(cleanup)

const show = (items: RemoteChanges['items'], visible = true, held = false, stands?: [number, number]) => {
  now = { held, items }
  const entities = items.map(({ id, to }) => ({ id, kind: 'symbol', layer: 'taktisch', coord: stands ?? to }) as unknown as Entity)
  render(<RemoteChangeMarks entities={entities} layers={[]} isVisible={() => visible} />)
}
const added = { key: 'k', id: 'n', name: 'Drehleiter', by: 'Telefon EL' }

it('names a moved symbol and its device, and points to a new one outside the picture', () => {
  show([{ ...added, key: 'm', id: 'm', name: 'TLF 1', from: [10, 10], to: [50, 50] }, { ...added, to: [900, 50] }])
  expect(screen.getByText('TLF 1 verschoben').nextSibling?.textContent).toBe('Telefon EL')
  expect(screen.getByText('Neu: Drehleiter').nextSibling?.textContent).toBe('Telefon EL · ausserhalb der Karte')
})

it('a vehicle that took its docked Trupp along: one word, on the side without the Trupp’s name', () => {
  const entities = [{ id: 'v', kind: 'vehicle', coord: [30, 50] }, { id: 't', kind: 'team', coord: [32, 50], dockedTo: 'v' }] as unknown as Entity[]
  now = { held: false, items: [
    { ...added, key: 'v', id: 'v', name: 'TLF 1', from: [10, 50], to: [30, 50] }, { ...added, key: 't', id: 't', name: 'Trupp 1', from: [12, 50], to: [32, 50] },
  ] }
  render(<RemoteChangeMarks entities={entities} layers={[]} isVisible={() => true} />)
  expect(screen.queryByText('Trupp 1 verschoben')).toBeNull()
  expect(screen.getByText('TLF 1 verschoben').closest('[data-anchor]')!.getAttribute('data-anchor')).not.toBe('left')
})

it('the name stands beside its symbol where there is room, else above or below it', () => {
  const at = (x: number, y: number, trupp: boolean, w = 1180, phone = false) => tagPlace({ x, y }, w, trupp, phone)
  expect(at(600, 400, false).anchor).toBe('left') // to the right of the symbol
  expect(at(1000, 400, false).anchor).toBe('right')
  expect(at(600, 400, true).anchor).toBe('right')
  expect(at(200, 400, true).anchor).toBe('bottom-left') // above: the nav rail is on the left
  expect(at(200, 150, true).anchor).toBe('top-left')
  // a Trupp under the nav rail: its name starts beside the rail, not below it
  expect(40 + at(40, 400, true).offset[0]).toBe(120)
  // a phone is too narrow for a name on either side
  expect(at(250, 400, false, 390, true).anchor).toBe('bottom-right')
})

it('goes when a hand here moved the symbol on', () => {
  show([{ ...added, from: [10, 10], to: [50, 50] }], true, false, [70, 70])
  show([{ ...added, to: [900, 50] }], true, false, [50, 50])
  expect(screen.queryByText(/Drehleiter/)).toBeNull()
})

it('draws nothing for a move from outside the picture to outside it', () => {
  show([{ ...added, from: [-50, 50], to: [900, 50] }])
  expect(screen.queryByText(/Drehleiter/)).toBeNull()
})

it('says nothing about a new symbol in the picture, one on a hidden Ebene, or while somebody writes', () => {
  show([{ ...added, to: [50, 50] }])
  show([{ ...added, to: [900, 50] }], false)
  show([{ ...added, to: [900, 50] }], true, true)
  expect(screen.queryByText(/Drehleiter/)).toBeNull()
})
