import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

// public/sw-app-patch.js in a fake worker scope, on the patch the server's own test makes
// (backend/tests/test_app_patches.py writes and checks the fixture): the two halves are pinned to one
// format. The real Workbox and a real browser: e2e/app-patch.spec.ts.

const source = readFileSync(new URL('../../public/sw-app-patch.js', import.meta.url), 'utf8')
const { old, new: next, patch } = JSON.parse(readFileSync(new URL('../../backend/tests/fixtures/app_patch.json', import.meta.url), 'utf8')) as
  { old: Record<string, string>; new: Record<string, string>; patch: string }

const ORIGIN = 'https://station.test'
const PRECACHE = `workbox-precache-v2-${ORIGIN}/`
const PATCH_TYPE = 'application/vnd.kp-front.app-patch'
const APP = `${ORIGIN}/assets/App-dddddddd.js`
const HELP = `${ORIGIN}/assets/help-eeeeeeee.js`

/** What the precache holds of one installed build, as Workbox writes it. */
const installed = (build: string, files: Record<string, string>): [string, string][] => [
  [`${ORIGIN}/index.html?__WB_REVISION__=${build}`, '<html>'],
  ...Object.entries(files).map(([name, text]): [string, string] => [`${ORIGIN}/assets/${name}`, text]),
]
const body = Buffer.from(patch, 'base64')
const patchAnswer = (bytes: Buffer = body) =>
  new Response(Uint8Array.from(bytes), { headers: { 'X-App-Build': 'b2', 'Content-Type': PATCH_TYPE, 'Cache-Control': 'no-store', 'Content-Security-Policy': "script-src 'self'", ETag: '"p"' } })

/** `serves`: the build the server names on its index.html; an older server names none. */
function worker(precached: [string, string][], patches: Record<string, () => Response | Promise<Response>>, serves?: string) {
  const handlers = new Map<string, () => void>()
  const network = vi.fn(async (input: string | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.url
    const build = /^\/app-patch\/(.*)/.exec(url)?.[1]
    if (build === undefined) return new Response(`from the network: ${url}`, { headers: serves && url.endsWith('/index.html') ? { 'X-App-Build': serves } : {} })
    const answer = patches[build]?.() ?? new Response('{"detail":"Not Found"}', { status: 404 })
    const aborted = new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')) }))
    return await Promise.race([answer, aborted])
  })
  const cache = new Map(precached)
  const caches = { open: async (name: string) => (name !== PRECACHE ? { keys: async () => [], match: async () => undefined } : {
    keys: async () => [...cache.keys()].map((url) => new Request(url)),
    match: async (path: string) => {
      const text = cache.get(ORIGIN + path)
      return text === undefined ? undefined : new Response(text, { headers: { 'Content-Type': 'text/javascript', 'Cache-Control': 'public, immutable' } })
    },
  }) }
  const self = {
    kpBuild: 'b2',
    fetch: network as (input: string | Request, init?: RequestInit) => Promise<Response>,
    location: { href: `${ORIGIN}/sw.js`, origin: ORIGIN },
    registration: { scope: `${ORIGIN}/` },
    addEventListener: (type: string, handler: () => void) => { handlers.set(type, handler) },
  }
  new Function('self', 'caches', source)(self, caches)
  const asked = () => network.mock.calls.map(([input]) => (typeof input === 'string' ? input : input.url))
  return { install: () => handlers.get('install')!(), activate: () => handlers.get('activate')!(), load: (url: string) => self.fetch(new Request(url)), asked }
}

describe('sw-app-patch · an installing worker rebuilds what it can', () => {
  it('makes the changed files from the installed ones, with one request for all of them', async () => {
    const w = worker(installed('b1', old), { b1: () => patchAnswer() })
    w.install()
    const app = await w.load(APP)
    expect(await app.text()).toBe(next['App-dddddddd.js'])
    expect(await (await w.load(HELP)).text()).toBe(next['help-eeeeeeee.js'])
    expect(w.asked()).toEqual(['/app-patch/b1'])
    // typed and cached like the file it replaces, under the security headers the server sends now
    expect(Object.fromEntries(app.headers)).toEqual({
      'content-type': 'text/javascript', 'cache-control': 'public, immutable', 'content-security-policy': "script-src 'self'",
    })
  })

  it('loads whole what the patch does not have: a new chunk, a file outside /assets, another origin', async () => {
    const w = worker(installed('b1', old), { b1: () => patchAnswer() })
    w.install()
    const urls = [`${ORIGIN}/assets/Neu-ffffffff.js`, `${ORIGIN}/index.html`, 'https://tiles.test/assets/App-dddddddd.js']
    for (const url of urls) expect(await (await w.load(url)).text()).toBe(`from the network: ${url}`)
  })

  it('fails the install when index.html is of another build, before a patch as well as after it', async () => {
    const index = `${ORIGIN}/index.html`
    for (const [serves, before] of [['b3', APP], ['b3', null], ['b2', APP], [undefined, APP]] as const) {
      const w = worker(installed('b1', old), { b1: () => patchAnswer() }, serves)
      w.install()
      if (before) await w.load(before)
      const got = w.load(index).then((r) => r.text(), (e: Error) => e.message)
      expect(await got).toBe(serves === 'b3' ? 'the server changed its build during this install' : `from the network: ${index}`)
    }
  })

  it('waits for patches once per install, not once per build it still holds', async () => {
    vi.useFakeTimers()
    try {
      const never = () => new Promise<Response>(() => {})
      const w = worker([...installed('b1', old), ...installed('b2', old)], { b1: never, b2: never })
      w.install()
      const app = w.load(APP)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(await (await app).text()).toBe(`from the network: ${APP}`)
      expect(w.asked()).toEqual(['/app-patch/b2', APP])
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks for no patch on a first install', async () => {
    const w = worker([], {})
    w.install()
    await w.load(APP)
    expect(w.asked()).toEqual([APP])
  })

  it.each<[string, () => Response | Promise<Response>]>([
    ['the server does not know the build', () => new Response('{}', { status: 404 })],
    ['an older server answers with its index.html', () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } })],
    ['the request fails', () => Promise.reject(new TypeError('Load failed'))],
    ['the patch ends early', () => patchAnswer(body.subarray(0, body.indexOf('\n') + 4))],
  ])('loads the whole file when %s', async (_case, answer) => {
    const w = worker(installed('b1', old), { b1: answer })
    w.install()
    expect(await (await w.load(APP)).text()).toBe(`from the network: ${APP}`)
    await w.load(HELP)
    expect(w.asked().filter((url) => url.startsWith('/app-patch/'))).toHaveLength(1)
  })

  it('loads the whole file when the result has another checksum', async () => {
    const w = worker(installed('b1', { ...old, 'App-aaaaaaaa.js': old['App-aaaaaaaa.js']!.replace('TLF', 'DLK') }), { b1: () => patchAnswer() })
    w.install()
    expect(await (await w.load(APP)).text()).toBe(`from the network: ${APP}`)
  })

  it('starts from the build that waits, and from the running one where that install never finished', async () => {
    const waiting = () => patchAnswer(Buffer.from(body.toString('latin1').replace('App-aaaaaaaa', 'App-xxxxxxxx'), 'latin1'))
    const w = worker([...installed('b1', old), ...installed('b2', { 'help-cccccccc.js': old['help-cccccccc.js']! })], { b1: () => patchAnswer(), b2: waiting })
    w.install()
    expect(await (await w.load(HELP)).text()).toBe(next['help-eeeeeeee.js'])
    expect(w.asked()).toEqual(['/app-patch/b2'])
    expect(await (await w.load(APP)).text()).toBe(next['App-dddddddd.js'])
    expect(w.asked()).toEqual(['/app-patch/b2', '/app-patch/b1'])
  })

  it('leaves every request alone before the install and after the activation', async () => {
    const w = worker(installed('b1', old), { b1: () => patchAnswer() })
    expect(await (await w.load(APP)).text()).toBe(`from the network: ${APP}`)
    w.install()
    w.activate()
    expect(await (await w.load(APP)).text()).toBe(`from the network: ${APP}`)
    expect(w.asked()).toEqual([APP, APP])
  })
})
