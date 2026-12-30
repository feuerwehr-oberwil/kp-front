// Deployment-admin auth — unlocks the /admin surface with the shared station ADMIN_SECRET,
// separate from the incident editor PIN (see backend app/api/admin.py). The admin session is
// an httpOnly cookie; this client only ever sees the {configured, authenticated} state.
import { appConfig } from '../config/appConfig'
import { ApiError, apiGet, apiPost } from '../lib/api'
import { withAuthLock } from '../lib/authLock'
import { endSession, settleSignOut, signOutOwed } from '../lib/signOutOwed'

export interface AdminSessionState {
  /** Whether ADMIN_SECRET is configured on this deployment at all (false → admin disabled). */
  configured: boolean
  /** Whether THIS browser already holds a valid admin session. */
  authenticated: boolean
}

/** A sign-out still owed ends this session too, so it goes first; until then the Verwaltung is closed. */
export async function getAdminSession(): Promise<AdminSessionState> {
  const settled = await settleSignOut()
  const session = await apiGet<AdminSessionState>('/api/admin/session')
  return settled ? session : { ...session, authenticated: false }
}

/** An owed sign-out first: sent later, it would end the session this opens. Under the cookie lock, so
 *  an «Abmelden» in another tab comes before or after it, and never leaves this session behind. */
export function adminLogin(secret: string): Promise<{ ok: boolean }> {
  return withAuthLock(async () => {
    if (signOutOwed() && !(await endSession())) throw new ApiError(0, appConfig.copy.login.connectionFailed)
    return apiPost<{ ok: boolean }>('/api/admin/login', { secret })
  })
}

export const adminLogout = () => apiPost<{ ok: boolean }>('/api/admin/logout')
