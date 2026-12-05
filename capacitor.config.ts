// The remote deployment owns the web app, service worker, API and session cookie.
import type { CapacitorConfig } from '@capacitor/cli'

const input = process.env.KP_NATIVE_SERVER_URL ?? 'https://front.fwo.li'
const server = new URL(input)
if (server.protocol !== 'https:' || server.username || server.password || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(input)) {
  throw new Error('KP_NATIVE_SERVER_URL must be an HTTPS origin without credentials, path, query or fragment')
}

export default {
  appId: 'ch.kpfront.app',
  appName: 'KP Front',
  webDir: 'dist',
  includePlugins: [
    '@capacitor/app', '@capacitor/filesystem', '@capacitor/file-transfer', '@capacitor/share',
    '@capawesome-team/capacitor-file-opener',
  ],
  server: { url: server.origin },
  ios: { limitsNavigationsToAppBoundDomains: true },
} satisfies CapacitorConfig
