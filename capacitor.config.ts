// iPhone: the web code is inside the app (`pnpm ios:web`, then `cap sync ios`); its first screen asks
// for the station, and ios/App/App/Station talks to it.
// Android: the remote deployment owns the web app, service worker, API and session cookie.
import { existsSync } from 'node:fs'
import type { CapacitorConfig } from '@capacitor/cli'

/** `cap sync ios` names the platform it is for */
const ios = process.argv.includes('ios')
const input = process.env.KP_NATIVE_SERVER_URL ?? 'https://front.fwo.li'
const server = new URL(input)
if (server.protocol !== 'https:' || server.username || server.password || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(input)) {
  throw new Error('KP_NATIVE_SERVER_URL must be an HTTPS origin without credentials, path, query or fragment')
}

const plugins = [
  '@capacitor/app', '@capacitor/filesystem', '@capacitor/file-transfer', '@capacitor/share',
  '@capawesome-team/capacitor-file-opener',
]

export default {
  appId: 'ch.kpfront.app',
  appName: 'KP Front',
  webDir: ios ? 'dist-app' : 'dist',
  includePlugins: plugins,
  // FirebaseMessaging.getInstance() throws on an unconfigured APK. Keep keyless builds usable.
  android: { loggingBehavior: 'none', includePlugins: existsSync('android/app/google-services.json') ? [...plugins, '@capacitor/push-notifications'] : plugins },
  plugins: { PushNotifications: { presentationOptions: ['alert', 'sound'] } },
  ios: { loggingBehavior: 'none' },
  ...(!ios && { server: { url: server.origin } }),
} satisfies CapacitorConfig
