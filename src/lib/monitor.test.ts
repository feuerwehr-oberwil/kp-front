import { describe, expect, it } from 'vitest'
import { readAlarmText, routeBounds } from './monitor'

it('frames the way together with the place', () => {
  expect(routeBounds([[7.5, 47.5], [7.6, 47.4]], [7.7, 47.6])).toEqual([7.5, 47.4, 7.7, 47.6])
})

describe('readAlarmText', () => {
  it('takes the marching order apart from the message', () => {
    expect(readAlarmText('Meldung: Rauch aus Dachstock\nAusrückeordnung: 1. TLF → 2. Hubretter → 3. PIO'))
      .toEqual({ lines: ['Meldung: Rauch aus Dachstock'], order: ['TLF', 'Hubretter', 'PIO'] })
  })
  it('leaves every other text as it is and drops an empty message', () => {
    expect(readAlarmText('Meldung: -\nZufahrt A → B\n\nSeite 1. OG')).toEqual({ lines: ['Zufahrt A → B', 'Seite 1. OG'], order: [] })
    expect(readAlarmText(null)).toEqual({ lines: [], order: [] })
  })
})
