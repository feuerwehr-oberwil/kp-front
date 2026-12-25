import { describe, expect, it } from 'vitest'
import { revealShift } from './rowGlide'

describe('revealShift – how far a list scrolls for a row that opened', () => {
  // a port from 0 to 600
  it.each([
    ['fits: the list stays', 100, 300, 0],
    ['too low: just as far as it lacks', 400, 300, 100],
    ['taller than the port: its head stops at the top', 200, 900, 200],
    ['its head was cut off at the top', -40, 300, -40],
  ])('%s', (_, top, height, shift) => {
    expect(revealShift(top, height, 0, 600)).toBe(shift)
  })

  it('counts from below what covers the top', () => {
    expect(revealShift(300, 600, 80, 600)).toBe(220)
  })
})
