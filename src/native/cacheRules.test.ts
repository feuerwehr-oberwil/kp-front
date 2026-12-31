// The iPhone app has no service worker: KpRules.swift keeps the station's answers instead. The same
// address must land in the same store by both rule sets, or it works offline on one of them only.
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { appFetch } from './fetch'

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const HANDLERS: Record<string, string> = { CacheFirst: 'copyFirst', StaleWhileRevalidate: 'copyThenFresh', NetworkFirst: 'networkFirst', NetworkOnly: 'network' }

const browser = [...read('vite.config.ts').matchAll(/urlPattern:\s*\/(.+)\/([a-z]*),\s*\n\s*handler:\s*'(\w+)'(?:,\s*options: \{\s*cacheName: '([\w-]+)')?/g)]
  .map(([, body, flags, handler, cache]) => ({ re: new RegExp(body, flags), rule: HANDLERS[handler], cache }))
const swift = read('ios/App/App/Station/KpRules.swift')
const iphone = [...swift.matchAll(/\(#"(\^\/api\/reference\/.*)"#, \.(\w+)\((?:KpCache\(name: "([\w:-]+)")?/g)]
  .map(([, body, rule, cache]) => ({ re: new RegExp(body), rule, cache }))

const kept = (rules: typeof browser, url: string) => {
  const hit = rules.find((r) => r.re.test(url))
  return hit && { rule: hit.rule, cache: hit.cache }
}

it.each([
  ['/api/reference/checklists%3Abrand%3Ap1?v=3', 'checklist-assets'],
  ['/api/reference/inventory%3Atlf%3Afront-left?v=2', 'checklist-assets'],
  ['/api/reference/inventory:tlf:front-left', 'checklist-assets'],
  ['/api/reference/inventory%3Atlf?v=2', 'reference-data'],
  ['/api/reference/plan%3Agym-m6?v=4', 'reference-plans'],
  ['/api/reference/geo:wasser?form=c1', 'station-geodata'],
  ['/api/reference/geo:wasser?bbox=1,2,3,4&form=c1', 'reference-data'],
  ['/api/reference/inventory%3Atlf?v=2&at=5', undefined],
  ['/api/reference/plans/manifest', undefined],
  ['/api/reference/objects', undefined],
])('browser and iPhone keep %s in the same store', (url, cache) => {
  expect(kept(iphone, url)?.cache).toBe(cache)
  expect(kept(browser, url)).toEqual(kept(iphone, url))
})

it('a height profile goes through the app’s proxy, which keeps it', async () => {
  const profile = 'api3.geo.admin.ch/rest/services/profile.json?geom=%7B%7D&sr=2056'
  const plain = vi.fn<typeof fetch>(async () => new Response('[]'))
  await appFetch(plain)(`https://${profile}`)
  expect(plain.mock.calls[0][0]).toBe(`/__kp/t/${profile}`)
  const pattern = /profile = expression\(#"(.+)"#\)/.exec(swift)?.[1]
  expect(new RegExp(pattern ?? 'no rule').test(profile)).toBe(true)
  expect(kept(browser, `https://${profile}`)?.cache).toBe('height-profiles')
  expect(swift).toContain('KpCache(name: "height-profiles"')
  // no other service of that server
  await appFetch(plain)('https://api3.geo.admin.ch/rest/services/other')
  expect(plain.mock.calls[1][0]).toBe('https://api3.geo.admin.ch/rest/services/other')
})
