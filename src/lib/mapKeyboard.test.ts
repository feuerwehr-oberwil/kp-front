// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import type { Map as MlMap } from 'maplibre-gl'
import { describe, expect, it, vi } from 'vitest'
import { useMapKeyboardBackstop } from './mapKeyboard'

const fakeMap = () => {
  const keyboard = { enable: vi.fn(), disable: vi.fn() }
  return { map: { keyboard } as unknown as MlMap, keyboard }
}

describe('useMapKeyboardBackstop', () => {
  it('reopens the map keys after a commit in which the focused field went away', () => {
    const { map, keyboard } = fakeMap()
    const field = document.createElement('input')
    document.body.append(field)
    field.focus()
    const h = renderHook(() => useMapKeyboardBackstop(() => map))
    expect(keyboard.disable).toHaveBeenCalledTimes(1)
    field.remove()
    h.rerender()
    expect(keyboard.enable).toHaveBeenCalledTimes(1)
  })

  it('does nothing without a map', () => {
    expect(() => renderHook(() => useMapKeyboardBackstop(() => null))).not.toThrow()
  })
})
