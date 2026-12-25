import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'spa-fingerprint-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** the fingerprint of a small SPA as `vite build` leaves it; `level` = how hard the copies are packed */
const fingerprint = ({ stamp = 'dev · 1', revision = 'aaa', app = 'app()', worker = '', level = 9, up = '../../' } = {}) => {
  const dist = mkdtempSync(join(dir, 'dist-'))
  mkdirSync(join(dist, 'assets'))
  const sw = `self.kpBuild="${revision}";${worker}precache([{url:"assets/index-1.js",revision:null},{url:"index.html",revision:"${revision}"}])`
  writeFileSync(join(dist, 'index.html'), `<meta name="kp-build" content="${stamp}"><script src="assets/index-1.js"></script>`)
  writeFileSync(join(dist, 'assets/index-1.js'), app)
  writeFileSync(join(dist, 'assets/index-1.js.gz'), gzipSync(app, { level }))
  writeFileSync(join(dist, 'assets/index-1.js.map'), `{"sources":["../../src/main.tsx","${up}@vite-plugin-pwa/virtual:pwa-register"]}`)
  writeFileSync(join(dist, 'sw.js'), sw)
  writeFileSync(join(dist, 'sw.js.br'), brotliCompressSync(sw))
  const { status, stdout } = spawnSync(process.execPath, ['scripts/spa-fingerprint.mjs', dist], { encoding: 'utf8' })
  expect(status).toBe(0)
  return stdout.trim()
}

it('is the same for two builds of one commit in two folders', () => {
  expect(fingerprint({ stamp: 'abc · 2', revision: 'bbb', level: 1, up: '../../../../../' })).toBe(fingerprint())
})

it('changes with any byte of the app', () => {
  expect(fingerprint({ app: 'app(1)' })).not.toBe(fingerprint())
  expect(fingerprint({ worker: 'skipWaiting();' })).not.toBe(fingerprint())
})

it('refuses a folder that is no built SPA', () => {
  expect(spawnSync(process.execPath, ['scripts/spa-fingerprint.mjs', dir]).status).toBe(1)
})
