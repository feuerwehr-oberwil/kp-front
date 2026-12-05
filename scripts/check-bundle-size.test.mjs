import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { measure } from './check-bundle-size.mjs'

const dists = []
afterEach(() => dists.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

/** A minimal build: every chunk the one-file entries demand, the `preloads`, and `sw.js` when given. */
function dist({ preloads = [], sw }) {
  const d = mkdtempSync(join(tmpdir(), 'bundle-'))
  dists.push(d)
  mkdirSync(join(d, 'assets'))
  const assets = ['index-a1.js', 'App-b2.js', 'maplibre-c3.js', 'maplibre-gl-worker-d4.js', 'pdfWorkerEntry-e5.js', 'index-f6.css', ...preloads]
  assets.forEach((f, i) => writeFileSync(join(d, 'assets', f), `/* ${f} */ ${'x'.repeat(100 * (i + 1))}`))
  writeFileSync(join(d, 'index.html'), [
    '<script type="module" crossorigin src="/assets/index-a1.js"></script>',
    ...preloads.map((f) => `<link rel="modulepreload" crossorigin href="/assets/${f}">`),
    '<link rel="stylesheet" crossorigin href="/assets/index-f6.css">',
  ].join('\n'))
  if (sw) writeFileSync(join(d, 'sw.js'), sw)
  return d
}

const gzipOf = (d, files) => files.reduce((n, f) => n + gzipSync(readFileSync(join(d, f))).length, 0)

describe('check-bundle-size · measure', () => {
  it('sums every modulepreloaded chunk and every precached file', () => {
    const d = dist({
      preloads: ['appConfig-g7.js', 'api-h8.js'],
      sw: 'precacheAndRoute([{url:"index.html",revision:"1"},{url:"assets/App-b2.js",revision:null},{url:"assets/api-h8.js",revision:null}])',
    })
    const { sizes, failures } = measure(d)
    expect(failures).toEqual([])
    expect(sizes.preload.files).toEqual(['assets/appConfig-g7.js', 'assets/api-h8.js'])
    expect(sizes.preload.gzip).toBe(gzipOf(d, sizes.preload.files))
    expect(sizes.precache.files).toEqual(['index.html', 'assets/App-b2.js', 'assets/api-h8.js'])
    expect(sizes.precache.gzip).toBe(gzipOf(d, sizes.precache.files))
  })

  it('fails a sum that measures nothing instead of passing at zero', () => {
    const { sizes, failures } = measure(dist({ sw: 'precacheAndRoute([])' }))
    expect(sizes.preload).toBeUndefined()
    expect(sizes.precache).toBeUndefined()
    expect(failures.map((f) => f.split(':')[0])).toEqual(['preload', 'precache'])
  })
})
