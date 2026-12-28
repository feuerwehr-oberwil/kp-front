// @vitest-environment jsdom
//
// A crop nobody framed by hand follows the Lage: after the way to another surface and back, and
// for the next print. A crop framed by hand stays.
import { useImperativeHandle, useState, type Ref } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type MapEvent = { target: unknown; originalEvent?: unknown }
type MapProps = { ref?: Ref<unknown>; initialViewState: Record<string, unknown>; onLoad: (e: MapEvent) => void; onMoveEnd: (e: MapEvent) => void }
const map = vi.hoisted(() => ({ props: null as unknown, target: null as unknown }))
vi.mock('react-map-gl/maplibre', () => {
  // the start view counts at the mount only, as in the library
  function FakeMap(p: MapProps) {
    const [initialViewState] = useState(p.initialViewState)
    map.props = { ...p, initialViewState }
    useImperativeHandle(p.ref, () => ({ getMap: () => map.target }))
    return null
  }
  return { default: FakeMap, Marker: () => null, Source: () => null, Layer: () => null }
})
vi.mock('../lib/maplibreWorker', () => ({}))
vi.mock('../lib/draw', async (orig) => ({ ...(await orig<typeof import('../lib/draw')>()), ensureHatchImages: () => {} }))
vi.mock('../lib/reportPdfDirect', async (orig) => ({ ...(await orig<typeof import('../lib/reportPdfDirect')>()), downloadDirectReportPdf: vi.fn(async () => {}) }))
vi.mock('../lib/incidents', async (orig) => ({ ...(await orig<typeof import('../lib/incidents')>()), getIncidentMeta: vi.fn(async () => ({ text: 'Brand' })) }))
vi.mock('../lib/replay', async (orig) => ({ ...(await orig<typeof import('../lib/replay')>()), loadReplay: vi.fn(async () => ({ events: [] })) }))

import { ReportPreflight } from './ReportPreflight'
import { downloadDirectReportPdf } from '../lib/reportPdfDirect'
import { appConfig } from '../config/appConfig'
import { rapportKept } from './useReportPlace'
import type { Entity } from '../types'
import type { ReportMeta, SaveReportMeta } from '../lib/workspace'

const P = appConfig.copy.preflight
type Props = React.ComponentProps<typeof ReportPreflight>
const props = () => map.props as MapProps

beforeEach(() => {
  const el = document.createElement('div')
  map.target = {
    getZoom: () => 17, getCenter: () => ({ lng: 7.55, lat: 47.51 }), getContainer: () => el, project: () => ({ x: 0, y: 0 }),
    getBounds: () => ({ getWest: () => 7.54, getSouth: () => 47.5, getEast: () => 7.56, getNorth: () => 47.52 }),
    touchZoomRotate: { disableRotation: () => {} }, on: () => {}, off: () => {}, triggerRepaint: () => {}, setMissingStyleImageResolver: () => {},
    fitBounds: () => props().onMoveEnd({ target: map.target }), zoomIn: () => props().onMoveEnd({ target: map.target }), zoomOut: () => {},
  }
})
afterEach(() => { cleanup(); rapportKept.forget(); vi.clearAllMocks() })

let blob: ReportMeta
const save: SaveReportMeta = (write) => { blob = typeof write === 'function' ? write(blob) : write }
const open = () => {
  const view = render(<ReportPreflight
    incident={{ id: 'follow-1', title: 'Zimmerbrand', address: null, started_at: '2026-12-25T02:31:00.000Z', closed_at: null } as unknown as Props['incident']}
    reportMeta={blob} events={[]} trupps={[]} annotatedPlanCount={0} truppCount={0} attendanceCount={1} mittelCount={1} mapContentCount={1}
    scene={{ entities: [{ id: 'a', kind: 'symbol', symbol: 'person', label: 'a', coord: [7.55, 47.51] } as unknown as Entity], drawings: [], layers: [], byName: {}, center: [7.55, 47.51], view: { center: [7.55, 47.51], zoom: 16 } } as unknown as Props['scene']}
    onSaveMeta={save} onComplete={async () => true} />)
  act(() => { props().onLoad({ target: map.target }) })
  return view
}
const follows = () => screen.getByRole('group', { name: P.framingFollows }).querySelector('[aria-pressed="true"], [aria-checked="true"]')?.textContent
const print = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: P.pdfFull })) })
  const ask = screen.queryByRole('alertdialog')
  if (ask) await act(async () => { fireEvent.click([...ask.querySelectorAll('button')].find((b) => b.textContent === P.pdfFull)!) })
  await vi.waitFor(() => expect(downloadDirectReportPdf).toHaveBeenCalled())
}
beforeEach(() => { blob = { summary: 'Gelöscht', einsatzleiter: 'Muster Anna', endedAt: '2026-12-25T04:00:00.000Z', kontaktpersonNone: true, rueckmeldungNone: true } })

it('a crop that follows the Lage follows again after another surface and after a print', async () => {
  const first = open()
  const on = follows()
  first.unmount()
  const second = open()
  expect(follows()).toBe(on)
  expect(props().initialViewState).toHaveProperty('bounds')
  await print()
  expect(blob.krokiPrint).toBeDefined()
  expect(blob.krokiPrint?.view).toBeUndefined()
  // the paper itself shows the crop on screen
  expect(vi.mocked(downloadDirectReportPdf).mock.calls[0][0].draft.options.krokiView?.zoom).toBe(17)
  second.unmount()
  rapportKept.forget()
  open()
  expect(follows()).toBe(on)
})

it.each([
  ['a pan', () => { act(() => { props().onMoveEnd({ target: map.target, originalEvent: {} }) }) }],
  ['«+»', () => { fireEvent.click(screen.getByRole('button', { name: appConfig.copy.nav.zoomIn })) }],
])('a crop framed by hand (%s) stays, on this device and with the print', async (_how, frame) => {
  const first = open()
  const on = follows()
  frame()
  expect(follows()).not.toBe(on)
  first.unmount()
  open()
  expect(follows()).not.toBe(on)
  expect(props().initialViewState).toMatchObject({ zoom: 17 })
  await print()
  expect(blob.krokiPrint?.view).toMatchObject({ zoom: 17 })
})
