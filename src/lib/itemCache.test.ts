import { describe, expect, it } from 'vitest'
import { itemCache } from './itemCache'

describe('itemCache', () => {
  it('builds once per item and key – a new key or an edited item builds again, the rest stay', () => {
    const get = itemCache<{ id: string }, string>()
    let builds = 0
    const build = (s: string) => () => { builds++; return s }
    const a = { id: 'a' }, b = { id: 'b' }
    expect(get(a, 'k1', build('a1'))).toBe('a1')
    expect(get(b, 'k1', build('b1'))).toBe('b1')
    expect(get(a, 'k1', build('x'))).toBe('a1')
    expect(builds).toBe(2)
    expect(get(a, 'k2', build('a2'))).toBe('a2')
    const edited = { ...b }
    expect(get(edited, 'k1', build('b2'))).toBe('b2')
    expect(get(b, 'k1', build('x'))).toBe('b1')
    expect(builds).toBe(4)
  })
})
