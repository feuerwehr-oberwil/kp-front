// The app's station module on Android (scripts/native-build.ts), over the plugin in
// android/app/src/main/java/ch/kpfront/app/Station.kt. The page runs at the station's own address,
// so taking or leaving a station starts the app again at the new one.
import { registerPlugin } from '@capacitor/core'
import type * as Shared from '../station'
import type { StationAnswer } from '../station'

const plugin = registerPlugin<{
  current(): Promise<{ url: string | null; name: string | null }>
  /** `path`: where the page starts. An app that does not know it starts at «/». */
  choose(o: { url: string; take: boolean; path?: string }): Promise<StationAnswer>
  /** The app starts again right after the answer. */
  leave(): Promise<void>
  signedIn(o: { yes: boolean }): Promise<void>
}>('Station')

export const currentStation: typeof Shared.currentStation = async () => (await plugin.current()).url
export const askStation: typeof Shared.askStation = (url) => plugin.choose({ url, take: false })
export const takeStation: typeof Shared.takeStation = (url, path) => plugin.choose({ url, take: true, path })
/** What waits on the phone for one person (shares, notices) needs it: after a sign-out without a network the
 *  cookies still name the account. */
export const noteSignedIn: typeof Shared.noteSignedIn = (yes) => plugin.signedIn({ yes }).catch(() => undefined)
/** Every trace of the station on this device goes: session, copies, databases, alarms, inbox, plan
 *  PDFs. An older web view keeps caches and worker when it deletes a site's data, so they go first. */
export const leaveStation: typeof Shared.leaveStation = async () => {
  await (await import('../../lib/native/planSync')).forgetPlans()
  await (await import('../../lib/push')).forgetPushRegistration(4000)
  await Promise.all((await caches.keys()).map((key) => caches.delete(key))).catch(() => undefined)
  await navigator.serviceWorker.getRegistration().then((worker) => worker?.unregister()).catch(() => undefined)
  await plugin.leave()
}
/** Nothing to do here: Station.kt deletes the browsing data before the app starts without a station. */
export const dropPageData: typeof Shared.dropPageData = async () => undefined
export { DEMO_STATION, stationAddress } from '../station'
