#!/usr/bin/env node
// One hash for a built SPA: `node scripts/spa-fingerprint.mjs <dist-dir>` prints a line per file on
// stderr and the hash of them all on stdout.
//
// CI builds the SPA twice (ci.yml): once on the runner, for the image the browsers drive, because
// that is a minute faster, and once with the Dockerfile's own `frontend` stage, the one Railway and
// a station run. The «Image» check compares the two hashes, so the browsers have seen the files the
// Dockerfile produces.
//
// Left out: the build stamp in index.html (`kp-build`: commit and time – vite.config.ts), and what
// follows from it: index.html's revision in the service worker, in the precache list and as the
// build's name (`self.kpBuild`). sw.js.map holds that list once more, so it is only listed. A source map names the PWA plugin's virtual module by its way
// up from the checkout, so the number of `../` before it depends on where that lies. The .br and .gz copies count as what they unpack to: two
// Node versions may pack the same bytes differently.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'

const [dir] = process.argv.slice(2)
if (!dir) { console.error('usage: spa-fingerprint.mjs <dist-dir>'); process.exit(2) }

/** what a file says: unpacked, and with the stamp taken out where it holds one */
function content(name, body) {
  if (name.endsWith('.br')) return content(name.slice(0, -3), brotliDecompressSync(body))
  if (name.endsWith('.gz')) return content(name.slice(0, -3), gunzipSync(body))
  if (name === 'index.html') return body.toString().replace(/(<meta name="kp-build" content=")[^"]*/, '$1')
  if (name === 'sw.js') {
    const text = body.toString()
    const [entry = ''] = /\{[^{}]*\burl:\s*["'`]index\.html["'`][^{}]*\}/.exec(text) ?? []
    const [, revision] = /\brevision:\s*["'`](\w+)/.exec(entry) ?? []
    return revision ? text.replaceAll(revision, 'index.html') : text
  }
  if (name === 'sw.js.map') return ''
  if (name.endsWith('.map')) return body.toString().replace(/"(\.\.\/)+(?=@vite-plugin-pwa\/virtual:)/g, '"')
  return body
}

const lines = readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
  .map((path) => ({ name: relative(dir, path), path }))
  .sort((a, b) => (a.name < b.name ? -1 : 1))
  .map(({ name, path }) => `${createHash('sha256').update(content(name, readFileSync(path))).digest('hex')}  ${name}`)
if (!lines.some((line) => line.endsWith('  index.html'))) { console.error(`${dir}: no index.html – not a built SPA`); process.exit(1) }

console.error(lines.join('\n'))
console.log(createHash('sha256').update(lines.join('\n')).digest('hex'))
