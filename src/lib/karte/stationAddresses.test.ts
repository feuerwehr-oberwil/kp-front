import { describe, expect, it } from 'vitest'
import { matchAddresses } from './stationAddresses'

describe('device address lookup', () => {
  const rows: Parameters<typeof matchAddresses>[0] = [
    ['Hauptstrasse', '12a', '1234', 'Dorf', 46, 7],
    ['Hauptstrasse', '120', '1234', 'Dorf', 46, 7],
    ['Allschwilerstrasse', '100', '1234', 'Dorf', 46, 7],
    ['Mühleweg', '90', '1234', 'Dorf', 46, 7],
  ]
  it.each([
    ['Hauptstrasse 12', 'Hauptstrasse 12a'], ['hauptstr 12', 'Hauptstrasse 12a'],
    ['Allschwilerstr. 100', 'Allschwilerstrasse 100'], ['muehle 90', 'Mühleweg 90'], ['muhle 90', 'Mühleweg 90'],
  ])('%s supplies a geocoder hit', (query, address) => {
    expect(matchAddresses(rows, query)).toEqual([{ label: address + ', 1234 Dorf', lat: 46, lng: 7 }])
  })
  it('keeps numeric boundaries', () => expect(matchAddresses(rows, 'mühle 9')).toEqual([]))
  it('keeps Bahnhofstrasse 18.1 whole', () => {
    const decimal: typeof rows = [['Bahnhofstrasse', '18.1', '4104', 'Oberwil', 47, 7]]
    for (const number of ['1', '18', '18.2']) expect(matchAddresses(decimal, `Bahnhofstrasse ${number}`)).toEqual([])
    expect(matchAddresses(decimal, 'Bahnhofstrasse 18.1')).toHaveLength(1)
  })

  it('ranks Hauptstrasse 10 nearest Oberwil before applying the limit', () => {
    const towns: typeof rows = [
      ['Hauptstrasse', '10', '4106', 'Therwil', 47.50, 7.55],
      ['Hauptstrasse', '10', '4104', 'Oberwil', 47.515, 7.55],
    ]
    expect(matchAddresses(towns, 'Hauptstrasse 10', 1, [7.55, 47.516])[0]?.label).toContain('Oberwil')
  })

  it('puts the exact house number before a nearer letter suffix', () => {
    const near: typeof rows = [
      ['Allmend', '88a', '4104', 'Oberwil', 47.5150, 7.55],
      ['Allmend', '88', '4104', 'Oberwil', 47.5153, 7.55],
    ]
    expect(matchAddresses(near, 'Allmend 88', 2, [7.55, 47.515]).map(h => h.label)).toEqual(['Allmend 88, 4104 Oberwil', 'Allmend 88a, 4104 Oberwil'])
  })
})
