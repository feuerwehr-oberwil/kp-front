// The web code that ships inside the phone apps: `vite build --mode app` → dist-app/ (iPhone),
// `--mode android` → dist-android/. Same app, three differences: it starts at src/native/main (which asks for the station first),
// some modules have a twin for the app, and the page brings its own Content-Security-Policy,
// because no server sends one.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

/** Both apps: swisstopo's map in the place of CARTO's, and the way to the app's own store page. */
const TWINS = {
  'src/lib/swissMap.ts': 'src/native/swissMap.ts',
  'src/lib/storePage.ts': 'src/native/storePage.ts',
}
const VERSION_IN = {
  ios: ['ios/App/App.xcodeproj/project.pbxproj', /MARKETING_VERSION = ([\d.]+);/, /CURRENT_PROJECT_VERSION = (\d+);/],
  android: ['android/app/build.gradle', /versionName "([\d.]+)"/, /versionCode (\d+)/],
} as const

/** The version that the store will show, out of the phone project itself: `ios-1.0.0+1`. */
export function storeVersion(platform: 'ios' | 'android'): string {
  const [file, name, number] = VERSION_IN[platform], text = readFileSync(resolve(file), 'utf-8')
  const found = [name, number].map((rule) => new Set([...text.matchAll(new RegExp(rule, 'g'))].map(([, value]) => value)))
  if (found.some((values) => values.size !== 1)) throw new Error(`${file}: every part of the app needs the same version`)
  return `${platform}-${found.map((values) => [...values][0]).join('+')}`
}
/** iPhone: its web view has no service worker, so these four speak to the app's own proxy. */
const IOS_TWINS = {
  ...TWINS,
  'src/lib/tileStore.ts': 'src/native/tileStore.ts',
  'src/lib/tileEvictBatch.ts': 'src/native/tileEvictBatch.ts',
  'src/lib/native/stationTileStore.ts': 'src/native/stationTileStore.ts',
  'src/lib/maplibreWorker.ts': 'src/native/maplibreWorker.ts',
}
/** Android: the page runs at the station's own address with a real service worker (Station.kt). */
const ANDROID_TWINS = {
  ...TWINS,
  'src/native/browserParts.ts': 'src/native/android/browserParts.ts',
  'src/native/station.ts': 'src/native/android/station.ts',
  'src/lib/storePage.ts': 'src/native/android/storePage.ts',
}
/** Wherever the web code imports the first file, the app gets the second. */
function twins(files: Record<string, string>): Plugin {
  const pairs = new Map(Object.entries(files).map(([browser, app]) => [resolve(browser), resolve(app)]))
  return {
    name: 'kp-app-twins',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || !/^[./]/.test(source)) return null
      const found = await this.resolve(source, importer, { ...options, skipSelf: true })
      const twin = found && pairs.get(found.id)
      // a twin may still use what it stands in for
      return twin && twin !== importer ? twin : null
    },
  }
}

export function nativeApp(platform: 'ios' | 'android'): Plugin[] {
  return [twins(platform === 'ios' ? IOS_TWINS : ANDROID_TWINS), start(), policy(platform), ...(platform === 'ios' ? [mapWorker()] : [])]
}

/** ⚠️ MapLibre's package says its files have no side effects, so the bundler drops the worker that
 *  src/native/mapWorker.ts imports: symbols still show, every line, area and street name is gone.
 *  Only a plugin's own word on the file outranks the package, the `treeshake` option does not. A
 *  worker file without MapLibre in it stops the build. */
function mapWorker(): Plugin {
  return {
    name: 'kp-app-map-worker',
    apply: 'build',
    config: () => ({ worker: { plugins: () => [{
      name: 'kp-app-map-worker-keep',
      transform: { filter: { id: /maplibre-gl[/]dist[/]/ }, handler: () => ({ moduleSideEffects: true }) },
    }] } }),
    // «post»: Vite puts the worker files into the bundle in this same step
    generateBundle: { order: 'post', handler(_, bundle) {
      const worker = Object.values(bundle).find((file) => /\bmapWorker-[^/]*\.js$/.test(file.fileName))
      const size = worker && (worker.type === 'asset' ? worker.source.length : worker.code.length)
      if (!size || size < 100_000) this.error(`the app's map worker holds no MapLibre (${size ?? 'no'} bytes)`)
    } },
  }
}

function start(): Plugin {
  return {
    name: 'kp-app-entry',
    transformIndexHtml: { order: 'pre', handler: (html) => {
      const out = html.replace('/src/main.tsx', '/src/native/main.tsx')
      if (out === html) throw new Error('kp-app-entry: index.html no longer starts /src/main.tsx')
      return out
    } },
  }
}

/** The backend's policy (backend/app/csp.py) as a meta tag; `frame-ancestors` has no effect there.
 *  The station's API shares the page's address, so «self» would let its answers run as scripts beside
 *  the phone's parts. On Android only the app's own folder may (Station.kt puts the address in); on iOS
 *  the proxy hands every answer over as inert text (KpProxy.swift). */
function policy(platform: 'ios' | 'android'): Plugin {
  const station = 'https://station.invalid'
  const [scripts, workers] = platform === 'ios' ? ["'self'", "'self'"] : [`${station}/assets/`, `${station}/assets/ ${station}/sw.js`]
  return {
    name: 'kp-app-csp',
    enforce: 'post',
    transformIndexHtml: { order: 'post', handler: (html) => {
      const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
        .map(([, code]) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`)
      const policy = `script-src ${scripts} 'wasm-unsafe-eval' ${inline.join(' ')}; worker-src ${workers} blob:; frame-src 'none'; object-src 'none'; base-uri 'self'`
      const out = html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`)
      if (out === html) throw new Error('kp-app-csp: index.html has no charset tag to put the policy behind')
      return out
    } },
  }
}
