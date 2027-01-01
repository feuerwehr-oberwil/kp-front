// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MapControls, type MapControlsProps } from './MapControls'
import { personsOverview } from '../lib/personsOverview'
import { magazinCrew } from '../lib/attendanceOrt'
import { liveValue } from '../lib/liveValue'
import type { Person } from '../types'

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
  weather: { on: false }, readings: null, persons: { overview, go: () => {} }, magazin: [],
  ...over,
}) as MapControlsProps
const chip = () => screen.queryByRole('button', { name: /Personenübersicht zeigen/ })

describe('MapControls · the «Personen» chip', () => {
  it('stands in the chip row while a counted symbol is on the picture', () => {
    render(<MapControls {...props({})} />)
    expect(chip()?.closest('.wb-botleft')).toBeTruthy()
  })

  it('is a cell of the building\'s card, which still says who is not rescued when the facts are closed', () => {
    const buildingInfo = { registers: 'on', gwr: null, gwr_status: 'none', plants: [{ kind: 'pv', label: null, power_kw: 35.6, since: null }], pv_status: 'ok', object: null, visit: null }
    render(<MapControls {...props({ buildingInfo: buildingInfo as unknown as MapControlsProps['buildingInfo'] })} />)
    const card = chip()!.closest('.wb-join')!
    expect(card.querySelectorAll('button')).toHaveLength(2)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(card.textContent).toBe('PV 35.6 kWPersonen·2nicht gerettet')
  })

  // closing the facts on the press narrows the row and moves the cell away before the finger lifts
  it('opens over the open facts: the press leaves them, the click swaps the two', () => {
    const buildingInfo = { registers: 'on', gwr: null, gwr_status: 'none', plants: [{ kind: 'pv', label: null, power_kw: 35.6, since: null }], pv_status: 'ok', object: null, visit: null }
    render(<MapControls {...props({ buildingInfo: buildingInfo as unknown as MapControlsProps['buildingInfo'] })} />)
    fireEvent.click(chip()!.closest('.wb-join')!.querySelector('button')!)
    fireEvent.pointerDown(chip()!)
    expect(screen.getByRole('dialog', { name: 'Gebäude' })).toBeTruthy()
    fireEvent.click(chip()!)
    expect(screen.getAllByRole('dialog').map((d) => d.getAttribute('aria-label'))).toEqual(['Personenübersicht'])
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

/* The «Magazin» chip: who the Anwesenheit has there, to read and nothing else. */
describe('MapControls · the «Magazin» chip', () => {
  const block = (to?: string) => [{ from: '2027-01-01T20:00:00Z', to }]
  const entry = (displayNameSnapshot: string, ort: 'scene' | 'station', to?: string) =>
    ({ status: to ? 'left' as const : 'present' as const, displayNameSnapshot, ort, intervals: block(to) })
  const on = { active: true, updatedAt: '2027-01-01T00:00:00Z' }
  const people: Person[] = [
    { id: 'a', displayName: 'Beispiel Anna', rank: 'fwm', ...on }, { id: 'b', displayName: 'Muster Beat', rank: 'lt', ...on },
    { id: 'c', displayName: 'Probe Carla', ...on }, { id: 'd', displayName: 'Test Dario', ...on },
  ]
  const magazin = magazinCrew({
    a: entry('Beispiel Anna', 'station'), b: entry('Muster Beat', 'station'), c: entry('Probe Carla', 'scene'),
    d: entry('Test Dario', 'station', '2027-01-01T21:00:00Z'), gast: entry('Gast Emil', 'station'),
  }, people)
  const button = () => screen.queryByRole('button', { name: /Magazin/ })

  it('counts who is here and at the Magazin, and lists them by rank with nothing to tap', () => {
    render(<MapControls {...props({ persons: null, magazin })} />)
    expect(button()?.textContent).toBe('Magazin3')
    fireEvent.click(button()!)
    const list = screen.getByRole('dialog', { name: 'Im Magazin' })
    expect([...list.querySelectorAll('.list-row-title')].map((t) => t.textContent)).toEqual(['Muster Beat', 'Beispiel Anna', 'Gast Emil'])
    expect(list.querySelector('button, input')).toBeNull()
  })

  it('the first tap on it, or from it to «Personen», keeps its target', () => {
    render(<MapControls {...props({ magazin })} />)
    for (const [from, to, opens] of [[chip, button, 'Im Magazin'], [button, chip, 'Personenübersicht']] as const) {
      if (!screen.queryByRole('dialog')) fireEvent.click(from()!)
      const open = screen.getByRole('dialog')
      fireEvent.pointerDown(to()!)
      expect(screen.getByRole('dialog')).toBe(open)
      fireEvent.click(to()!)
      expect(screen.getAllByRole('dialog').map((d) => d.getAttribute('aria-label'))).toEqual([opens])
    }
  })

  it('is gone while nobody is there, and in a Wiedergabe', () => {
    render(<MapControls {...props({ persons: null })} />)
    expect(document.querySelector('.wb-botleft')).toBeNull()
    cleanup()
    render(<MapControls {...props({ persons: null, magazin, replayActive: true })} />)
    expect(button()).toBeNull()
  })

  it('gives its place on a phone to the radar, once that stands there', async () => {
    const weather = { on: true, radarOn: true, layer: {}, radar: null, playback: { picked: liveValue<string | null>(null) } } as MapControlsProps['weather']
    render(<MapControls {...props({ persons: null, magazin, isPhone: true, weather })} />)
    expect(button()).not.toBeNull()
    await waitFor(() => expect(button()).toBeNull())
    expect(document.querySelector('.wb-botleft')?.childElementCount).toBe(1)
  })
})
