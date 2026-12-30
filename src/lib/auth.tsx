import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { apiGet, apiPost, ApiError, isDenial, isUnverifiable, setRequestAccount, SESSION_EXPIRED_EVENT, SESSION_REFUSED_EVENT, SESSION_RESTORED_EVENT } from './api'
import { onReachable } from './connectivity'
import { idbGet, idbSet, idbDel } from './idb'
import { ensureSessionConfig, hasStationConfig, isDemoMode, loadDeploymentConfig } from './deploymentConfig'
import { notifyAccountKnown } from './accountKnown'
import { USER_CACHE } from './userCache'
import { syncMediaCacheAuth } from './authMediaCache'
import { setCreateOwner } from './api/localIncidents'
import { denyWorkspaceCache, setWorkspaceCacheOwner } from './api/workspaceCacheOwner'
import { noteSessionUntil } from './offlineFacts'
import { linkPageOwnsSession } from './linkMode'
import { isNativeApp } from './nativePlatform'
import { setPushSession } from './nativePushSession'
import { forgetPushRegistration } from './push'
import { withAuthLock } from './authLock'
import { setDraftOwner } from './draftKeep'
import { DENIAL_CHANNEL, endSession, setSignOutOwed, settleSignOut, signOutOwed } from './signOutOwed'
import { appConfig } from '../config/appConfig'

// The demo's public PIN (shown to every visitor) — used to auto-sign-in on demo instances so
// there's no login screen. Only ever sent when isDemoMode() is true; real stations never use it.
const DEMO_PIN = '000000'

// Authenticated user as returned by the backend. role === 'editor' grants
// edit rights; 'viewer' is read-only (can pan / zoom / inspect, never mutate).
export interface AuthUser {
  id: string
  username: string
  display_name: string
  role: 'editor' | 'el' | 'viewer'
  color: string | null
  last_login: string | null
  /** start this login in the Einsatzleiter view (frontend default; device pref overrides) */
  el_view_default?: boolean
  /** when this device's login lapses unless renewed (the refresh token's expiry, ISO) — the
   *  «Anmeldung» row of «Alarm auf diesem Gerät» (lib/alarmReadiness). Absent on a link session. */
  session_until?: string | null
  /** this is an Einsatz-Link session (/l/<token>), not a login: a viewer narrowed to ONE
   *  incident, whose backend surface is an allowlist of reads (see incidentLink.ts). Surfaces
   *  gate on it to hide what would 403 — reports, printing, alarms, and every write. */
  link_scoped?: boolean
  /** the one incident that session may see — the app opens it directly instead of listing */
  link_incident_id?: string
  /** WHICH link this session came in on. `alarm`, `view` and `terminal` (the enrolled
   *  Stations-PC) are read-only; `atemschutz` is the Atemschutz-Link (the QR a non-FU scans to
   *  run only the Überwachungstafel of this one Einsatz) and `atemschutz-standing` its
   *  station-level twin (the laminated QR — same surface, standing credential). Both MAY
   *  write — the trupp slice of the workspace, journal rows of kind 'team', and `atemschutz.*`
   *  events. Everything else still 403s, so the app renders those sessions as the lite board
   *  and nothing more (IncidentWorkspace · `asLink`). */
  link_kind?: 'alarm' | 'view' | 'atemschutz' | 'atemschutz-standing' | 'terminal'
}

/** The two Atemschutz-link kinds behave identically in the app — only the credential (and its
 *  revocation lever) differs, which is the backend's business. One predicate, so a surface
 *  cannot honour one and forget the other. */
export const isAtemschutzLinkKind = (kind: AuthUser['link_kind']): boolean =>
  kind === 'atemschutz' || kind === 'atemschutz-standing'

// One tappable roster tile from GET /api/auth/roster (no PIN / username here —
// identity is chosen by tapping, then confirmed by the PIN pad).
export interface RosterEntry {
  id: string
  display_name: string
  role: 'editor' | 'el' | 'viewer'
  color: string | null
}

interface AuthContextValue {
  user: AuthUser | null
  /** true until the initial /me probe settles, so the gate can hold a splash */
  loading: boolean
  /** the initial probe left `user` null because the server could not be ASKED (offline, timeout,
   *  restarting) — as opposed to it having said «no». The Einsatz-Link door reads this so a phone
   *  that merely lost signal is told so, instead of «Dieser Link gilt nicht mehr». */
  probeUnreachable: boolean
  /** the session died mid-use and the transparent refresh could not repair it (api ·
   *  SESSION_EXPIRED_EVENT). `user` stays set while that is all we know — the workspace keeps
   *  working on its local cache — so a surface has to SAY it; this is the one flag that surface
   *  reads. It is withdrawn once the server has ANSWERED: a live /me or a successful refresh
   *  clears it, and a refusal ends the session outright (see the listener below). Cleared by a
   *  fresh login or a logout. */
  sessionExpired: boolean
  /** the server has not confirmed the last «Abmelden» on this device (lib/signOutOwed). It is sent
   *  again until it does, and nothing opens on the old session meanwhile, a new start included. Said
   *  on the login screen; a sign-in with the PIN lifts it. */
  signOutOpen: boolean
  login: (userId: string, pin: string) => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

// Cache the last-known user so the PWA stays usable OFFLINE: when the /me probe fails
// because the server could not be asked (offline, timeout, restarting — not a 401), the
// httpOnly cookie is still present in the browser but unverifiable, so we optimistically
// restore the cached identity instead of bouncing to the login screen. A real 401 (online,
// session gone) clears it.
// A link session is deliberately NEVER cached (and landing on one CLEARS the cache): the
// offline restore above is a promise that the httpOnly cookie is still good — true for a
// station tablet whose 8h/90d session simply can't be verified right now, false for an
// Einsatz-Link, which stops being valid the moment the Einsatz is closed or the link expires,
// with nothing on the device able to notice. Cached, a responder's phone would keep re-opening
// a read-only Einsatz view long after that Einsatz ended, and no online probe would ever come
// to correct it. It is also not the case the cache exists for: a personal phone opening a link
// from an alert isn't the installed PWA that must survive a cellar with no signal.
function readCachedUser(): Promise<AuthUser | null> {
  return idbGet<AuthUser>(USER_CACHE)
}
function writeCachedUser(u: AuthUser | null) {
  void (u && !u.link_scoped ? idbSet(USER_CACHE, u) : idbDel(USER_CACHE))
}

/** How long a sign-out's push DELETE may take (lib/push · forgetPushRegistration). It runs beside
 *  the logout POST, never before it: a DELETE on a live link answers well under a second, and
 *  three seconds cover a slow radio. One that does not get through costs nothing – the browser
 *  has already unsubscribed, and the sender prunes the dead endpoint at the next alarm. */
const PUSH_CLEANUP_TIMEOUT_MS = 3_000

/** The /me bound when a cached user is waiting behind it. The default 20 s is right for a
 *  request nothing else can answer — but here the cached user IS the answer until the server
 *  speaks (the boot opens on it at once, see the probe below), so a half-open link need not hold
 *  a request open for long; the next poll corrects a slow-but-alive server. */
const CACHED_PROBE_TIMEOUT_MS = 7_000

/** How long the boot probe waits for the session-bearing config re-read before mounting the app,
 *  on a device that already holds the station's config. One that holds only the public parts
 *  waits for the read itself (bounded by the request's own timeout). */
const SESSION_CONFIG_BUDGET_MS = 4_000

/** How often the login screen sends an owed sign-out again. Nothing else asks the server there, and
 *  a network that comes back does not always say so (lib/connectivity). */
const SIGN_OUT_RETRY_MS = 15_000

/** Apart from the login's chunk; the service worker holds it, so it runs offline too. */
const sweepCopies = () => { void import('./signOutSweep').then((m) => m.sweepSignedOut()).catch(() => { /* the copies stay, locked */ }) }

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)
  const [probeUnreachable, setProbeUnreachable] = useState(false)
  const [sessionExpired, setSessionExpired] = useState(false)
  const [signOutOpen, setSignOutOpen] = useState(false)

  /** Set the session AND tell the offline caches whose it is, in ONE step. Deliberately not an
   *  effect: App mounts INSIDE this provider, so its own effects (opening the boot Einsatz off
   *  the cache) run before ours would, and would read against a stale owner. */
  const adoptUser = useCallback((u: AuthUser | null) => {
    setCreateOwner(u?.role === 'editor' && !u.link_scoped ? u.id : null)
    setWorkspaceCacheOwner(u?.id ?? null)
    setRequestAccount(u?.id ?? null)
    setDraftOwner(u?.id ?? null)
    noteSessionUntil(u?.session_until)
    setUser(u)
  }, [])

  // Cross-tab denial. The session cookie is shared by every tab, so a refusal in one tab must lock
  // the others too — otherwise a second tab keeps serving cached reads, and can even re-grant the
  // media worker on a service-worker controllerchange, until its OWN next server contact notices
  // (that convergence-on-next-401 still stands — api · SESSION_EXPIRED_EVENT — this only makes it
  // immediate). One BroadcastChannel carries the denial; a receiver runs the same lockdown locally,
  // minus the re-broadcast. Proportionate: no shared state, no leader, just a one-shot signal.
  const denialChannel = useRef<BroadcastChannel | null>(null)

  /** Bumped by EVERY local denial (a logout, a broadcast from another tab, a confirmed refusal).
   *  The boot probe captures it before its `/me` await and re-checks after: a denial that fires
   *  WHILE the probe is in flight must win, so the offline-fallback restore cannot resurrect the
   *  very session that was just ended (SEC-10 — denial resurrection). */
  const denialEpoch = useRef(0)
  /** Bumped by every successful sign-in (PIN, demo) and every sign-out by hand. A `/me` sent BEFORE
   *  it (the boot probe, the check after `kp:session-expired`) asked about the old session: its
   *  refusal must not end the new one, and its 200 must not open a session that was signed out. */
  const signInEpoch = useRef(0)

  /** The local half of a denial: lock the workspace cache, drop the view to the kiosk login, and
   *  forbid an offline restore. Shared by a locally-detected refusal and one another tab broadcast.
   *  Owner-stamped unsynced work stays on disk, gated to the same account's next sign-in. */
  const denyLocally = useCallback(() => {
    denialEpoch.current++ // invalidate any boot restore whose probe is still awaiting
    denyWorkspaceCache()
    adoptUser(null)       // …and the effect below tells the worker (authMediaCache · «logged-out»)
    writeCachedUser(null) // no offline restore may resurrect a session the server has ended
  }, [adoptUser])

  /** A reachable server refused this session. The device loses its cached VIEW at once — a null
   *  user IS the lock, since the kiosk login is what the gate renders then (main · Gate) — while
   *  everything unsynced stays on disk, gated to the same account's next sign-in
   *  (api/workspaceCacheOwner · denyWorkspaceCache). Deleting the operator's unflushed work because
   *  their 8 h token ran out would be the worse failure of the two. Also tells the other tabs. */
  const denySession = useCallback(() => {
    denyLocally()
    denialChannel.current?.postMessage('denied')
  }, [denyLocally])

  /** …and the app is told first, while it is still mounted. A sign-out by hand is not a refusal. */
  const refuseSession = useCallback(() => {
    window.dispatchEvent(new Event(SESSION_REFUSED_EVENT))
    denySession()
  }, [denySession])

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return // e.g. an old WebView: falls back to next-401 convergence
    const channel = new BroadcastChannel(DENIAL_CHANNEL)
    denialChannel.current = channel
    // Another tab was refused. Do NOT re-broadcast (denyLocally, not denySession) — the sender
    // already told everyone, and echoing would loop.
    channel.onmessage = (e) => { if (e.data === 'denied') { denyLocally(); setSignOutOpen(signOutOwed() && !linkPageOwnsSession()) } }
    return () => { channel.close(); denialChannel.current = null }
  }, [denyLocally]) // stable: one channel for the page's life

  // Demo instances skip the login screen: on a fresh visit (no session) auto-sign-in as the
  // demo editor so a visitor lands straight in the action. Fetch the roster, pick the editor,
  // login with the public demo PIN. Failure falls through to the normal login screen.
  const tryDemoAutoLogin = async (): Promise<AuthUser | null> => {
    if (!isDemoMode()) return null
    // ⚠️ Never on a link page. A `/l/<token>` page speaks only for its own link session (lib/
    // linkMode), so signing an account in there would hand it a login every request then refuses
    // to use — a demo visitor whose link had lapsed would sit inside a fully broken app instead
    // of the honest «Link abgelaufen» card, whose reload re-exchanges the token in the address.
    if (linkPageOwnsSession()) return null
    try {
      const roster = await apiGet<RosterEntry[]>('/api/auth/roster')
      const editor = roster.find((r) => r.role === 'editor') ?? roster[0]
      if (!editor) return null
      const demoUser = await withAuthLock(() => apiPost<AuthUser>('/api/auth/login', { user_id: editor.id, pin: DEMO_PIN }))
      signInEpoch.current++
      // Boot fetched the config before this session existed, so it got the public parts only
      // (no fleet, no map layers, no CARTO key). Mount the app only after the read with the
      // session, or a first-time visitor sees a station without its data until reloading.
      const epoch = denialEpoch.current
      try { await loadDeploymentConfig() } catch { /* keep the booted config */ }
      // …and without it there is no app to land in: the login screen instead (see `login`).
      // The same when another tab signed out while the config was read.
      if (!hasStationConfig() || denialEpoch.current !== epoch) return null
      return demoUser
    } catch { return null }
  }

  // On mount, ask the backend who we are. A 401 just means "not logged in" (normal
  // cold-start) — on the demo we then auto-sign-in. A server that could not be asked (offline,
  // timeout, restarting — api · isUnverifiable) keeps the cached user so an installed PWA opens
  // straight into the app with no signal.
  //
  // ⚠️ A device with a cached user opens on it AT ONCE and asks behind the app (cold-start sweep
  // 01.11.2026): waiting for /me put one to three round trips (a lapsed 8 h access cookie means
  // 401 → refresh → /me) in front of every launch, each one a second or more on a phone waking its
  // radio. It shows nothing the offline boot does not already show for as long as there is no
  // signal; a refusal, when it arrives, locks the device exactly as a mid-use one does
  // (denySession).
  //
  // This probe used to answer a 403 by POSTing `/api/auth/logout` and asking once more: a dead
  // Einsatz-Link cookie made every credential-gated route refuse, and the kiosk login was
  // unreachable behind it for up to 12 h. That trap is gone at the root (02.09.) — the ordinary
  // app tells the server it is not a link page, so a link cookie is not read here at all
  // (lib/linkMode · backend auth/incident_link · LINK_MODE_HEADER) — and the repair itself was
  // the coupling the maintainer named: one 403 for any reason at all signed the device out.
  useEffect(() => {
    let alive = true
    void (async () => {
      // Snapshot the denial epoch BEFORE anything awaits: a logout/deny landing during the probe
      // below (this tab, or a broadcast from another) bumps it, and the offline restore must lose
      // to it — see the isUnverifiable branch.
      const denialEpochAtStart = denialEpoch.current
      const signInAtStart = signInEpoch.current
      // Somebody signed out here and the server has not heard it: the cookies still open the app as
      // that person. So nobody is asked who is signed in – the login screen, until it is settled.
      if (signOutOwed()) {
        await idbDel(USER_CACHE) // the page may have died before it was gone
        // a page that speaks for its own link session (lib/linkMode) never uses those cookies
        if (!linkPageOwnsSession()) {
          setSignOutOpen(true)
          setLoading(false)
          sweepCopies()
          return
        }
      }
      const cached = await readCachedUser()
      // At once only on a device that also holds the station's config (the boot seeded it from
      // the offline copy). One that holds the public parts alone waits for the read below.
      const openAtOnce = !!cached && hasStationConfig()
      if (cached && openAtOnce && alive && denialEpoch.current === denialEpochAtStart) {
        adoptUser(cached)
        setLoading(false)
      }
      const probe = () => apiGet<AuthUser>('/api/auth/me', cached ? { timeoutMs: CACHED_PROBE_TIMEOUT_MS } : undefined)
      try {
        const u: AuthUser = await probe()
        // signed out (or in as somebody else) in the app that opened on the cached user meanwhile
        if (signInEpoch.current !== signInAtStart) return
        // A live 200 lifts a denial that landed BEFORE it; one that lands while the config is
        // read below (a logout in another tab) wins, as it does for a login (see `login`).
        const epochAtAnswer = denialEpoch.current
        // The boot config was fetched BEFORE this probe. With the access cookie expired and only
        // the refresh cookie alive — and on an Einsatz-Link page, whose session did not exist
        // yet — `/api/config` answered a caller without a session: no 401, so no refresh, and
        // only the public parts (backend api/config · get_config). The probe above is what
        // refreshed the session, so read again now (only when the last answer had no session),
        // before the app mounts and reads the fleet, the Atemschutz numbers and the map layers.
        // Not awaited when the app is already open on the cached user: there is no splash to
        // hold. A device that holds the station's config from an earlier session waits a
        // bounded time — a slow link must not hold the splash twice, and a late answer still
        // lands in the singleton and the offline cache. A device that holds only the public
        // parts waits for the answer: the app is not this station's without it.
        const reread = ensureSessionConfig()
        if (!openAtOnce) {
          await (hasStationConfig()
            ? Promise.race([reread, new Promise((r) => setTimeout(r, SESSION_CONFIG_BUDGET_MS))])
            : reread)
          // The session is good but the config read failed: no app without the station's data.
          // Say «not reachable» (the login screen and the link page offer the retry); the
          // session cookie stays, so the next start or a new login reads again.
          if (!hasStationConfig()) {
            if (alive) setProbeUnreachable(true)
            return
          }
        }
        if (denialEpoch.current !== epochAtAnswer) return
        if (alive) { adoptUser(u); writeCachedUser(u) }
      } catch (e) {
        if (!alive || signInEpoch.current !== signInAtStart) return
        if (isUnverifiable(e)) {
          // A logout/deny that fired while this probe was awaiting must WIN: restoring `cached`
          // here re-adopts the user and clears the denial (adoptUser → setWorkspaceCacheOwner),
          // silently reversing the logout. Only a live 200 above may lift a denial; the offline
          // fallback may not. Stay locked and require a fresh login.
          if (denialEpoch.current !== denialEpochAtStart) return
          // unverifiable, not refused — the cached session stays usable (adopted above, or
          // here when the device holds no station config: offline there is nothing to wait for)
          if (cached && !openAtOnce) adoptUser(cached)
          if (!cached) setProbeUnreachable(true)
        } else if (isDenial(e)) {
          // A reachable refusal, 401 OR 403, clears the cached identity — or a later OFFLINE boot
          // would restore a login the server has already rejected (SEC-10). Only a 401 means
          // «not logged in», so only it lets the demo auto-sign-in; a 403 just lands on the login.
          // The app already open on the cached user is locked like a session refused mid-use.
          if (cached) refuseSession()
          else writeCachedUser(null)
          if (e instanceof ApiError && e.status === 401) {
            const demoUser = await tryDemoAutoLogin() // demo → straight in; real stations → login screen
            if (alive && demoUser) {
              adoptUser(demoUser)
              writeCachedUser(demoUser)
              // The cold boot's own refused refresh fired SESSION_EXPIRED_EVENT before this
              // login existed, and that flag would banner «Anmeldung abgelaufen» over a
              // session that is seconds old. Lift it exactly as the kiosk login() does.
              setSessionExpired(false)
            }
          }
        }
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [adoptUser, refuseSession]) // stable: the boot probe runs once per mount

  // The one listener for a session that died mid-use — and the one place that decides what that
  // MEANS. `kp:session-expired` fires when the refresh was REFUSED (api · tryRefresh tells a
  // refusal from a server it could not reach). Still ask once before locking anything:
  //
  //   · a reachable 401/403 → the session is genuinely gone. Lock this device out of its caches
  //     immediately (denySession); unsynced work is kept, not deleted.
  //   · silence (offline, gateway, timeout) → NOTHING has been confirmed. The flag alone stands, the
  //     Meldung says «Änderungen bleiben auf diesem Gerät», and the cached user, the cached media
  //     and the cached workspace are as good as they were a minute ago. A cellar with no signal
  //     must never be answered by signing the tablet out. The question is asked AGAIN once the
  //     server answers anything (connectivity · onReachable), so the row never outlives the doubt.
  //   · a live /me, or a refresh that succeeded meanwhile (SESSION_RESTORED_EVENT) → the session
  //     works: withdraw the warning (sweep 09.11.2026, UX.1 — it used to stand until a sign-in).
  //
  // Single-flight PER SESSION: every failing request re-fires the event, and one answer settles
  // all of them. A check sent before a sign-in asked about the old session: its answer, 200 or
  // refusal, is not about the new one and is dropped — and it does not stand in for a check of
  // the new session either.
  useEffect(() => {
    let alive = true
    /** the sign-in epoch the check in flight asks about, or null */
    let askingFor: number | null = null
    let standing = false
    const withdraw = () => { standing = false; setSessionExpired(false) }
    const ask = () => {
      const signInAtAsk = signInEpoch.current
      if (askingFor === signInAtAsk) return
      askingFor = signInAtAsk
      const current = () => alive && signInEpoch.current === signInAtAsk
      void (async () => {
        try {
          const u = await apiGet<AuthUser>('/api/auth/me', { timeoutMs: CACHED_PROBE_TIMEOUT_MS })
          if (!current()) return
          adoptUser(u)
          writeCachedUser(u)
          withdraw()
        } catch (e) {
          if (current() && isDenial(e)) { standing = false; refuseSession() }
        } finally {
          if (askingFor === signInAtAsk) askingFor = null
        }
      })()
    }
    const onExpired = () => {
      standing = true
      setSessionExpired(true)
      ask()
    }
    const offReachable = onReachable(() => { if (standing) ask() })
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired)
    window.addEventListener(SESSION_RESTORED_EVENT, withdraw)
    return () => {
      alive = false
      offReachable()
      window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired)
      window.removeEventListener(SESSION_RESTORED_EVENT, withdraw)
    }
  }, [adoptUser, refuseSession]) // stable: one listener for the page's life

  // Send an owed sign-out until the server confirms it.
  useEffect(() => {
    if (!signOutOpen) return
    let alive = true
    const send = () => { void settleSignOut().then((settled) => { if (alive && settled) setSignOutOpen(false) }) }
    send()
    const timer = setInterval(send, SIGN_OUT_RETRY_MS)
    window.addEventListener('online', send)
    return () => { alive = false; clearInterval(timer); window.removeEventListener('online', send) }
  }, [signOutOpen])

  // Whoever needs the session to load something says so through lib/accountKnown.
  const userId = user?.id
  useEffect(() => {
    if (userId) notifyAccountKnown()
  }, [userId])

  // Protected media is cached only for a known real-user client. Do not signal during the
  // initial probe: `user === null` still means "unknown" then, not "logged out". Once the
  // probe settles, logout/session expiry clears media, a user change changes cache ownership,
  // and an Einsatz-Link becomes network-only without consuming the station cache.
  useEffect(() => {
    if (loading) return
    syncMediaCacheAuth(user)
    // a server that could not be asked has not said that nobody is signed in; a sign-out or a refusal has
    if (isNativeApp() && (user || !probeUnreachable || denialEpoch.current > 0)) void import('../native/station').then((m) => m.noteSignedIn(!!user && !user.link_scoped))
  }, [loading, user, probeUnreachable])

  // Throws ApiError on a bad PIN (401) or cooldown (429) so LoginScreen can show
  // the backend's German `detail` (and disable the pad on a Retry-After).
  const login = async (userId: string, pin: string) => {
    // under the cookie lock, like the sign-out below: a push's refresh answer cannot land after it (lib/authLock)
    // An owed sign-out goes first, under the same lock: it ends the Verwaltung and the link session of
    // the last person too, and cannot be sent for the new session. ⚠️ A server that refuses it does
    // not keep anybody out; the Verwaltung of the last person is then ended by itself.
    const u = await withAuthLock(async () => {
      const settled = !signOutOwed() || await endSession()
      const answer = await apiPost<AuthUser>('/api/auth/login', { user_id: userId, pin })
      if (!settled) await apiPost('/api/admin/logout').catch(() => {})
      setSignOutOwed(false)
      return answer
    })
    signInEpoch.current++
    // ⚠️ Re-read the deployment config now that there IS a session, and BEFORE the user is
    // adopted: adopting mounts the app. A caller without a session gets the public parts only
    // (backend api/config · get_config), and the boot fetch necessarily ran before this login —
    // on a device that never held a session the app would mount without fleet, map layers and
    // the station's Atemschutz numbers. A later boot re-reads too (probe effect above).
    // A device that already holds the station's config goes on with it when the read fails.
    // One that holds only the public parts does not get an app with the shipped defaults in
    // place of its station: the login screen says so and the PIN is entered again.
    const epoch = denialEpoch.current
    try { await loadDeploymentConfig() } catch { /* keep the booted config */ }
    if (!hasStationConfig()) throw new ApiError(503, appConfig.copy.login.configFailed)
    // A logout or a refusal that landed during that read (another tab shares the cookies) wins:
    // adopting now would reopen the caches it has just closed.
    if (denialEpoch.current !== epoch) throw new ApiError(401, appConfig.copy.login.loginFailed)
    // The account is back: this is what lifts a denial and hands the offline cache — including
    // any edit that never reached the server — to the user who left it there.
    if (isNativeApp()) setPushSession(u.id)
    adoptUser(u)
    setSessionExpired(false)
    setSignOutOpen(false)
    writeCachedUser(u)
  }

  const logout = async () => {
    signInEpoch.current++
    // This browser stops receiving alarms for the account it leaves. Beside the logout, not
    // awaited: the POST leaves at once with the cookies of the session being ended, as always.
    // A phone app awaits it: the logout ends its token in the same transaction.
    const cleanup = forgetPushRegistration(PUSH_CLEANUP_TIMEOUT_MS)
    const token = isNativeApp() ? await cleanup : undefined
    // written down before it is sent: a page that dies meanwhile finds it at the next start
    setSignOutOwed(true)
    const ended = await withAuthLock(() => endSession(token ? { token } : undefined))
    // Signing out is a refusal the operator asked for: the caches close behind it exactly as
    // they do on a server-side revocation, and unsynced edits wait for the same user's return.
    denySession()
    setSessionExpired(false)
    setSignOutOpen(!ended)
    sweepCopies()
  }

  return (
    <AuthContext.Provider value={{ user, loading, probeUnreachable, sessionExpired, signOutOpen, login, logout }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider')
  return ctx
}
