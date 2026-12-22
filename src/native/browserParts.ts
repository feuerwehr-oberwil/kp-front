// What the web code expects of a browser and an app's own page does not have. WebKit gives
// capacitor:// pages no service worker and no Cache Storage; the Swift proxy keeps the copies
// instead. The stand-ins here speak to it, so the web code stays the same in both places.
// Imported first by src/native/main.
import { appFetch } from './fetch'
import { proxy } from './proxy'

const own = (url: string) => {
  const full = new URL(url, location.href)
  return full.protocol === location.protocol && full.host === location.host ? full.pathname + full.search : full.href
}
const address = (key: string) => key.startsWith('/') ? `${location.protocol}//${location.host}${key}` : key
const urlOf = (request: RequestInfo | URL) => own(request instanceof Request ? request.url : String(request))

const openCache = (name: string) => ({
  match: (request: RequestInfo | URL) => proxy.entry(urlOf(request), name),
  keys: async () => (await proxy.keys(name)).map((key) => ({ url: address(key) })),
  delete: async (request: RequestInfo | URL) => (await proxy.remove(name, { urls: [urlOf(request)] })) > 0,
})
const cacheStorage = {
  open: (name: string) => Promise.resolve(openCache(name)),
  has: async (name: string) => (await proxy.caches()).includes(name),
  keys: async () => (await proxy.caches()).filter((name) => !name.startsWith('tile:')),
  delete: async (name: string) => (await proxy.remove(name)) > 0,
  match: (request: RequestInfo | URL, options?: { cacheName?: string }) => proxy.entry(urlOf(request), options?.cacheName),
}

/** The worker's place in the page: it takes who is signed in, and brings a tapped alarm or widget. */
class WorkerStandIn extends EventTarget {
  readonly controller = {
    postMessage: (message: { type?: string }) => { if (message.type === 'kp-media-auth') void proxy.session(message).catch(() => {}) },
  }
  readonly ready = Promise.resolve({ active: this.controller, showNotification: () => Promise.resolve() })
  getRegistration = () => this.ready
  getRegistrations = () => Promise.resolve([])
}
const worker = new WorkerStandIn()

/** The app was opened for something: the same message a tapped notification sends (public/sw-notify.js). */
export function openTarget(target: string) {
  worker.dispatchEvent(new MessageEvent('message', { data: { type: 'kp-notification-click', target } }))
}

const define = (on: object, name: string, value: unknown) => { Object.defineProperty(on, name, { configurable: true, value }) }
define(window, 'fetch', appFetch(window.fetch.bind(window)))
define(window, 'caches', cacheStorage)
define(navigator, 'serviceWorker', worker)
