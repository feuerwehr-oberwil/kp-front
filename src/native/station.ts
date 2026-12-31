// The station the app belongs to: which one, the way in and the way out. The start file and the
// first screen know only this module, so a platform with another way in gives it a twin
// (scripts/native-build.ts).
import { Capacitor } from '@capacitor/core'
import { linkKindFromToken, linkTokenFromPath } from '../lib/linkMode'
import { proxy } from './proxy'

export type StationAnswer = { ok: true; url: string; name: string | null } | { ok: false; reason: 'address' | 'unreachable' | 'other' }

export const currentStation = async () => (await proxy.station()).url
/** Whether a KP Front answers there. */
export const askStation = (url: string) => proxy.choose(url, false)
/** The app belongs to it from now on; starts it on success, on `open` when an Einsatz was scanned. */
export async function takeStation(url: string, open = '/'): Promise<StationAnswer> {
  const answer = await proxy.choose(url, true)
  if (answer.ok) location.replace(open)
  return answer
}

/** Whether somebody is signed in, once the page is sure. The proxy hears it from the station itself. */
export const noteSignedIn = async (_yes: boolean): Promise<void> => undefined

/** Public, with invented data; the App Review uses it too. */
export const DEMO_STATION = 'https://demo.kp-front.ch'

/** The origin in what was typed or scanned: a bare host, or any link of the station. */
export function stationAddress(text: string): string | null {
  const typed = text.trim()
  if (!typed) return null
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`)
    const local = import.meta.env.MODE === 'app' && ['localhost', '127.0.0.1'].includes(url.hostname)
    // a mail address, or «station.ch@elsewhere» in a link: not what it looks like
    if (url.username || url.password) return null
    return (url.protocol === 'https:' || (local && url.protocol === 'http:')) && url.hostname.includes(local ? '' : '.') ? url.origin : null
  } catch { return null }
}

/** The way to the Einsatz (`/l/<token>`) in a scanned link. Not the Stations-Terminal's: that code makes
 *  the device a terminal. Nor the alerting system's, which comes as a text and never as a QR code: the
 *  dots in its token make both apps look for a file. */
export function einsatzPath(text: string): string | null {
  if (!stationAddress(text) || !text.includes('://')) return null
  const { pathname } = new URL(text.trim())
  const token = linkTokenFromPath(pathname)
  return token && !['terminal', 'alarm'].includes(linkKindFromToken(token)) && !token.includes('.') ? pathname : null
}

/** Leave the station: the session, every kept answer, the plans in «Dateien» and the page's own
 *  data. Then start again. Throws when the app could not delete its part; the station then stays. */
export async function leaveStation() {
  if (Capacitor.isPluginAvailable('PlanFolder')) await (await import('../lib/native/planSync')).forgetPlans()
  await proxy.leaveStation()
  await dropPageData()
  location.replace('/')
}

/** What the page itself keeps of a station. An open connection holds a database until its page is
 *  gone, so the start file calls this again before it asks for the next station. */
export async function dropPageData() {
  localStorage.clear()
  sessionStorage.clear()
  const databases = await indexedDB.databases()
  await Promise.all(databases.map(({ name }) => name && new Promise<void>((done) => {
    const gone = indexedDB.deleteDatabase(name)
    gone.onsuccess = gone.onerror = gone.onblocked = () => done()
  })))
}
