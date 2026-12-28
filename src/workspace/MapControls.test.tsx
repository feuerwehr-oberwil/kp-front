// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MapControls, type MapControlsProps } from './MapControls'
import { personsOverview } from '../lib/personsOverview'

afterEach(cleanup)

/* The Karte's chip row and the «Personen» chip (24.12.2026): it shows by itself while a counted
 * symbol stands on the picture, and never in a Wiedergabe – a past picture is not the count of now. */

const overview = personsOverview(
  [{ id: 'a', entity: { id: 'a', kind: 'symbol', layer: 'taktisch', coord: [7.55, 47.51], symbol: 'VKF Rettungen', count: 2 } }],
  { plan: (id) => id, storey: String, karte: 'Karte' },
)
// only what the chip row reads: no Gebäude, no weather, no «Messungen», the Ebenen panel shut
const props = (over: Partial<MapControlsProps>) => ({
  mapUI: true, mapUtility: false, isPhone: false, displayWeather: null, weatherStale: false, replayActive: false, panel: null,
  coord: { mode: 'off' }, georefMode: { planId: null }, buildingInfo: null, buildingFirst: { autoOpen: false, markRead: () => {} },
  weather: { on: false }, readings: null, persons: { overview, go: () => {} },
  ...over,
}) as MapControlsProps
const chip = () => screen.queryByRole('button', { name: /Personenübersicht zeigen/ })

describe('MapControls · the «Personen» chip', () => {
  it('stands in the chip row while a counted symbol is on the picture', () => {
    render(<MapControls {...props({})} />)
    expect(chip()?.closest('.wb-botleft')).toBeTruthy()
  })

  it('is not drawn in a Wiedergabe', () => {
    render(<MapControls {...props({ replayActive: true })} />)
    expect(chip()).toBeNull()
    expect(document.querySelector('.wb-botleft')).toBeNull()
  })

  it('draws no row while no counted symbol stands', () => {
    render(<MapControls {...props({ persons: { overview: { groups: [], open: 0, points: [] }, go: () => {} } })} />)
    expect(document.querySelector('.wb-botleft')).toBeNull()
  })
})
