// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { Entity } from '../types'
import type { RemoteChanges } from '../lib/remoteChanges'
import { RemoteChangeMarks } from './RemoteChangeMarks'

// a map of 100 × 100 px where a coordinate IS its pixel
const map = {
  on: () => {}, off: () => {}, getBounds: () => '', getBearing: () => 0,
  getContainer: () => ({ clientWidth: 100, clientHeight: 100 }), project: ([x, y]: [number, number]) => ({ x, y }),
}
vi.mock('react-map-gl/maplibre', () => ({
  useMap: () => ({ current: { getMap: () => map } }), Layer: () => null,
  Source: ({ children }: { children: ReactNode }) => <>{children}</>, Marker: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
let now: RemoteChanges = { held: false, still: false, items: [] }
vi.mock('../lib/remoteChanges', async (real) => ({ ...(await real<typeof import('../lib/remoteChanges')>()), useRemoteChanges: () => now }))
afterEach(cleanup)

const show = (items: RemoteChanges['items'], visible = true, held = false, stands?: [number, number]) => {
  now = { held, still: false, items }
  const entities = items.map(({ id, to }) => ({ id, kind: 'symbol', layer: 'taktisch', coord: stands ?? to }) as unknown as Entity)
  render(<RemoteChangeMarks entities={entities} layers={[]} isVisible={() => visible} />)
}
const added = { key: 'k', id: 'n', name: 'Drehleiter', by: 'Telefon EL' }

it('names a moved symbol and its device, and points to a new one outside the picture', () => {
  show([{ ...added, key: 'm', id: 'm', name: 'TLF 1', from: [10, 10], to: [50, 50] }, { ...added, to: [900, 50] }])
  expect(screen.getByText('TLF 1 verschoben').nextSibling?.textContent).toBe('Telefon EL')
  expect(screen.getByText('Neu: Drehleiter').nextSibling?.textContent).toBe('Telefon EL · ausserhalb der Karte')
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
