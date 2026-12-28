// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { glideRow, revealShift } from './rowGlide'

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

describe('glideRow', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('lets go of the list where the finger has it, and leaves nothing on the elements', () => {
    let next: FrameRequestCallback = () => {}
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { next = f; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => { next = () => {} })
    const port = document.createElement('div'), list = document.createElement('div'), row = document.createElement('div')
    list.append(row); port.append(list); document.body.append(port)
    Object.defineProperty(row, 'offsetHeight', { value: 300 })
    glideRow({ port, list, row, before: { height: 100, scrollTop: 0 } })
    next(0); next(100)
    expect(parseFloat(row.style.height)).toBeGreaterThan(100)
    port.scrollTop = 42
    port.dispatchEvent(new Event('touchmove'))
    next(200)
    expect([row.style.cssText, port.style.cssText, port.scrollTop]).toEqual(['', '', 42])
    port.remove()
  })
})
