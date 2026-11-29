// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { idsOf, keptId, keptIds, useEndSelectionOnArm, usePruneSelection } from './pruneSelection'

describe('keptId / keptIds', () => {
  const ids = idsOf([{ id: 'a' }, { id: 'b' }])

  it('keeps an id whose object exists and drops one that went', () => {
    expect(keptId('a', ids)).toBe('a')
    expect(keptId('gone', ids)).toBeNull()
    expect(keptId(null, ids)).toBeNull()
  })

  it('answers the same group when nothing went, a new one without the gone ids otherwise', () => {
    const sel = ['a', 'b']
    expect(keptIds(sel, ids)).toBe(sel)
    expect(keptIds(['a', 'gone', 'b'], ids)).toEqual(['a', 'b'])
  })
})

/** a surface's selection as state, with the two rules on it – one kind of object, or two that
 *  share one group (the Lage's entities and drawings) */
function useSurface(objects: { id: string }[], tool: string, init: { one: string | null; many: string[] }, second?: { objects: { id: string }[]; many: string[] }) {
  const [one, setOne] = useState(init.one)
  const [many, setMany] = useState(init.many)
  const [one2, setOne2] = useState<string | null>(null)
  const [many2, setMany2] = useState(second?.many ?? [])
  usePruneSelection({ objects, one, setOne, many, setMany }, second && { objects: second.objects, one: one2, setOne: setOne2, many: many2, setMany: setMany2 })
  useEndSelectionOnArm(tool, 'pan', () => { setOne(null); setMany([]) })
  return { one, many, one2, many2, select: setOne }
}

describe('usePruneSelection', () => {
  it('keeps what exists after a doc change and drops what went', () => {
    const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' }
    const { result, rerender } = renderHook((p: { objects: { id: string }[] }) => useSurface(p.objects, 'pan', { one: null, many: ['a', 'b', 'c'] }),
      { initialProps: { objects: [a, b, c] } })
    rerender({ objects: [a, b] })
    expect(result.current).toMatchObject({ one: null, many: ['a', 'b'] })
  })

  it('drops a single selection whose object went', () => {
    const { result, rerender } = renderHook((p: { objects: { id: string }[] }) => useSurface(p.objects, 'pan', { one: 'b', many: [] }),
      { initialProps: { objects: [{ id: 'a' }, { id: 'b' }] } })
    rerender({ objects: [{ id: 'a' }] })
    expect(result.current.one).toBeNull()
  })

  // a marker selected as it is placed, a render before its commit lands
  it('does not drop a selection the doc has not caught up with yet – only a doc change prunes', () => {
    const objects = [{ id: 'a' }]
    const { result } = renderHook(() => useSurface(objects, 'pan', { one: null, many: [] }))
    act(() => { result.current.select('new') })
    expect(result.current.one).toBe('new')
  })

  // the marquee's own rule: a box that catches one object selects it alone
  it('turns a group left with one member into that member\'s single selection', () => {
    const { result, rerender } = renderHook((p: { objects: { id: string }[] }) => useSurface(p.objects, 'pan', { one: null, many: ['a', 'b'] }),
      { initialProps: { objects: [{ id: 'a' }, { id: 'b' }] } })
    rerender({ objects: [{ id: 'a' }] })
    expect(result.current).toMatchObject({ one: 'a', many: [] })
  })

  it('…also a group another cleanup already cut to one in the same change', () => {
    const { result, rerender } = renderHook((p: { objects: { id: string }[] }) => useSurface(p.objects, 'pan', { one: null, many: ['a'] }),
      { initialProps: { objects: [{ id: 'a' }, { id: 'b' }] } })
    rerender({ objects: [{ id: 'a' }] })
    expect(result.current).toMatchObject({ one: 'a', many: [] })
  })

  it('counts a group across both kinds: the lone survivor may be of the other kind', () => {
    const line = { id: 'l' }
    const { result, rerender } = renderHook((p: { ents: { id: string }[] }) => useSurface(p.ents, 'pan', { one: null, many: ['a'] }, { objects: [line], many: ['l'] }),
      { initialProps: { ents: [{ id: 'a' }] } })
    expect(result.current).toMatchObject({ many: ['a'], many2: ['l'] })
    rerender({ ents: [] })
    expect(result.current).toMatchObject({ one: null, many: [], one2: 'l', many2: [] })
  })
})

describe('useEndSelectionOnArm', () => {
  it('ends the selection when a tool is armed, never at the rest tool', () => {
    const objects = [{ id: 'a' }]
    const { result, rerender } = renderHook((p: { tool: string }) => useSurface(objects, p.tool, { one: 'a', many: [] }),
      { initialProps: { tool: 'pan' } })
    expect(result.current.one).toBe('a')
    rerender({ tool: 'line' })
    expect(result.current.one).toBeNull()
  })
})
