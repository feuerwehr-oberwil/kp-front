import { describe, expect, it } from 'vitest'
import { canonicalJson, carriesChanges, jsonEqual } from './jsonEqual'
import { serverRoundTrip } from './jsonb.test-utils'

describe('jsonEqual — JSON equality without key order', () => {
  const shift = { id: 'sh1', personId: 'p1', from: '2026-09-25T17:00:00Z', to: '2026-09-25T19:00:00Z', meta: { b: 1, a: [{ y: 2, x: 1 }] } }

  it('calls a value and its server round trip equal, at every depth', () => {
    const back = serverRoundTrip(shift)
    expect(JSON.stringify(back)).not.toBe(JSON.stringify(shift)) // the round trip did re-sort
    expect(jsonEqual(shift, back)).toBe(true)
    expect(jsonEqual(back, shift)).toBe(true)
  })

  it('still sees every real difference', () => {
    expect(jsonEqual(shift, { ...shift, to: '2026-09-25T21:00:00Z' })).toBe(false)
    expect(jsonEqual(shift, { ...shift, extra: 1 })).toBe(false)
    expect(jsonEqual({ a: 1 }, { b: 1 })).toBe(false)
    expect(jsonEqual([1, 2], [2, 1])).toBe(false) // arrays keep their order
    expect(jsonEqual([1], [1, 1])).toBe(false)
    expect(jsonEqual({ a: [] }, { a: {} })).toBe(false)
    expect(jsonEqual(null, {})).toBe(false)
    expect(jsonEqual('1', 1)).toBe(false)
    expect(jsonEqual(undefined, null)).toBe(false)
  })

  it('agrees with JSON.stringify on what JSON cannot tell apart', () => {
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true) // an undefined key is an absent key
    expect(jsonEqual([undefined], [null])).toBe(true) // …and an undefined slot is null
    expect(jsonEqual({ n: NaN }, { n: null })).toBe(true)
    expect(jsonEqual(new Date('2026-09-25T17:00:00Z'), '2026-09-25T17:00:00.000Z')).toBe(true)
  })
})

describe('carriesChanges – a third value holds each change between two others', () => {
  const row = (id: string, fields: object = {}) => ({ id, ...fields })

  it.each([
    ['nothing changed', { a: 1 }, { a: 1 }, { a: 2 }, true],
    ['a value, held beside another change', { a: 1 }, { a: 2 }, { a: 2, b: 9 }, true],
    ['a value, not held', { a: 1 }, { a: 2 }, { a: 1 }, false],
    ['a value that the holder changed again', { a: 1 }, { a: 2 }, { a: 3 }, false],
    ['a key dropped, gone', { a: 1, b: 1 }, { a: 1 }, { a: 1 }, true],
    ['a key dropped, still there', { a: 1, b: 1 }, { a: 1 }, { a: 1, b: 1 }, false],
    ['a key dropped, and the holder has other entries under it', { names: { 0: 'EG' } }, {}, { names: { 1: 'OG' } }, false],
    ['a map emptied, and the holder has another entry in it', { names: { 0: 'EG' } }, { names: {} }, { names: { 1: 'OG' } }, true],
    ['a key written with an empty value, missing', {}, { crew: [] }, {}, false],
    ['a whole value dropped, and the holder has another one', { a: 1 }, undefined, { b: 2 }, false],
    ['a row added, held beside the row of another device', [row('r1')], [row('r1'), row('r2')], [row('r9'), row('r2'), row('r1')], true],
    ['a row added, missing', [row('r1')], [row('r1'), row('r2')], [row('r1')], false],
    ['a row added, changed by the holder', [], [row('r2', { n: 1 })], [row('r2', { n: 2 })], false],
    ['a row dropped, gone', [row('r1'), row('r2')], [row('r1')], [row('r1')], true],
    ['a row dropped, still there', [row('r1'), row('r2')], [row('r1')], [row('r1'), row('r2')], false],
    ['a field of a row, and the holder changed another field of it', [row('r1', { a: 1, b: 1 })], [row('r1', { a: 2, b: 1 })], [row('r1', { a: 2, b: 5 })], true],
    ['the key order of the holder', { a: { x: 1, y: 2 } }, { a: { x: 1, y: 3 } }, { a: { y: 3, x: 1 } }, true],
    ['a missing base is an empty one', undefined, [row('r1')], [row('r2'), row('r1')], true],
    ['a list without ids is one fact', { crew: ['a'] }, { crew: ['a', 'b'] }, { crew: ['a', 'b', 'c'] }, false],
    ['a list in another order is one fact', [row('r1'), row('r2')], [row('r2'), row('r1')], [row('r1'), row('r2'), row('r3')], false],
    ['a list with an id twice is one fact', [row('r1'), row('r1')], [row('r1'), row('r1'), row('r2')], [row('r1'), row('r1'), row('r2'), row('r3')], false],
  ])('%s', (_what, base, changed, holder, carried) => {
    expect(carriesChanges(base, changed, holder)).toBe(carried)
  })
})

describe('canonicalJson — one string per value', () => {
  it('writes a value and its server round trip the same', () => {
    const v = { id: 'x', status: 'present', intervals: [{ to: 'b', from: 'a' }] }
    expect(canonicalJson(serverRoundTrip(v))).toBe(canonicalJson(v))
    expect(canonicalJson(serverRoundTrip(v, 'alphabetical'))).toBe(canonicalJson(v))
    expect(canonicalJson({ ...v, status: 'left' })).not.toBe(canonicalJson(v))
  })

  it('has a fixed representation for nested objects while preserving array order and JSON omissions', () => {
    expect(canonicalJson({ z: [{ b: 2, a: 1 }, 3], a: { y: null, x: true }, omitted: undefined }))
      .toBe('{"a":{"x":true,"y":null},"z":[{"a":1,"b":2},3]}')
    expect(canonicalJson(undefined)).toBeUndefined()
  })
})

describe('JSON edge values', () => {
  it.each([
    [{ a: () => 1 }, {}, true],
    [{ a: Symbol('a') }, {}, true],
    [[() => 1, Symbol('a')], [null, null], true],
    [[null, null], [() => 1, Symbol('a')], true],
    [Object.assign(new Array(2), { 1: 1 }), [null, 1], true],
    [[1, 2], [1], false],
    [[], {}, false], [{}, [], false],
    [[], { length: 0 }, false],
    [[1], { 0: 1, length: 1 }, false],
    [{ n: Infinity }, { n: null }, true],
    [null, { toJSON: () => null }, true],
    [{ a: undefined }, { a: 1 }, false],
    [{ a: 1 }, { a: undefined }, false],
    [Object.assign(Object.create({ a: 1 }), { b: 2 }), { a: 1 }, false],
  ])('compares %j and %j as %s', (a, b, equal) => {
    expect(jsonEqual(a, b)).toBe(equal)
    expect(jsonEqual(b, a)).toBe(equal)
  })
})

describe('serverRoundTrip – the key order of the server', () => {
  it('sorts by the length in bytes, as PostgreSQL does: «O₂» (4 bytes) comes after «zzz» (3 bytes)', () => {
    expect(Object.keys(serverRoundTrip({ 'O₂': 1, zzz: 2, CO: 3 }))).toEqual(['CO', 'zzz', 'O₂'])
  })
})
