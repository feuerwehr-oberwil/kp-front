// The remote deployment owns the web app, service worker, API and session cookie.
import type { CapacitorConfig } from '@capacitor/cli'

const server = new URL(process.env.KP_NATIVE_SERVER_URL ?? 'https://front.fwo.li')
if (server.protocol !== 'https:' || server.username || server.password) {
  throw new Error('KP_NATIVE_SERVER_URL must be an HTTPS URL without credentials')
}

export default {
  appId: 'ch.kpfront.app',
  appName: 'KP Front',
  webDir: 'dist',
  includePlugins: [
    '@capacitor/app', '@capacitor/filesystem', '@capacitor/file-transfer',
    '@capawesome-team/capacitor-file-opener',
  ],
  server: { url: server.href },
  ios: { limitsNavigationsToAppBoundDomains: true },
} satisfies CapacitorConfig
