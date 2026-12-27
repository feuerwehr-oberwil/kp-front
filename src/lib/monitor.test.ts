import { describe, expect, it } from 'vitest'
import { readAlarmText } from './monitor'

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
