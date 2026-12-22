// The web code that ships inside the phone apps: `vite build --mode app` → dist-app/.
// Same app, three differences: it starts at src/native/main (which asks for the station first),
// some modules have a twin for the app, and the page brings its own Content-Security-Policy,
// because no server sends one.
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

/** iPhone: its web view has no service worker, so these four speak to the app's own proxy. */
const IOS_TWINS = {
  'src/lib/tileStore.ts': 'src/native/tileStore.ts',
  'src/lib/tileEvictBatch.ts': 'src/native/tileEvictBatch.ts',
  'src/lib/native/stationTileStore.ts': 'src/native/stationTileStore.ts',
  'src/lib/maplibreWorker.ts': 'src/native/maplibreWorker.ts',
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
      return found && (pairs.get(found.id) ?? null)
    },
  }
}

export function nativeApp(): Plugin[] {
  return [twins(IOS_TWINS), start(), policy()]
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

/** The backend's policy (backend/app/csp.py) as a meta tag; `frame-ancestors` has no effect there. */
function policy(): Plugin {
  return {
    name: 'kp-app-csp',
    enforce: 'post',
    transformIndexHtml: { order: 'post', handler: (html) => {
      const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
        .map(([, code]) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`)
      const policy = `script-src 'self' 'wasm-unsafe-eval' ${inline.join(' ')}; worker-src 'self' blob:; object-src 'none'; base-uri 'self'`
      return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`)
    } },
  }
}
