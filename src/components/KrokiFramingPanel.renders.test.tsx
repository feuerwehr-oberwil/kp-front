// @vitest-environment jsdom
//
// The Rapport's map preview draws for what it shows, not for what is typed beside it: the sheet
// renders with every key, and the panel is a whole map (~76 markers per key on a busy Einsatz,
// 25.12.2026). Counted at the map element, with the real panel under the real sheet.
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const map = vi.hoisted(() => ({ renders: 0 }))
vi.mock('react-map-gl/maplibre', () => ({
  default: ({ children }: { children?: ReactNode }) => { map.renders++; return <div data-testid="map">{children}</div> },
  Marker: ({ children }: { children?: ReactNode }) => <div data-testid="marker">{children}</div>,
  Source: () => null,
  Layer: () => null,
}))
vi.mock('../lib/maplibreWorker', () => ({}))
vi.mock('../lib/incidents', async (orig) => ({
  ...(await orig<typeof import('../lib/incidents')>()),
  getIncidentMeta: vi.fn(async () => ({ text: '' })),
}))
vi.mock('../lib/replay', async (orig) => ({
  ...(await orig<typeof import('../lib/replay')>()),
  loadReplay: vi.fn(async () => ({ events: [] })),
}))

import { ReportPreflight } from './ReportPreflight'
import { appConfig } from '../config/appConfig'
import type { Entity } from '../types'

afterEach(cleanup)

const P = appConfig.copy.preflight
type Props = React.ComponentProps<typeof ReportPreflight>
const INCIDENT = {
  id: 'i1', title: 'Zimmerbrand', address: null, started_at: '2026-12-25T02:31:00.000Z', closed_at: null,
} as unknown as Props['incident']
const person = (id: string): Entity => ({ id, kind: 'symbol', symbol: 'person', label: id, coord: [7.55, 47.51] }) as unknown as Entity
const none: never[] = []
const byName = {}
const center: [number, number] = [7.55, 47.51]
/** What RapportSurface hands down: a new scene object per render, the same contents in it. */
const sheet = (entities: Entity[], over: Partial<Props> = {}) => (
  <ReportPreflight incident={INCIDENT} reportMeta={{}} events={none} trupps={none}
    annotatedPlanCount={0} truppCount={0} attendanceCount={0} mittelCount={0} mapContentCount={entities.length}
    scene={{ entities, drawings: none, layers: none, byName, center, view: { center, zoom: 16 }, captionMode: 'auto', replay: false } as Props['scene']}
    onSaveMeta={() => {}} onComplete={async () => true} {...over} />
)

it('a key in a field leaves the map preview alone; the Lage and the page shape redraw it', () => {
  const one = [person('a')]
  const { rerender } = render(sheet(one))
  expect(screen.getAllByTestId('marker').length).toBe(1)

  const before = map.renders
  const field = screen.getAllByRole('textbox')[0]
  for (const text of ['Z', 'Zi', 'Zim']) fireEvent.change(field, { target: { value: text } })
  expect((field as HTMLInputElement).value).toBe('Zim')
  // the Einsatz around the sheet renders too, with a scene object of its own each time
  rerender(sheet(one))
  expect(map.renders).toBe(before)

  // …and nothing it shows goes stale: an object set on another device is there at once
  rerender(sheet([...one, person('b')]))
  expect(screen.getAllByTestId('marker').length).toBe(2)
  expect(map.renders).toBeGreaterThan(before)

  const shape = map.renders
  fireEvent.click(screen.getByRole('button', { name: P.krokiLandscape }))
  expect(map.renders).toBeGreaterThan(shape)
})
