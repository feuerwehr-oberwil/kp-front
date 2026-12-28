// @vitest-environment jsdom
// A width on <html> restyles the whole page when it changes, and a layout read right after it pays
// for that on the spot. So a rail's width goes out with the commit, before anything measures, and a
// twin that mounts in the commit the old rail leaves in keeps it.
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ToolRail } from '../components/ToolRail'
import { appConfig } from '../config/appConfig'
import { stubMatchMedia } from '../test/dom.test-utils'
import { claimRootVar, setRootVar } from './rootVar'

const width = (name: string) => document.documentElement.style.getPropertyValue(name)
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.documentElement.removeAttribute('style') })

it('the release of the one that went leaves the width of the one that came', () => {
  const first = claimRootVar('--vrail-w', '64px')
  const twin = claimRootVar('--vrail-w', '64px')
  first()
  expect(width('--vrail-w')).toBe('64px')
  twin()
  expect(width('--vrail-w')).toBe('')
})

it('writes only what says something else', () => {
  const set = vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty')
  setRootVar('--rail-w', '60px')
  setRootVar('--rail-w', '60px')
  expect(set).toHaveBeenCalledTimes(1)
})

it('a surface switch publishes its rail and view bar before the first measurement', () => {
  stubMatchMedia(() => false)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  const rail = (surface: string) => <ToolRail key={surface} className={surface} primary={appConfig.copy.primarySymbol}
    tools={appConfig.copy.mapTools} active="select" onPick={() => {}} controls={<button>+</button>} />
  const log: string[] = []
  const proto = CSSStyleDeclaration.prototype
  const { setProperty, removeProperty } = proto
  vi.spyOn(proto, 'setProperty').mockImplementation(function (this: CSSStyleDeclaration, ...a) { if (a[0].startsWith('--')) log.push('write'); setProperty.apply(this, a) })
  vi.spyOn(proto, 'removeProperty').mockImplementation(function (this: CSSStyleDeclaration, n) { if (n.startsWith('--')) log.push('write'); return removeProperty.call(this, n) })
  const read = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => { log.push('read'); return read(el) })
  const box = Element.prototype.getBoundingClientRect
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { log.push('read'); return box.call(this) })

  const { rerender } = render(rail('map'))
  rerender(rail('plan')) // each surface has been open once: its bar's width is known
  log.length = 0
  rerender(rail('map'))
  expect(log).toContain('read')
  expect(log.slice(log.indexOf('read'))).not.toContain('write')
  expect([width('--vrail-w'), width('--view-bar-w')]).toEqual(['60px', '0px'])
  rerender(<></>)
  expect([width('--vrail-w'), width('--view-bar-w')]).toEqual(['', ''])
})
