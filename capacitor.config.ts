// The web code is inside both apps and its first screen asks for the station.
// iPhone: `pnpm ios:web`, then `cap sync ios`; ios/App/App/Station talks to the station.
// Android: `pnpm android:web`, then `cap sync android`; the page runs at the station's own address
// (android/app/src/main/java/ch/kpfront/app/Station.kt).
import { existsSync } from 'node:fs'
import type { CapacitorConfig } from '@capacitor/cli'

/** `cap sync ios` names the platform it is for: each has its own web build, and the other one's does not start. */
const ios = process.argv.includes('ios')
if (!ios && !process.argv.includes('android') && ['sync', 'copy', 'update', 'run'].some((command) => process.argv.includes(command)))
  throw new Error('Name the platform: `cap sync android` or `cap sync ios`')

const plugins = ['@capacitor/app', '@capacitor/filesystem', '@capacitor/share']

export default {
  appId: 'ch.kpfront.app',
  appName: 'KP Front',
  webDir: ios ? 'dist-app' : 'dist-android',
  // FirebaseMessaging.getInstance() throws on an unconfigured APK. Keep keyless builds usable.
  android: { loggingBehavior: 'none', minWebViewVersion: 111, includePlugins: existsSync('android/app/google-services.json') ? [...plugins, '@capacitor/push-notifications'] : plugins },
  plugins: { PushNotifications: { presentationOptions: ['alert', 'sound'] } },
  // the page's «Filesystem» and «Share» are the app's own there (ios/App/App/AppFiles.swift)
  ios: { loggingBehavior: 'none', includePlugins: ['@capacitor/app'] },
} satisfies CapacitorConfig
