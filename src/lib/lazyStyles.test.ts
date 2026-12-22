// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installStylesheetRetry } from './lazyStyles'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const links = () => [...document.head.querySelectorAll('link')]

it('a stylesheet that failed is asked for again until it is in; another resource is left alone', () => {
  installStylesheetRetry()
  document.head.innerHTML = '<link rel="stylesheet" href="/assets/View.css"><link rel="icon" href="/icon.png">'
  const [first, icon] = links()
  for (const link of [first, icon]) link.dispatchEvent(new Event('error'))
  vi.advanceTimersByTime(3_000)
  const [second] = links()
  expect(second).not.toBe(first)
  expect(second.getAttribute('href')).toBe('/assets/View.css')
  expect(links()[1]).toBe(icon)

  second.dispatchEvent(new Event('error'))
  vi.advanceTimersByTime(3_000)
  const [third] = links()
  expect(third).not.toBe(second)
  third.dispatchEvent(new Event('load'))
  vi.advanceTimersByTime(60_000)
  expect(links()).toEqual([third, icon])
})
