// What the phone apps add to the web app, one interface for iOS (ios/App/App) and Android
// (android/app). Every part is comfort: the browser keeps its own way to each result. Ask
// `has('…')` before drawing a control – a platform without the part shows none.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

/** Why a call was refused (`error.code`): `cancelled` = the person closed it, `denied` = not
 *  allowed in the phone's settings, `old` = this system version has no such thing. */
export type Refusal = 'cancelled' | 'denied' | 'old' | 'failed'
/** A file the phone made or got, in the app's own folder. Read it with `nativeFile`. */
export interface PhoneFile { path: string; name: string; mime: string }

/** One alarm per Trupp that is überfällig at `at` (epoch ms) unless a Kontakt comes first. */
export interface TruppAlarm { trupp: string; at: number; title: string }
/** The lock screen's clock: the most urgent Trupp. Times in epoch ms. */
export interface TruppStatus {
  trupp: string
  name: string
  incident: string
  /** when the Einsatz began */
  started: number
  /** its last Kontakt – the clock counts up from here */
  contact: number
  /** the next Kontakt is due: the clock turns amber */
  due: number
  /** how many more Trupps are im Einsatz */
  others: number
}

/** «Alarm» in the Atemschutz-Überwachung: this phone rings when a Trupp is überfällig, even on
 *  silent, and shows the running clock on its lock screen. */
export interface TruppWatchPlugin {
  /** Asks for the permission if it was never asked. */
  allow(): Promise<{ alarm: 'ok' | Refusal; status: 'ok' | Refusal }>
  /** The whole picture, every time it changes: exactly these alarms are set, this clock is shown.
   *  Refused with `denied` when alarms are set without the permission; the clock still runs. */
  set(now: {
    alarms: TruppAlarm[]; status: TruppStatus | null
    /** Why the alarms end without anybody asking for it. The phone says it once, at the alarm volume,
     *  if it had any set; it stays until it is tapped or alarms are set again. */
    lost?: { title: string; text: string }
  }): Promise<void>
  /** «Öffnen» on an alarm or a tap on the clock, also when it started the app. */
  addListener(event: 'open', listener: (o: { trupp: string }) => void): Promise<PluginListenerHandle>
}

export interface PlacedPhoto extends PhoneFile {
  at: number
  lat?: number
  lon?: number
  /** metres */
  accuracy?: number
  /** where the camera looked, degrees from north */
  heading?: number
}
export interface CapturePlugin {
  /** One photo with its place and direction. */
  photo(): Promise<PlacedPhoto>
  /** Pages into one PDF. */
  scan(o: { name: string }): Promise<PhoneFile & { pages: number }>
  /** Speech to text on the phone; `words` are names to expect. The text comes as «heard». */
  dictate(o: { action: 'start'; words: readonly string[] } | { action: 'stop' }): Promise<void>
  /** Everything said since the start; `final` = the last one. `problem` is a sentence to show. */
  addListener(event: 'heard', listener: (o: { text: string; final: boolean; problem?: string }) => void): Promise<PluginListenerHandle>
}

/** One share from another app: its files, what was written to it, and the Einsatz (`expect`) the
 *  share sheet named – without one the person decides in the app. */
export interface Shared { id: string; at: number; files: PhoneFile[]; note?: string; incident?: string }
/** What other apps shared into this one and nobody has taken yet, oldest first. */
export interface InboxPlugin {
  /** what the account signed in may see; `others` = how many more wait for somebody else */
  list(): Promise<{ items: Shared[]; others?: number }>
  remove(o: { ids: string[] }): Promise<void>
  /** The Einsatz that is open (its id and title): the share sheet says where it goes (iOS). */
  expect?(o: { incident?: string; name?: string }): Promise<void>
  addListener(event: 'shared', listener: () => void): Promise<PluginListenerHandle>
}

/** «Standort teilen» done by the phone itself, also locked (iOS). The web says once where to report,
 *  as whom and how often (config · personGps); the phone sends with the station's session. */
export interface SharePositionPlugin {
  start(o: { path: string; person: Record<string, unknown>; headers: Record<string, string>; sendMs: number; minMoveM: number; maxAccuracyM: number }): Promise<void>
  stop(): Promise<void>
  /** where it reports right now: iOS can restart the page behind a locked screen */
  current(): Promise<{ path?: string }>
  /** `at`: the last report the station took (epoch ms). Said again whenever the app is back in front. */
  addListener(event: 'position', listener: (o: { state: 'on' | 'imprecise' | 'failing' | 'taken' | 'denied' | 'paused'; at?: number }) => void): Promise<PluginListenerHandle>
}

/** Wiedervorlagen as the phone's own notifications: they come with the app closed and no network. */
export interface NoticesPlugin {
  /** the system's question, once – only from a tap that sets a time */
  allow(): Promise<{ allowed: boolean }>
  /** all open ones of the Einsatz, also those whose time is over; it replaces the last list */
  set(o: { items: { id: string; at: number; title: string; text: string }[] }): Promise<void>
}

/** `can`: the phone has a code at all; `kind`: what opens it. `phone` is Android's: it does not say which. */
export interface AppLockState { can: boolean; on: boolean; kind: 'face' | 'touch' | 'code' | 'phone' }
/** A cover over the app until its person is there. It is no sign-in. */
export interface AppLockPlugin {
  state(): Promise<AppLockState>
  /** `reason` and `button` are what the phone shows; turning it on asks once */
  set(o: { on: boolean; reason: string; button: string }): Promise<{ on: boolean }>
}

/** The app's page in the phone's settings. */
export interface PhoneSettingsPlugin { open(): Promise<void> }

const parts = {
  TruppWatch: registerPlugin<TruppWatchPlugin>('TruppWatch'),
  Capture: registerPlugin<CapturePlugin>('Capture'),
  Inbox: registerPlugin<InboxPlugin>('Inbox'),
  PhoneSettings: registerPlugin<PhoneSettingsPlugin>('PhoneSettings'),
  SharePosition: registerPlugin<SharePositionPlugin>('SharePosition'),
  Notices: registerPlugin<NoticesPlugin>('Notices'),
  AppLock: registerPlugin<AppLockPlugin>('AppLock'),
}
export const { TruppWatch, Capture, Inbox, PhoneSettings, SharePosition, Notices, AppLock } = parts
export const has = (part: keyof typeof parts) => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable(part)
/** Android has these only on some phones (Capture.kt · Dictates, Scans). */
const onThisPhone = (part: string) => has('Capture') && (Capacitor.getPlatform() !== 'android' || Capacitor.isPluginAvailable(part))
export const canDictate = () => onThisPhone('Dictates')
export const canScan = () => onThisPhone('Scans')

export async function nativeFile({ path, name, mime }: PhoneFile): Promise<File> {
  const res = await fetch(Capacitor.convertFileSrc(path))
  if (!res.ok) throw new Error(`file ${res.status}`)
  return new File([await res.blob()], name, { type: mime })
}
export const refusal = (error: unknown): Refusal => {
  const code = (error as { code?: string } | null)?.code
  return code === 'cancelled' || code === 'denied' || code === 'old' ? code : 'failed'
}
