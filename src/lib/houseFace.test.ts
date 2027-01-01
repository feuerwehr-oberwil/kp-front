// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { BoardAnno, BoardTool } from '../types'
import { useHouseSwitch } from './houseFace'

const symbol = (id: string, floor = 1): BoardAnno => ({ id, kind: 'symbol', floor, x: 0.5, y: 0.5 })
const start = () => {
  const leave = vi.fn(), comeBack = vi.fn()
  let now = { tool: 'pan' as BoardTool, shown: true, settled: true, annos: [symbol('old')], leave, comeBack }
  const { rerender, result } = renderHook((p: typeof now) => useHouseSwitch(p), { initialProps: now })
  return { leave, comeBack, result, set: (p: Partial<typeof now>) => { now = { ...now, ...p }; rerender(now) } }
}

it('comes back with what was placed, once its details are closed', () => {
  const { leave, comeBack, set } = start()
  set({ tool: 'symbol', settled: false })
  expect(leave).toHaveBeenCalledOnce()
  set({ shown: false })
  set({ tool: 'pan', annos: [symbol('old'), symbol('new', 3)] }) // placed, and selected
  expect(comeBack).not.toHaveBeenCalled()
  set({ settled: true })
  expect(comeBack.mock.calls).toEqual([[[symbol('new', 3)]]])
  // later work on the sheets does not open it again
  set({ settled: false }); set({ settled: true })
  expect(comeBack).toHaveBeenCalledOnce()
})

it.each<BoardTool>(['line', 'text', 'resource'])('stays on the sheets after «%s», also when it follows a symbol', (tool) => {
  const { comeBack, set } = start()
  set({ tool: 'symbol', settled: false }); set({ shown: false }); set({ tool }); set({ tool: 'pan', settled: true })
  expect(comeBack).not.toHaveBeenCalled()
})

it('a visit that was ended stays on the sheets', () => {
  const { comeBack, result, set } = start()
  set({ tool: 'symbol', settled: false }); set({ shown: false })
  result.current.stay()
  set({ tool: 'pan', settled: true })
  expect(comeBack).not.toHaveBeenCalled()
})
