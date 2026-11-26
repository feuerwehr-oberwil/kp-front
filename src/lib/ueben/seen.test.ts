import { describe, expect, it } from 'vitest'
import { markSeen, reachedSeen, readSeen } from './seen'

/** A Storage that keeps its values in a map, or throws on every call. */
function storage(throws = false): Storage {
  const m = new Map<string, string>()
  const fail = () => { throw new Error('denied') }
  return {
    getItem: (k) => (throws ? fail() : m.get(k) ?? null),
    setItem: (k, v) => (throws ? fail() : void m.set(k, v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    get length() { return m.size },
  }
}

describe('seen', () => {
  it('counts a clip as seen from 90 % of its length', () => {
    expect(reachedSeen(64.7, 72)).toBe(false)
    expect(reachedSeen(64.8, 72)).toBe(true)
    expect(reachedSeen(0, 0)).toBe(false)
  })

  it('remembers seen clips on the device and reads them back', () => {
    const st = storage()
    const once = markSeen(readSeen(st), 'tafel-skizze', st)
    expect(markSeen(once, 'tafel-skizze', st)).toBe(once)
    expect([...readSeen(st)]).toEqual(['tafel-skizze'])
  })

  it('works on without a storage that lets it read or write', () => {
    const st = storage(true)
    expect(readSeen(st).size).toBe(0)
    expect([...markSeen(new Set(), 'tafel-seiten', st)]).toEqual(['tafel-seiten'])
  })

  it('ignores a stored value that is not a list of ids', () => {
    const st = storage()
    st.setItem('kp.ueben.seen', '{"x":1}')
    expect(readSeen(st).size).toBe(0)
  })
})
