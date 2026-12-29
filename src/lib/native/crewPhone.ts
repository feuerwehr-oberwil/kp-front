// What the phone does for a member of the crew (docs/crew.md), one interface for Android and iOS.
// The page draws; the phone rings, takes answers on its lock screen and watches the area, also with
// the app closed. So the phone holds the key of the alarm texts, the push token, the queue of answers
// and the areas, and calls /api/crew itself with the member's session. The page never sees the key.
// In a browser the part is absent: `crewPhone()` is null, the page says so and still works.
// ⚠️ An area stays on the phone. The station only ever gets «in» or «out».
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { MultiPolygon } from 'geojson'

export type CrewAnswer = 'coming' | 'not_coming'
export type CrewCheck = 'notifications' | 'loud' | 'battery' | 'location'

/** What the phone knows about itself. */
export interface CrewPhoneState {
  deviceId: string
  /** the station has this phone with its present push token */
  registered: boolean
  /** `true` = in order, and for what this platform does not have */
  checks: Record<CrewCheck, boolean>
  /** id of the chosen sound (`sounds()`) */
  sound: string
  /** `inside` null = not known yet; the answer for ANY of the areas */
  area: { on: boolean; inside: boolean | null }
  /** answers the station has not taken yet */
  waiting: number
  /** the member switched the alarms off on this phone (`setMuted`) */
  muted: boolean
}

/** An alarm as this phone received it, readable without the station. Times are ISO 8601. */
export interface CrewPhoneAlarm {
  id: string
  /** only grows; compare it, it does not start at 1 */
  rev: number
  kind: 'alarm' | 'standdown' | 'test'
  title: string
  address: string
  text: string
  /** name of the alarmed group, '' = none */
  group: string
  lat: number | null
  lng: number | null
  received_at: string
  rang: boolean
  /** absent = nothing answered on this phone */
  answer?: CrewAnswer
  /** the station does not take that answer, and nobody tries again */
  refused?: boolean
}

export interface CrewPhonePlugin {
  state(): Promise<CrewPhoneState>
  /** After the sign-in and at each start: makes the key once and tells the station about this phone.
   *  Never asks the member anything. The phone also does it by itself when its push token changes. */
  register(): Promise<void>
  /** The system's question, or the settings page after a refusal. Resolves with the state after it. */
  ask(o: { what: CrewCheck }): Promise<CrewPhoneState>
  /** Everything this phone received and still keeps, newest first. */
  alarms(): Promise<{ alarms: CrewPhoneAlarm[] }>
  /** Through the phone's queue, like the buttons on the lock screen, and it stops the ringing.
   *  `sent` false = kept, and tried again until the station has it, unless it `refused`. `at` is ISO 8601. */
  answer(o: { alarmId: string; answer: CrewAnswer; at: string }): Promise<{ sent: boolean; refused?: boolean }>
  sounds(): Promise<{ sounds: { id: string; name: string }[] }>
  /** At the alarm's volume, until its end or `stopSound`. Playing another one ends the first. */
  playSound(o: { id: string }): Promise<void>
  stopSound(): Promise<void>
  chooseSound(o: { id: string }): Promise<void>
  /** The member's own switch for this phone: no alarm and no push for a message; a push that still
   *  arrives does not ring, `alarms()` has it all the same. The phone keeps it and tells the station
   *  (`muted` in `PUT /api/crew/devices/{id}`). Being away never does this: such a phone rings. */
  setMuted(o: { muted: boolean }): Promise<CrewPhoneState>
  /** GeoJSON, WGS84 `[lng, lat]`. null = the phone watches nothing. */
  setAreas(o: { areas: MultiPolygon | null }): Promise<void>
  /** The member is out: key, alarms, queue, areas and fences go. */
  stop(): Promise<void>
  /** An alarm arrived, changed or was tapped – also the tap that started the app: the phone keeps
   *  that one until somebody listens (`retainUntilConsumed`). */
  addListener(event: 'alarm', listener: (o: { id: string }) => void): Promise<PluginListenerHandle>
  /** Somebody tapped a message, also the tap that started the app: the page opens the list of them. */
  addListener(event: 'message', listener: () => void): Promise<PluginListenerHandle>
  /** Answered on the lock screen, or an answer of the queue reached the station. */
  addListener(event: 'answer', listener: (o: { alarmId: string; answer: CrewAnswer; sent: boolean; refused?: boolean }) => void): Promise<PluginListenerHandle>
  /** `state()` has something new. */
  addListener(event: 'state', listener: () => void): Promise<PluginListenerHandle>
}

/** An iPhone may ring only with its ring switch on: louder needs a permission Apple gives the app, not
 *  the member. `checks.loud` false says so there, and `ask({ what: 'loud' })` can do nothing. */
export const onIphone = () => Capacitor.getPlatform() === 'ios'

const plugin = registerPlugin<CrewPhonePlugin>('CrewPhone')

/** The phone's part, or null where there is none: a browser, or an app from before it. */
export const crewPhone = (): CrewPhonePlugin | null =>
  Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('CrewPhone') ? plugin : null
