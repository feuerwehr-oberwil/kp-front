/** The one lock every request that SETS the login cookies takes: this page's refresh, sign-in and
 *  sign-out, and the service worker's refresh on a delivered push (public/sw-notify.js, same
 *  name). Without it a refresh answer landing after a sign-out set the cookies again, and one
 *  landing after a sign-in put the old account back (hunt 11.12.2026, Sol review of kp-front-3).
 *  A browser without Web Locks runs the request unlocked, as before. */
export const AUTH_LOCK = 'kp-auth-cookies'

export function withAuthLock<T>(run: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  return locks ? locks.request(AUTH_LOCK, run) : run()
}
