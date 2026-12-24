import { afterEach, expect, it, vi } from 'vitest'
import { buzz } from './haptics'

afterEach(() => vi.unstubAllGlobals())

it('taps through the iOS app where it is, and vibrates everywhere else', () => {
  const vibrate = vi.fn()
  vi.stubGlobal('navigator', { vibrate })
  buzz()
  expect(vibrate).toHaveBeenCalledExactlyOnceWith(12)
  const native = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('Capacitor', { Plugins: { Feel: { buzz: native } } })
  buzz()
  expect(native).toHaveBeenCalledOnce()
  expect(vibrate).toHaveBeenCalledOnce()
})
