import { Component, type ErrorInfo, type ReactNode } from 'react'
import { appConfig } from '../config/appConfig'
import { reportClientError } from '../lib/reportError'
import { clearCrash, isLooping, recordCrash, type CrashRecord } from '../lib/crashLoop'
import { idbDel } from '../lib/idb'
import { recordTrouble } from '../lib/trouble'
import { Icon } from '../lib/icons'
import { TERMINAL_PATH } from '../lib/linkMode'
import { reloadAfterCrash } from '../lib/unattended'

// The ROOT boundary's repeat-crash escape («App zurücksetzen»): drop the two shell caches that a
// deterministic root throw can come from — the cached incident list (lib/api/incidents ·
// INCIDENT_LIST_CACHE) and the cached user (lib/auth · USER_CACHE) — and nothing else. The
// `kp-front-ws-*` workspace caches hold unsynced edits and are never touched here.
const SHELL_CACHE_KEYS = ['kp-front-incidents', 'kp-front-user'] as const

/** Clear the shell caches, forget the crash streak, and start over. Exported for the test. */
export async function resetShell(): Promise<void> {
  await Promise.all(SHELL_CACHE_KEYS.map((k) => idbDel(k)))
  clearCrash()
  location.reload()
}

// Guards the incident workspace: a render throw (malformed board anno, bad symbol SVG,
// unexpected hydrated workspace) would otherwise white-screen the kiosk mid-incident.
// We show a calm, recoverable fallback and NEVER clear localStorage — the offline cache
// (unsynced edits) stays intact for the reload.
//
// «Neu laden» alone is NOT enough to be recoverable, though: boot auto-reopens the last
// incident, so if the throw comes from that incident's data, reloading lands right back on it
// and the operator has no way out (the landing list is the other arm of App's ternary, and the
// only cache-clearing UI is behind /admin). The per-incident mount therefore also passes escape
// actions, escalating with the crash count (see lib/crashLoop):
//   1st crash  → reload, or close the incident and land on the launcher (loses nothing).
//   2nd+ crash → additionally discard this incident's local cached copy and re-pull from the
//                server. Destructive (unsynced edits go), so it stays hidden until reopening
//                has demonstrably already failed once.
// At the ROOT (no scopeId — the launcher, the login, a lazy chunk) a repeat crash instead offers
// «App zurücksetzen» (resetShell above): the only state a root throw can be reading is the two
// shell caches, so those go and the incidents stay.
interface Props {
  children: ReactNode
  /** incident id this boundary guards, for per-incident crash counting. Omit at the root. */
  scopeId?: string
  /** lossless escape: leave the incident and land on the launcher. */
  onCloseIncident?: () => void
  /** destructive escape: drop the locally cached workspace and re-pull from the server. */
  onDiscardLocal?: () => void
  /** does THIS device hold workspace changes the server has not acknowledged — read when the
   *  fallback renders, for the offline reason below. Omitted = unknown, and nothing is claimed. */
  hasUnsyncedChanges?: () => boolean
}
interface State {
  error: Error | null
  crash: CrashRecord | null
  /** `navigator.onLine`, kept live — «Lokale Kopie verwerfen» is refused while it is false */
  online: boolean
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, crash: null, online: typeof navigator === 'undefined' ? true : navigator.onLine }

  private readonly onOnline = () => this.setState({ online: true })
  private readonly onOffline = () => this.setState({ online: false })
  componentDidMount() {
    window.addEventListener('online', this.onOnline)
    window.addEventListener('offline', this.onOffline)
  }
  componentWillUnmount() {
    window.removeEventListener('online', this.onOnline)
    window.removeEventListener('offline', this.onOffline)
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Surface for debugging; do not touch persisted state.
    console.error('ErrorBoundary caught:', error, info.componentStack)
    // Also report to the server log so a field crash isn't invisible to the deployer.
    reportClientError(error, { kind: 'render', componentStack: info.componentStack ?? undefined })
    // Count it (survives the reload) so a second crash on the same incident can escalate.
    const crash = recordCrash(this.props.scopeId ?? '')
    // Remember it for the Rückmeldung prompt too: the server log gets the stack, but only the
    // operator can say what they were doing. Asked later, on the launcher — never here.
    recordTrouble(isLooping(crash, this.props.scopeId ?? '', Date.now()) ? 'crashLoop' : 'crash')
    this.setState({ crash })
    // the station PC has nobody to tap «Neu laden», and it holds no edits
    if (window.location.pathname === TERMINAL_PATH) reloadAfterCrash()
  }

  render() {
    if (!this.state.error) return this.props.children
    const eb = appConfig.copy.errorBoundary
    const { scopeId, onCloseIncident, onDiscardLocal, hasUnsyncedChanges } = this.props
    // Reopening this incident has already failed once → offer the destructive path too.
    const looping = isLooping(this.state.crash, scopeId ?? '', Date.now())
    // …and at the root, where there is no incident to close, the repeat offers the shell reset
    const rootLoop = looping && !scopeId
    // ⚠️ «Lokale Kopie verwerfen» is REFUSED offline (23.09.2026, option B of the UX review). It
    // drops this device's copy and reloads the Einsatz from the server — and with no connection
    // there is no server copy to reload, so the device would be left holding no Einsatz at all,
    // with whatever it had not sent gone with it. The row stays, disabled, with the reason
    // under it, so the way out is visible and says when it comes back. Online nothing changes.
    const discardBlocked = !this.state.online
    const unsynced = discardBlocked && !!hasUnsyncedChanges?.()
    return (
      <div className="login" role="alert">
        <div className="login-card eb-card">
          <div className="login-name" style={{ fontSize: 18 }}>{eb.title}</div>
          <p className="eb-body">{rootLoop ? eb.bodyRepeatRoot : looping ? eb.bodyRepeat : eb.body}</p>
          <div className="eb-actions">
            {rootLoop && (
              <button type="button" className="ip-btn primary" onClick={() => void resetShell()}>
                {eb.resetShell}
              </button>
            )}
            {/* On a repeat crash, reloading is the action that demonstrably does NOT work — so
                closing the incident becomes the primary and reload steps back to secondary. */}
            <button
              type="button"
              className={`ip-btn${looping ? '' : ' primary'}`}
              onClick={() => location.reload()}
            >
              {eb.reload}
            </button>
            {onCloseIncident && (
              <button
                type="button"
                className={`ip-btn${looping ? ' primary' : ''}`}
                onClick={onCloseIncident}
              >
                {eb.closeIncident}
              </button>
            )}
            {looping && onDiscardLocal && (
              <button type="button" className="ip-btn ip-btn-danger" onClick={onDiscardLocal} disabled={discardBlocked}>
                {eb.discardLocal}
              </button>
            )}
          </div>
          {looping && onDiscardLocal && (discardBlocked
            ? (
              <p className="eb-warn eb-blocked">
                <Icon id="warn" />
                <span>{eb.discardLocalOffline}{unsynced && <> <b>{eb.discardLocalOfflineUnsynced}</b></>}</span>
              </p>
            )
            : <p className="eb-warn">{eb.discardLocalHint}</p>)}
          {rootLoop && <p className="eb-warn">{eb.resetShellHint}</p>}
        </div>
      </div>
    )
  }
}
