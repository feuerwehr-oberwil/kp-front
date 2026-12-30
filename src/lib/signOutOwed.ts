// An «Abmelden» the server has not confirmed. Without a network the session cookies stay in the
// browser, and only the server can end them: the next start with network would open the app as the
// person who left. So the device writes down that a sign-out is OWED before it asks, keeps the login
// screen (lib/auth) while it is, and sends it again until the server answered.

import { ApiError, apiPost } from './api'
import { withAuthLock } from './authLock'
import { linkSessionHeaders } from './linkMode'

/** The BroadcastChannel that tells the other tabs that this device's session ended. */
export const DENIAL_CHANNEL = 'kp-auth-denial'

const KEY = 'kp-sign-out-owed'
/** Storage refused the note (private mode, full): this page alone knows it. */
let unstored = false

export function signOutOwed(): boolean {
  try { return unstored || localStorage.getItem(KEY) !== null } catch { return unstored }
}

export function setSignOutOwed(owed: boolean): void {
  unstored = false
  try {
    if (owed) localStorage.setItem(KEY, '1')
    else localStorage.removeItem(KEY)
  } catch { unstored = owed }
}

/** Ask the server to end this device's login. True once it did, or says there is none. Under
 *  `withAuthLock`. Always as the ordinary app: a link page speaks for its link otherwise. */
export async function endSession(body?: { token: string }): Promise<boolean> {
  try { await apiPost('/api/auth/logout', body, linkSessionHeaders('/')) }
  catch (e) { if (!(e instanceof ApiError && e.status === 401)) return false }
  setSignOutOwed(false)
  return true
}

let settling: Promise<boolean> | null = null

/** Send an owed sign-out. True when none is owed (any more). Asked again under the lock: a sign-in
 *  that came first has replaced the session, and must not be ended. */
export function settleSignOut(): Promise<boolean> {
  if (!signOutOwed()) return Promise.resolve(true)
  settling ??= withAuthLock(async () => !signOutOwed() || await endSession()).finally(() => { settling = null })
  return settling
}
