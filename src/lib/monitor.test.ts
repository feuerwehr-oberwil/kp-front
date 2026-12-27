import { describe, expect, it } from 'vitest'
import { newsPages, readAlarmText, routeBounds } from './monitor'

it('frames the way together with the place', () => {
  expect(routeBounds([[7.5, 47.5], [7.6, 47.4]], [7.7, 47.6])).toEqual([7.5, 47.4, 7.7, 47.6])
})

it('puts a long Mitteilung on several pages and loses no word', () => {
  const long = Array.from({ length: 200 }, (_, i) => `Wort${i}`).join(' ')
  const pages = newsPages([{ title: 'A', text: 'Kurz', at: '' }, { title: 'B', text: long, at: '' }, { title: 'C', text: null, at: '' }])
  expect(pages.map((p) => p.item)).toEqual([0, 1, 1, 1, 1, 2])
  expect(pages.filter((p) => p.item === 1).map((p) => p.text).join(' ')).toBe(long)
  expect(newsPages([{ title: 'A', text: Array(30).fill('Zeile').join('\n'), at: '' }]).length).toBeGreaterThan(1)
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
