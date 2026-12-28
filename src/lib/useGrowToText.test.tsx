// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { useGrowToText } from './useGrowToText'

function Field({ value }: { value: string }) {
  const ref = useGrowToText()
  return <textarea ref={ref} value={value} readOnly />
}

/** jsdom lays nothing out: the text's height is 20px a line here, the border 2px in all */
const layOut = () => {
  Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLTextAreaElement) { return 20 * this.value.split('\n').length } })
  Object.defineProperty(HTMLTextAreaElement.prototype, 'clientHeight', { configurable: true, get() { return 40 } })
  Object.defineProperty(HTMLTextAreaElement.prototype, 'offsetHeight', { configurable: true, get() { return 42 } })
}
afterEach(() => {
  cleanup()
  for (const k of ['scrollHeight', 'clientHeight', 'offsetHeight'] as const) Reflect.deleteProperty(HTMLTextAreaElement.prototype, k)
})

describe('useGrowToText', () => {
  it('makes the field as tall as its text, border included, and follows the text both ways', () => {
    layOut()
    const view = render(<Field value="eine Zeile" />)
    const el = view.container.querySelector('textarea')!
    expect(el.style.height).toBe('22px')
    view.rerender(<Field value={'eins\nzwei\ndrei'} />)
    expect(el.style.height).toBe('62px')
    view.rerender(<Field value="" />)
    expect(el.style.height).toBe('22px')
  })

  it('lays the page out only for a text that changed, not for a render of the form around it', () => {
    layOut()
    const view = render(<Field value="eine Zeile" />)
    const measured = vi.fn(() => 40)
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', { configurable: true, get: measured })
    view.rerender(<Field value="eine Zeile" />)
    view.rerender(<Field value="eine Zeile" />)
    expect(measured).not.toHaveBeenCalled()
    view.rerender(<Field value="eine Zeile mehr" />)
    expect(measured).toHaveBeenCalledTimes(1)
  })
})
