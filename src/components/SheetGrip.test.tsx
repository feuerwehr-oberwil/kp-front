// @vitest-environment jsdom
// The phone sheet's drag follows the finger with `height` on the sheet itself – never an inherited
// custom property, which restyled the whole sheet per move (KP phone, 29.11.2026: 153 elements,
// ~12.5 ms a frame at CPU ÷4) – and leaves nothing inline behind for the snap to fight.
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SheetGrip } from './SheetGrip'

const phone = (matches: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({
  matches, media: query, addEventListener: () => {}, removeEventListener: () => {},
}))

beforeEach(() => { HTMLElement.prototype.setPointerCapture = () => {} })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const mount = () => {
  const { container } = render(<div className="ctx"><SheetGrip /></div>)
  const sheet = container.querySelector<HTMLElement>('.ctx')!
  sheet.getBoundingClientRect = () => ({ height: 300 }) as DOMRect
  return { sheet, grip: container.querySelector('.sheet-grip')! }
}

it('a drag on a phone sizes the sheet by its own height, and takes it off on release', () => {
  phone(true)
  const { sheet, grip } = mount()
  fireEvent.pointerDown(grip, { clientY: 500, pointerId: 1 })
  fireEvent.pointerMove(grip, { clientY: 480, pointerId: 1 })
  expect(sheet.style.height).toBe('320px')
  fireEvent.pointerMove(grip, { clientY: 450, pointerId: 1 })
  expect(sheet.style.height).toBe('350px')
  expect(sheet.style.getPropertyValue('--sheet-h')).toBe('')
  fireEvent.pointerUp(grip, { clientY: 450, pointerId: 1 })
  // up 50px: the snap took it (full), and no inline height stays to override it
  expect(sheet.style.height).toBe('')
  expect(sheet.classList.contains('sheet-full')).toBe(true)
})

it('on a tablet the side card keeps the stylesheet\'s height while its header is dragged', () => {
  phone(false)
  const { sheet, grip } = mount()
  fireEvent.pointerDown(grip, { clientY: 500, pointerId: 1 })
  fireEvent.pointerMove(grip, { clientY: 480, pointerId: 1 })
  expect(sheet.style.height).toBe('')
  fireEvent.pointerUp(grip, { clientY: 480, pointerId: 1 })
})
