// @vitest-environment jsdom
// The search's «Objekte» group says why it has nothing at all – a missing catalogue is a
// standing state, said in place, not a sticky toast on the map (toast diet, 17.11.2026).
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KarteSearch } from './KarteSearch'
import { appConfig } from '../../config/appConfig'
import { parseCoordinate } from '../../lib/coordParse'
import type { LngLat } from '../../types'

afterEach(cleanup)
const C = appConfig.copy.karte
const CENTER: LngLat = [7.5547, 47.5133]
const search = (objectsNote: string | null, query = '', onPickCoord: (at: LngLat) => void = () => {}) => render(
  <KarteSearch query={query} coord={parseCoordinate(query)} center={CENTER} hits={[]} nearest={[]} addresses={[]} addrState="idle" objectsNote={objectsNote}
    onPickObject={() => {}} onPickAddress={() => {}} onPickCoord={onPickCoord} />,
)

describe('KarteSearch · no catalogue', () => {
  it('says the catalogue is missing in the objects group, instead of «kein Objekt»', () => {
    search(C.noCatalogue, 'Schloss')
    expect(screen.getByRole('status').textContent).toBe(C.noCatalogue)
    expect(screen.queryByText(C.searchNoObject)).toBeNull()
  })
  it('says nothing of the kind while the catalogue is there', () => {
    search(null, 'Schloss')
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText(C.searchNoObject)).toBeTruthy()
  })
})

it.each([true, false])('labels only the cached object group (sheet: %s)', inSheet => {
  render(<KarteSearch inSheet={inSheet} fromDevice query="Schloss" coord={null} center={CENTER} hits={[]} nearest={[]}
    addresses={[{ label: 'Schlossgasse 9', lat: 47, lng: 7 }]} addrState="ok"
    onPickObject={() => {}} onPickAddress={() => {}} onPickCoord={() => {}} />)
  expect(screen.getByText(C.deviceObjects)).toBeTruthy()
  expect(screen.getByText(C.searchAddresses)).toBeTruthy()
  expect(screen.getByText('Schlossgasse 9')).toBeTruthy()
})

it('does not say «kein Objekt» while the catalogue is still loading', () => {
  render(<KarteSearch query="Schloss" coord={null} center={CENTER} hits={[]} nearest={[]} addresses={[]} addrState="idle" objectsLoading
    onPickObject={() => {}} onPickAddress={() => {}} onPickCoord={() => {}} />)
  expect(screen.queryByText(C.searchNoObject)).toBeNull()
})

describe('KarteSearch · typed coordinates', () => {
  it('shows one row under «Koordinaten» and nothing of the address search, and a tap picks the point', () => {
    const onPickCoord = vi.fn()
    search(null, '2608086 1264369', onPickCoord)
    expect(screen.getByRole('listbox', { name: C.searchCoords })).toBeTruthy()
    const rows = screen.getAllByRole('option')
    expect(rows).toHaveLength(1)
    // LV95 as the app prints it, WGS84 under it, the distance from the middle of the map
    expect(rows[0].textContent).toMatch(/LV95 2.608.086 \/ 1.264.369WGS84 47\.53000, 7\.5460\d[\d.,]+ km/)
    expect(screen.getByText(C.searchCoordsHint)).toBeTruthy()
    for (const gone of [C.searchObjects, C.searchAddresses, C.searchNoObject, C.searchFoot]) expect(screen.queryByText(gone)).toBeNull()
    fireEvent.click(rows[0])
    expect(onPickCoord).toHaveBeenCalledWith(parseCoordinate('2608086 1264369'))
  })
})
