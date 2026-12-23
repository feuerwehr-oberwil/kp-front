// The app's station module on Android (scripts/native-build.ts), over the plugin in
// android/app/src/main/java/ch/kpfront/app/Station.kt. The page runs at the station's own address,
// so taking or leaving a station starts the app again at the new one.
import { registerPlugin } from '@capacitor/core'
import type * as Shared from '../station'
import type { StationAnswer } from '../station'

const plugin = registerPlugin<{
  current(): Promise<{ url: string | null; name: string | null }>
  choose(o: { url: string; take: boolean }): Promise<StationAnswer>
  /** Never answers: the page is gone by then. */
  leave(): Promise<void>
}>('Station')

export const currentStation: typeof Shared.currentStation = async () => (await plugin.current()).url
export const askStation: typeof Shared.askStation = (url) => plugin.choose({ url, take: false })
export const takeStation: typeof Shared.takeStation = (url) => plugin.choose({ url, take: true })
/** Every trace of the station on this device goes: session, copies, databases, alarms, inbox. */
export const leaveStation: typeof Shared.leaveStation = () => plugin.leave()
export { DEMO_STATION, stationAddress } from '../station'
