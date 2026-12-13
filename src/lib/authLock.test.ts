import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTH_LOCK, withAuthLock } from './authLock'

describe('withAuthLock', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('runs the request under the shared lock the service worker takes too', async () => {
    const request = vi.fn((_name: string, run: () => Promise<string>) => run())
    vi.stubGlobal('navigator', { locks: { request } })
    expect(await withAuthLock(async () => 'ok')).toBe('ok')
    expect(request.mock.calls[0][0]).toBe(AUTH_LOCK)
  })

  it('without Web Locks it runs unlocked', async () => {
    vi.stubGlobal('navigator', {})
    expect(await withAuthLock(async () => 'ok')).toBe('ok')
  })
})
