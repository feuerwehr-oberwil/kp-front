// The browser's build leaves out what only the phone apps run. The apps bring their own copy of the web code
// (scripts/native-build.ts), so a browser never needs these files – and as chunks of their own they
// cut the code they share with the app into 25 more files at every start (measured 24.12.2026).
import type { Plugin } from 'vite'

/** Loaded with `import()` behind `isNativeApp()` or `PHONE_APP` only, never in a browser. */
const APPS_ONLY = /\/src\/(?:lib\/)?native\/|\/(?:NativePlanPill|NativeLoginUpdate|OfflineScreen|DeviceSetupCard)\.tsx$|\/node_modules\/@capacitor\//
const NOTHING = '\0kp-apps-only'

/** In the browser's build every `import()` of such a file answers with one empty module. */
export function browserOnly(): Plugin {
  return {
    name: 'kp-browser-only',
    apply: 'build',
    enforce: 'pre',
    async resolveDynamicImport(specifier, importer) {
      if (typeof specifier !== 'string' || !importer) return null
      const found = await this.resolve(specifier, importer, { skipSelf: true })
      return found && APPS_ONLY.test(found.id) ? NOTHING : null
    },
    load: (id) => id === NOTHING ? { code: 'export {}', moduleSideEffects: false } : null,
  }
}
