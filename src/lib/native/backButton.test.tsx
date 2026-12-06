// @vitest-environment jsdom
// Deliver Android back events with an open layer above a plan and a history entry below it.
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useBackLayer } from '../overlays/layer'

const app = vi.hoisted(() => ({
  addListener: vi.fn<(name: string, cb: (event: { canGoBack: boolean }) => void) => void>(),
  exitApp: vi.fn(),
}))
vi.mock('@capacitor/app', () => ({ App: app }))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android' } }))

it('closes the sheet, leaves the plan, walks history, then exits at the root', async () => {
  await import('./backButton')
  const [name, back] = app.addListener.mock.calls[0]
  expect(name).toBe('backButton')
  const close = vi.fn()
  const sheet = renderHook(() => useBackLayer(true, close))
  const plan = vi.fn((event: Event) => event.preventDefault())
  window.addEventListener('kp-native-back', plan, { once: true })
  const history = vi.spyOn(window.history, 'back').mockImplementation(() => {})
  act(() => back({ canGoBack: false }))
  expect(close).toHaveBeenCalledOnce()
  expect(plan).not.toHaveBeenCalled()
  sheet.unmount()
  act(() => back({ canGoBack: false }))
  expect(plan).toHaveBeenCalledOnce()
  expect(app.exitApp).not.toHaveBeenCalled()
  back({ canGoBack: true })
  expect(history).toHaveBeenCalledOnce()
  back({ canGoBack: false })
  expect(app.exitApp).toHaveBeenCalledOnce()
  history.mockRestore()
})
