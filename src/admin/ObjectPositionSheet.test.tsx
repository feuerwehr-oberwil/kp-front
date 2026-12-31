// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { forwardRef, type ReactNode } from 'react'
import { appConfig } from './adminAppConfig'
import { clearAllDrafts } from '../lib/draftKeep'
import { searchPlaces, setObjectPosition } from './stationDataApi'
import type { ObjectWithPlans } from '../lib/incidents'

vi.mock('react-map-gl/maplibre', () => ({
  default: forwardRef<unknown, { children?: ReactNode }>(function MapStandIn(props, _ref) {
    return <div data-testid="map">{props.children}</div>
  }),
  Marker: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Source: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Layer: () => null,
  NavigationControl: () => null,
  useControl: () => null,
}))
vi.mock('../components/MapAttribution', () => ({ QuietAttributionControl: () => null }))
vi.mock('../lib/maplibreWorker', () => ({}))
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), apiGet: vi.fn(() => new Promise(() => {})) }))
vi.mock('./stationDataApi', async (orig) => ({
  ...(await orig<typeof import('./stationDataApi')>()),
  searchPlaces: vi.fn(() => Promise.resolve([])),
  setObjectPosition: vi.fn(() => Promise.resolve({})),
}))

const { default: ObjectPositionSheet } = await import('./ObjectPositionSheet')
const C = appConfig.copy.admin.objects
afterEach(() => { cleanup(); clearAllDrafts() })

const object = { id: 'o1', name: 'ARA Birsig', lat: 47.5, lng: 7.55, outline: 'auto', plans: [] } as unknown as ObjectWithPlans
const open = (obj = object, onClose = () => {}) => render(<ObjectPositionSheet object={obj} onClose={onClose} onSaved={() => {}} />)
const outline = (label: string) => screen.getByRole('button', { name: new RegExp(`^${label}`) })

// UX pattern sweep 29.11.2026, block 28: the ✕, a tap beside, Esc and back threw the corrected
// pin and outline away; they are kept until «Abbrechen»
describe('ObjectPositionSheet · the draft', () => {
  it('keeps a picked outline through the ✕ and gives it back on the next open', () => {
    const onClose = vi.fn()
    const first = open(object, onClose)
    fireEvent.click(outline(C.posOutlineNone))
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.closeDialog }))
    expect(onClose).toHaveBeenCalledOnce()
    first.unmount()
    open()
    expect(outline(C.posOutlineNone).getAttribute('aria-pressed')).toBe('true')
  })

  it('drops it on «Abbrechen»', () => {
    const first = open()
    fireEvent.click(outline(C.posOutlineNone))
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.admin.common2.cancel }))
    first.unmount()
    open()
    expect(outline(C.posOutlineAuto).getAttribute('aria-pressed')).toBe('true')
  })

  it('is a fresh sheet once the object was saved somewhere else since', () => {
    const first = open()
    fireEvent.click(outline(C.posOutlineNone))
    first.unmount()
    open({ ...object, lat: 47.51 } as ObjectWithPlans)
    expect(outline(C.posOutlineAuto).getAttribute('aria-pressed')).toBe('true')
  })
})

it('a register search without an answer is not «kein Treffer»: it says so and asks again', async () => {
  vi.mocked(searchPlaces).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  open()
  fireEvent.change(screen.getByPlaceholderText(C.posSearch), { target: { value: 'Hauptstrasse 3' } })
  expect(await screen.findByText(C.posSearchFailed)).toBeTruthy()
  const asked = vi.mocked(searchPlaces).mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: appConfig.copy.admin.common.retry }))
  await vi.waitFor(() => expect(searchPlaces).toHaveBeenCalledTimes(asked + 1))
})

// owner picks 24.12.2026: coordinates typed into the register search move the pin, as a tap does
describe('ObjectPositionSheet · typed coordinates', () => {
  it('shows one row and does not ask the register; a tap moves the pin and writes no address', async () => {
    vi.mocked(searchPlaces).mockClear()
    open()
    fireEvent.change(screen.getByPlaceholderText(C.posSearch), { target: { value: '2608086 1264369' } })
    const row = screen.getByRole('option', { name: /LV95 2.608.086 \/ 1.264.369/ })
    expect(screen.getByText(appConfig.copy.karte.searchCoordsHint)).toBeTruthy()
    await act(() => new Promise((r) => setTimeout(r, 300))) // longer than the wait before a register search
    expect(vi.mocked(searchPlaces)).not.toHaveBeenCalled()
    fireEvent.click(row)
    expect(screen.queryByRole('option')).toBeNull()
    expect(screen.getByText(/Punkt von Hand gesetzt: 47\.5\d+, 7\.54\d+/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: C.posSave }))
    const [, body] = vi.mocked(setObjectPosition).mock.calls[0]
    expect(body.lat).toBeCloseTo(47.53, 4)
    expect(body.lng).toBeCloseTo(7.546, 4)
    expect(body).not.toHaveProperty('address')
  })
})
