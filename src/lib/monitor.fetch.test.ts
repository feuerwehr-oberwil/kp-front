// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { fetchMonitor } from './monitor'

afterEach(() => { vi.unstubAllGlobals(); window.history.replaceState(null, '', '/') })

it('asks without the link session from /terminal too', async () => {
  const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'))
  vi.stubGlobal('fetch', fetched)
  window.history.replaceState(null, '', '/terminal')
  await fetchMonitor()
  expect(new Headers(fetched.mock.calls[0][1]?.headers).get('X-Incident-Link')).toBe('off')
})
