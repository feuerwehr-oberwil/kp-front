import { expect, it } from 'vitest'
import { eventDay } from './words'

it('names the month on a date tile only when it is not the present one', () => {
  const now = Date.parse('2030-09-20T12:00:00Z')
  expect(eventDay('2030-09-29T19:30:00+02:00', now)).toMatchObject({ day: '29', month: null })
  expect(eventDay('2030-10-06', now).month).toBe('Okt')
  expect(eventDay('2031-09-02', now).month).toBe('Sep')
})
