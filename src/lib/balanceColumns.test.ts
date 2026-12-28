import { describe, expect, it } from 'vitest'
import { balanceColumns } from './balanceColumns'

const cols = (heights: number[], n: number) => balanceColumns(heights, n, (h) => h)

describe('balanceColumns', () => {
  it('keeps the order down the columns and the tallest column as short as it can be', () => {
    expect(cols([4, 1, 10, 2, 10], 4)).toEqual([[4, 1], [10], [2], [10]])
    expect(cols([5, 5, 5, 5, 5, 5], 3)).toEqual([[5, 5], [5, 5], [5, 5]])
    expect(cols([1, 10, 2, 3], 3)).toEqual([[1], [10], [2, 3]])
  })

  it('leaves no column empty, and draws none without an item', () => {
    expect(cols([10, 1, 1], 3)).toEqual([[10], [1], [1]])
    expect(cols([3, 2], 4)).toEqual([[3], [2]])
    expect(cols([], 4)).toEqual([])
  })
})
