// @vitest-environment jsdom
//
// The glyphs are on every surface, so a parent that renders must not render them along: counted in
// elements made, because what a skipped render saves is exactly that.
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const made = vi.hoisted(() => [] as unknown[])
vi.mock('react/jsx-dev-runtime', async (orig) => {
  const real = await orig<{ jsxDEV: (...a: unknown[]) => unknown }>()
  return { ...real, jsxDEV: (...a: unknown[]) => { made.push(a[0]); return real.jsxDEV(...a) } }
})

import { RailKey } from '../components/ToolRail'
import { Icon, IconSprite } from './icons'

afterEach(cleanup)

it('a render around them makes no glyph, no sprite and no key hint again – a changed one shows', () => {
  const page = (id: string, k: string) => <main><IconSprite /><button><Icon id={id} className="big" /><RailKey k={k} /></button></main>
  const { container, rerender } = render(page('pen', 'S'))
  expect(made).toEqual(expect.arrayContaining(['symbol', 'use', 'span'])) // the count sees them
  made.length = 0
  rerender(page('pen', 'S'))
  expect(made).toEqual(expect.arrayContaining(['main', 'button']))
  expect(made.filter((t) => ['svg', 'symbol', 'path', 'use', 'span'].includes(t as string))).toEqual([])

  rerender(page('phone', 'P'))
  expect(container.querySelector('button use')!.getAttribute('href')).toBe('#phone')
  expect(container.querySelector('.rail-key')!.textContent).toBe('P')
})
