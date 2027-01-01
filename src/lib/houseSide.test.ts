import { expect, it } from 'vitest'
import { sideRows } from './houseSide'

const item = (y: number, open = true) => ({ y, h: 32, open })

it('a row stands level with its spot, and close ones under each other in the order of their spots', () => {
  expect(sideRows([item(300)], 0, 600)).toEqual([300])
  const [low, high] = sideRows([item(310), item(300)], 0, 600)
  expect(high).toBe(300)
  expect(low).toBe(340)
})

it('the last rows stay above the lower edge', () => {
  const rows = sideRows([item(590), item(595), item(598)], 0, 600)
  expect(rows).toEqual([504, 544, 584])
})

it('without room for all, the open storey’s get the rows and the others stand on their spot', () => {
  const rows = sideRows([item(10, false), item(20), item(30, false), item(40)], 0, 80)
  expect([rows[0], rows[2]]).toEqual([null, null])
  expect(rows[1]).toBe(20)
  expect(rows[3]).toBe(60)
})

it('more on the open storey than there is room for: as many rows as fit, none over another', () => {
  const rows = sideRows(Array.from({ length: 20 }, (_, i) => item(i)), 100, 400).filter((y) => y != null)
  expect(rows).toEqual([116, 156, 196, 236, 276, 316, 356])
})

it('one too tall for what is left does not take the row of a shorter one', () => {
  const rows = sideRows([item(0), { ...item(1), h: 90 }, item(2)], 0, 100)
  expect(rows[1]).toBeNull()
  expect(rows[2]).not.toBeNull()
})
