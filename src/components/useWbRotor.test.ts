// @vitest-environment jsdom
import type React from 'react'
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { BoardAnno } from '../types'
import { boardGeometry, floorGrid } from '../lib/floorArrangement'
import { rotationRun } from '../lib/shapes'
import { useWbRotor } from './useWbRotor'

it("a Rotation's end pulled over the next storey stops at its own edge, and the other end stays", () => {
  const W = 1000, geo = boardGeometry(true, [1, 0], 2, floorGrid({ count: 2, tileAR: 1, room: { w: 2024, h: 1044 }, stackW: 500 }))
  const show = vi.fn<(id: string, p: Partial<BoardAnno>) => void>()
  const rot: BoardAnno = { id: 'r', kind: 'shape', shape: 'rotation', floor: 1, x: 0.6, y: 0.5, sizeN: 0.4, aspect: 0.25, rotation: 0 }
  const toClient = (f: number | undefined, x: number, y: number) => ({ x: geo.mapX(f, x) * W, y: geo.mapY(f, y) * 2 * W })
  const { result } = renderHook(() => useWbRotor({
    tool: 'pan', readOnly: false, annos: [rot], inkTap: { current: null }, geo, sW: W, rotN: { runN: 0.3, w: { min: 0.02, max: 0.2 }, maxN: 5 },
    toNorm: (x, y) => geo.toStack(x / W, y / (2 * W)), toClient, boardUnit: () => ({ w: W }),
    pushPast: vi.fn(), show, land: () => ({}), emit: vi.fn(), activeId: 'gebaeude',
  }))
  const at = toClient(1, 0.6, 0.5), grip = document.createElement('div')
  grip.setPointerCapture = () => {}
  grip.getBoundingClientRect = () => new DOMRect(at.x, at.y, 0, 0)
  grip.className = 'wb-anno'
  const ev = (x: number, y: number) => ({ currentTarget: grip, stopPropagation() {}, pointerId: 1, clientX: x, clientY: y }) as unknown as React.PointerEvent
  const half = rotationRun(0.4, 0.25) / 2
  act(() => { result.current.rotDown(ev(at.x, at.y), 'r', 'endB') })
  act(() => { result.current.rotMove(ev(toClient(0, 0.5, 0.5).x, at.y)) })
  const p = show.mock.lastCall![1], run = rotationRun(p.sizeN!, p.aspect) / 2
  expect(p.x! - run).toBeCloseTo(0.6 - half, 2)
  expect(p.x! + run).toBeCloseTo(1, 2)
  expect([p.rotation, p.y]).toEqual([0, expect.closeTo(0.5, 5)])
})
