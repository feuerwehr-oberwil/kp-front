// Offline register picking uses the entrance and address rule of backend pick_building.
import { expect, it } from 'vitest'
import { pickBuilding } from './stationBuildings'

it('prefers a matching address inside the radius, else the nearest entrance', () => {
  const gwr = { stand: '2026-12-05', floors: 2, flats: 1, year: 1980, period: null, heating: [], heating_date: null, hot_water: [], shelter: null, status: null }
  const register: Parameters<typeof pickBuilding>[0] = {
    generatedAt: gwr.stand, plantsAt: '2026-11-09', maxDistance: 60,
    rows: {
      '1': { gwr, entrances: [[47, 7, 'Weg 1', 'Dorf']], plants: [] },
      '2': { gwr, entrances: [[47.0004, 7, 'Höhe 2', 'Dorf']], plants: [] },
      '3': { gwr, entrances: [[47.001, 7, 'Weg 3', 'Dorf']], plants: [] },
    },
  }
  const at = (address: string) => pickBuilding(register, 47, 7, address, 'de')
  expect(at('Dorf, Hohe 2')?.egid).toBe('2')
  expect(at('Weg 3')?.egid).toBe('1')
  expect(pickBuilding(register, 48, 7, null, 'de')).toBeNull()
})

it('ignores a demolished Mühlegasse 5 in an older device register and marks absent PV data unknown', () => {
  const gwr = { stand: '2026-12-05', floors: null, flats: null, year: null, period: null, heating: [], heating_date: null, hot_water: [], shelter: null, status: null }
  const entrance: [number, number, string, string] = [47.51, 7.55, 'Mühlegasse 5', '4104 Oberwil']
  const card = pickBuilding({
    generatedAt: gwr.stand, plantsAt: null, maxDistance: 60, rows: {
      '409424': { gwr: { ...gwr, heating: ['wood'], status: 'demolished' }, entrances: [entrance], plants: [] },
      '245059863': { gwr: { ...gwr, heating: ['geothermal'] }, entrances: [entrance], plants: [] },
    },
  }, entrance[0], entrance[1], entrance[2], 'de')
  expect(card).toMatchObject({ egid: '245059863', gwr: { heating: ['geothermal'] }, pv_status: 'error' })
})

it('passes over a broken entry on the device and answers with the next building', () => {
  const gwr = { stand: '2026-12-05', floors: 2, flats: 1, year: 1980, period: null, heating: [], heating_date: null, hot_water: [], shelter: null, status: null }
  const rows = {
    '1': { gwr: {}, entrances: [[47, 7, 'Weg 1', 'Dorf']], plants: [] }, '2': null,
    '3': { gwr, entrances: [[47.0002, 7, 'Weg 3', 'Dorf']], plants: [] },
  } as unknown as Parameters<typeof pickBuilding>[0]['rows']
  expect(pickBuilding({ generatedAt: gwr.stand, plantsAt: null, maxDistance: 60, rows }, 47, 7, 'Weg 1', 'de')?.egid).toBe('3')
})
