// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { besideChips, useBesideChips } from './useBesideChips'

describe('the action bar beside the chip row', () => {
  it('stays in the middle while the chips end before it', () => {
    expect(besideChips(590, 330, 400, 960)).toEqual({ shift: 0, raise: false })
  })
  it('moves right by what the chips reach into it', () => {
    expect(besideChips(590, 330, 518, 960)).toEqual({ shift: 101, raise: false })
  })
  it('goes one line up where the view bar leaves no room on the right', () => {
    expect(besideChips(512, 330, 518, 820)).toEqual({ shift: 0, raise: true })
  })
})

it('fits the bar again when the chip row appears after the selection', async () => {
  const width = (el: Element) => (el.className === 'chip' ? { left: 100, right: 518, width: 418 } : { left: 425, right: 755, width: 330 }) as DOMRect
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return width(this) })
  const bar = document.body.appendChild(document.createElement('div'))
  Object.defineProperty(bar, 'offsetWidth', { value: 330 })
  const { unmount } = renderHook(() => useBesideChips({ current: bar }))
  expect(bar.style.getPropertyValue('--beside-x')).toBe('0px')
  const row = document.body.appendChild(document.createElement('div'))
  row.className = 'wb-botleft'
  row.innerHTML = '<div class="chip"></div>'
  await waitFor(() => expect(bar.style.getPropertyValue('--beside-x')).toBe('101px'))
  unmount(); rect.mockRestore(); bar.remove(); row.remove()
})
