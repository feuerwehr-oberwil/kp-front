// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useOnceTrue } from './useOnceTrue'

it('runs once per turn to true, with the values of that render', () => {
  const ran: string[] = []
  const h = renderHook(({ on, v }: { on: boolean; v: string }) => useOnceTrue(on, () => ran.push(v)), { initialProps: { on: false, v: 'a' } })
  h.rerender({ on: true, v: 'b' })
  h.rerender({ on: true, v: 'c' })
  expect(ran).toEqual(['b'])
  h.rerender({ on: false, v: 'd' })
  h.rerender({ on: true, v: 'e' })
  expect(ran).toEqual(['b', 'e'])
})
