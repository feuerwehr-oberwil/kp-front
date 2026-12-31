// The app's station module on Android (scripts/native-build.ts), over the plugin in
// android/app/src/main/java/ch/kpfront/app/Station.kt. The page runs at the station's own address,
// so taking or leaving a station starts the app again at the new one.
import { registerPlugin } from '@capacitor/core'
import type * as Shared from '../station'
import type { StationAnswer } from '../station'

const plugin = registerPlugin<{
  /** `open`: the Einsatz scanned with the station, named once */
  current(): Promise<{ url: string | null; name: string | null; open?: string }>
  choose(o: { url: string; take: boolean; open?: string }): Promise<StationAnswer>
  /** The app starts again right after the answer. */
  leave(): Promise<void>
  signedIn(o: { yes: boolean }): Promise<void>
}>('Station')

export const currentStation: typeof Shared.currentStation = async () => {
  const { url, open } = await plugin.current()
  if (url && open) history.replaceState(null, '', open)
  return url
}
export const askStation: typeof Shared.askStation = (url) => plugin.choose({ url, take: false })
export const takeStation: typeof Shared.takeStation = (url, open) => plugin.choose({ url, take: true, open })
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
export { DEMO_STATION, einsatzPath, stationAddress } from '../station'
