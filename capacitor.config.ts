// The web code is inside both apps and its first screen asks for the station.
// iPhone: `pnpm ios:web`, then `cap sync ios`; ios/App/App/Station talks to the station.
// Android: `pnpm android:web`, then `cap sync android`; the page runs at the station's own address
// (android/app/src/main/java/ch/kpfront/app/Station.kt).
import { existsSync } from 'node:fs'
import type { CapacitorConfig } from '@capacitor/cli'

/** `cap sync ios` names the platform it is for */
const ios = process.argv.includes('ios')

const plugins = [
  '@capacitor/app', '@capacitor/filesystem', '@capacitor/file-transfer', '@capacitor/share',
  '@capawesome-team/capacitor-file-opener',
]

export default {
  appId: 'ch.kpfront.app',
  appName: 'KP Front',
  webDir: ios ? 'dist-app' : 'dist-android',
  includePlugins: plugins,
  // FirebaseMessaging.getInstance() throws on an unconfigured APK. Keep keyless builds usable.
  android: { loggingBehavior: 'none', minWebViewVersion: 98, includePlugins: existsSync('android/app/google-services.json') ? [...plugins, '@capacitor/push-notifications'] : plugins },
  plugins: { PushNotifications: { presentationOptions: ['alert', 'sound'] } },
  // the page's «Filesystem» is the app's own there (ios/App/App/AppFiles.swift)
  ios: { loggingBehavior: 'none', includePlugins: ['@capacitor/app', '@capacitor/share'] },
} satisfies CapacitorConfig
