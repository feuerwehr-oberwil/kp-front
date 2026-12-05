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
})
