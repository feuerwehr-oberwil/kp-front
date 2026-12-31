import { expect, it } from 'vitest'
import { mapIsOnMe } from './ownPosition'

it('is on me while the dot stands in the middle of the screen, at any zoom', () => {
  const me: [number, number] = [7.55, 47.51]
  const near: [number, number] = [7.55004, 47.51] // about 3 m east
  expect(mapIsOnMe(null, { center: me, zoom: 17, bearing: 0 })).toBe(false)
  expect(mapIsOnMe(me, { center: me, zoom: 17, bearing: 0 })).toBe(true)
  expect(mapIsOnMe(me, { center: near, zoom: 16, bearing: 0 })).toBe(true)
  expect(mapIsOnMe(me, { center: near, zoom: 20, bearing: 0 })).toBe(false)
})
