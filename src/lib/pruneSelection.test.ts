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

/** a surface's selection as state, with the two rules on it */
function useSurface(objects: { id: string }[], tool: string, init: { one: string | null; many: string[] }) {
  const [one, setOne] = useState(init.one)
  const [many, setMany] = useState(init.many)
  const slot = { one, setOne, many, setMany }
  usePruneSelection(objects, slot)
  useEndSelectionOnArm(tool, 'pan', slot)
  return { one, many, select: setOne }
}

describe('usePruneSelection', () => {
  it('keeps what exists after a doc change and drops what went', () => {
    const a = { id: 'a' }, b = { id: 'b' }
    const { result, rerender } = renderHook((p: { objects: { id: string }[] }) => useSurface(p.objects, 'pan', { one: 'b', many: ['a', 'b'] }),
      { initialProps: { objects: [a, b] } })
    expect(result.current).toMatchObject({ one: 'b', many: ['a', 'b'] })
    rerender({ objects: [a] })
    expect(result.current).toMatchObject({ one: null, many: ['a'] })
  })

  // a marker selected as it is placed, a render before its commit lands
  it('does not drop a selection the doc has not caught up with yet – only a doc change prunes', () => {
    const objects = [{ id: 'a' }]
    const { result } = renderHook(() => useSurface(objects, 'pan', { one: null, many: [] }))
    act(() => { result.current.select('new') })
    expect(result.current.one).toBe('new')
  })
})

describe('useEndSelectionOnArm', () => {
  it('ends the selection when a tool is armed, never at the rest tool', () => {
    const objects = [{ id: 'a' }]
    const { result, rerender } = renderHook((p: { tool: string }) => useSurface(objects, p.tool, { one: 'a', many: ['a'] }),
      { initialProps: { tool: 'pan' } })
    expect(result.current).toMatchObject({ one: 'a', many: ['a'] })
    rerender({ tool: 'line' })
    expect(result.current).toMatchObject({ one: null, many: [] })
  })
})
