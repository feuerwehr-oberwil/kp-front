// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { forwardRef, type ReactNode } from 'react'
import { appConfig } from '../config/appConfig'
import { clearAllDrafts } from '../lib/draftKeep'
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
