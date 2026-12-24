// @vitest-environment jsdom
// Deliver Android back events with an open layer above a plan and a history entry below it.
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useBackLayer, useCoveringPage } from '../overlays/layer'
import { useScreenBack } from '../useScreenBack'

const app = vi.hoisted(() => ({
  addListener: vi.fn<(name: string, cb: (event: { canGoBack: boolean }) => void) => void>(),
  minimizeApp: vi.fn(),
}))
vi.mock('@capacitor/app', () => ({ App: app }))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android' } }))

it('closes the sheet, leaves the plan, walks history, then puts the app away at the root', async () => {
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
  expect(app.minimizeApp).not.toHaveBeenCalled()
  back({ canGoBack: true })
  expect(history).toHaveBeenCalledOnce()
  back({ canGoBack: false })
  expect(app.minimizeApp).toHaveBeenCalledOnce()
  history.mockRestore()
})

it('an Einsatz tab steps back to its Karte before Android leaves the app', async () => {
  await import('./backButton')
  const [, back] = app.addListener.mock.calls[0]
  app.minimizeApp.mockClear()
  const toKarte = vi.fn()
  const tab = renderHook(() => useScreenBack(toKarte, { root: true }))
  const chapter = vi.fn()
  const screen = renderHook(() => useScreenBack(chapter))
  act(() => back({ canGoBack: false }))
  expect(chapter).toHaveBeenCalledOnce()
  expect(toKarte).not.toHaveBeenCalled()
  screen.unmount()
  act(() => back({ canGoBack: false }))
  expect(toKarte).toHaveBeenCalledOnce()
  expect(app.minimizeApp).not.toHaveBeenCalled()
  tab.unmount()
  act(() => back({ canGoBack: false }))
  expect(app.minimizeApp).toHaveBeenCalledOnce()
})

it('under a page that covers the app an open sheet keeps still: Back is the page’s, then what opens over it', async () => {
  await import('./backButton')
  const [, back] = app.addListener.mock.calls[0]
  const hidden = vi.fn(), page = vi.fn(), menu = vi.fn()
  const sheet = renderHook(() => useBackLayer(true, hidden))
  const cover = renderHook(({ open }) => { useCoveringPage(open); useScreenBack(open ? page : undefined, { foreground: true }) }, { initialProps: { open: true } })
  act(() => back({ canGoBack: true }))
  expect(page).toHaveBeenCalledOnce()
  const over = renderHook(() => useBackLayer(true, menu))
  act(() => back({ canGoBack: true }))
  expect(menu).toHaveBeenCalledOnce()
  over.unmount()
  expect(hidden).not.toHaveBeenCalled()
  cover.rerender({ open: false })
  act(() => back({ canGoBack: true }))
  expect(hidden).toHaveBeenCalledOnce()
  sheet.unmount()
})
