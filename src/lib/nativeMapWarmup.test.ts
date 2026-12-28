// @vitest-environment jsdom
// Native warmup waits for worker control and downloads untouched station layers on sign-in.
import { expect, it, vi } from 'vitest'
import { startNativeMapWarmup } from './nativeMapWarmup'

vi.mock('./deploymentConfig', () => ({
  subscribeDeploymentConfig: () => () => {},
  referenceLayersFromConfig: () => [
    { visible: false, geojson: '/api/reference/geo:one?v=2' },
    { visible: false, geojson: '/api/reference/geo:two' },
    { tiles: ['https://example.invalid/live'] },
  ],
}))

it('warms hidden layers at the render URL and retries a failed file on reconnect', async () => {
  const sw = Object.assign(new EventTarget(), { controller: null as object | null })
  const fetcher = vi.fn().mockResolvedValue(new Response('ok')).mockResolvedValueOnce(new Response(null, { status: 503 }))
  vi.stubGlobal('navigator', { serviceWorker: sw, onLine: true })
  vi.stubGlobal('fetch', fetcher)
  const stop = startNativeMapWarmup()
  try {
    expect(fetcher).not.toHaveBeenCalled()
    sw.controller = {}
    sw.dispatchEvent(new Event('controllerchange'))
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      '/api/reference/geo:one?v=2&form=c1', '/api/reference/geo:two?form=c1', '/api/reference/geo:one?v=2&form=c1',
    ]))
  } finally { stop(); vi.unstubAllGlobals() }
})
