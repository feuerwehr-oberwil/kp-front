// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import { ClearableInput } from './ClearableInput'
import { WrapField } from './WrapField'

afterEach(cleanup)

it('shows the whole text over the one-line field, which stays the control', () => {
  const onChange = vi.fn(), onCommit = vi.fn()
  const field = (value: string) => (
    <WrapField className="kv-val" value={value}><ClearableInput className="kv-val" value={value} onChange={onChange} onCommit={onCommit} /></WrapField>
  )
  const { container, rerender } = render(field('Wärmebild Wasser'))
  const text = container.querySelector('.wf-text')!
  expect(text.textContent).toBe('Wärmebild Wasser')
  expect(text.getAttribute('aria-hidden')).toBe('true')
  const box = screen.getByRole<HTMLInputElement>('textbox')
  box.focus()
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(onCommit).toHaveBeenLastCalledWith('Wärmebild Wasser')
  fireEvent.click(screen.getByRole('button', { name: appConfig.copy.clear }))
  expect(onChange).toHaveBeenLastCalledWith('')
  rerender(field(''))
  expect(container.querySelector('.wf-text')).toBeNull()
})
