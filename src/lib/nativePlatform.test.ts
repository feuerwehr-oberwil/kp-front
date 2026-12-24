// @vitest-environment jsdom
// Verify boot uses the lazy entry only inside a native WebView.
import { afterEach, expect, it, vi } from 'vitest'
import { bootNativeApp } from './nativePlatform'

const loaded = vi.hoisted(() => vi.fn())
vi.mock('./native/index', () => { loaded(); return {} })
afterEach(() => {
  loaded.mockClear()
  vi.unstubAllGlobals()
})

it('skips the native entry in a browser, including a web Capacitor shim', async () => {
  await bootNativeApp()
  vi.stubGlobal('Capacitor', { isNativePlatform: () => false })
  await bootNativeApp()
  expect(loaded).not.toHaveBeenCalled()
})

it('loads the native entry on a tablet', async () => {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  await bootNativeApp()
  expect(loaded).toHaveBeenCalledOnce()
})
