// Brotli and gzip copies of the built app's text files, written once at build time so the server
// sends a ready file instead of gzipping each one on request (backend/app/spa.py · _precompressed
// picks one by the request's Accept-Encoding). Brotli is ~16 % smaller than the on-request gzip on
// a fresh install of the precache.
//
// `precompress()` is a Vite plugin, last in vite.config · plugins: a plugin, not a `pnpm build`
// step, because `just build-stack` and the Dockerfile run `vite build` too. It runs after
// vite-plugin-pwa has written sw.js, so the copies never enter the precache list. Plain Node zlib:
// same input, same bytes.
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'

const brotli = promisify(brotliCompress)
const gz = promisify(gzip)

/** Text types, and the map's glyph ranges (public/fonts): a device fetches two to four of those, and
 *  brotli makes 33 kB of the 44 kB the gzip sent. index.html stays out: the public demo rewrites it
 *  per request (spa.py). */
const COMPRESSIBLE = /\.(m?js|css|svg|json|webmanifest|wasm|html|pbf)$/
/** The gzip middleware's own minimum (backend/app/main.py): smaller answers go out as they are. */
const MIN_BYTES = 1024

/** Every file under `dir`, as absolute paths. */
async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const nested = await Promise.all(entries.map((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])))
  return nested.flat()
}

/** Writes `<file>.br` (quality 11) and `<file>.gz` (level 9) beside each compressible file of
 *  `dir` that has 1 KiB or more, each only when it is smaller than the file. Returns the count.
 *  A copy that an earlier build left in the same folder goes first: a file that gets no copy now
 *  (it shrank, or it is index.html) must not keep an old one – the server would send it. */
export async function precompressDir(dir) {
  const files = (await walk(dir)).filter((f) => COMPRESSIBLE.test(f))
  const written = await Promise.all(files.map(async (file) => {
    await Promise.all(['.br', '.gz'].map((suffix) => rm(file + suffix, { force: true })))
    if (basename(file) === 'index.html') return 0
    const body = await readFile(file)
    if (body.length < MIN_BYTES) return 0
    const copies = await Promise.all([
      brotli(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } }),
      gz(body, { level: 9 }),
    ])
    const smaller = [['.br', copies[0]], ['.gz', copies[1]]].filter(([, data]) => data.length < body.length)
    await Promise.all(smaller.map(([suffix, data]) => writeFile(file + suffix, data)))
    return smaller.length
  }))
  return written.reduce((a, b) => a + b, 0)
}

/** The Vite plugin (vite.config · plugins, after dropManifestFromPrecache). */
export function precompress() {
  let outDir = 'dist'
  return {
    name: 'kp-precompress',
    apply: 'build',
    // Same ordering as dropManifestFromPrecache: `post` + `sequential` + array order put this
    // after vite-plugin-pwa has written sw.js and after that plugin has rewritten it.
    enforce: 'post',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir) },
    closeBundle: {
      sequential: true,
      async handler() {
        const count = await precompressDir(outDir)
        console.log(`kp-precompress: ${count} .br/.gz files written`)
      },
    },
  }
}
