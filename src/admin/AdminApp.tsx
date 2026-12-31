import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useAuth } from '../lib/auth'
import { DENIAL_CHANNEL } from '../lib/signOutOwed'
import { AdminShell } from './AdminShell'
import { AdminUnlock } from './AdminUnlock'
import { adminLogout, getAdminSession } from './adminAuth'
import { appConfig } from './adminAppConfig'
import { getAdminCopy, loadAdminCopy, subscribeAdminCopy } from '../config/copy/admin'
import { NotLoaded } from './ui'
import { Splash } from '../components/Splash'
import './admin.css'

type AdminGate = 'probing' | 'unreachable' | 'disabled' | 'locked' | 'unlocked'

// Admin entry — its own lazy chunk (see main.tsx), so field users never download any of
// this. ONE gate: the deployment ADMIN_SECRET — independent of the kiosk roster login
// (decision 2026-07-08; shared read/write endpoints accept the admin session via
// UserOrAdmin/EditorOrAdmin). A kiosk session, when present, still stamps updated_by
// for audit; without one the stamps are NULL, same as the CLI.
export default function AdminApp() {
  const { logout } = useAuth()
  const [gate, setGate] = useState<AdminGate>('probing')

  // The admin texts (config/copy/admin.ts) load with the session probe, behind the same Splash:
  // nothing below renders before they are in the station's language. A language that lands later
  // (the boot's locale past main.tsx's budget) re-renders through the subscription.
  const copy = useSyncExternalStore(subscribeAdminCopy, getAdminCopy)
  /** `asks` counts the probes: each «Erneut versuchen» is one more */
  const [asks, setAsks] = useState(0)
  useEffect(() => {
    let alive = true
    /** an «Abmelden» ended the session while the first answer still waited for the texts */
    let ended = false
    void Promise.all([getAdminSession().catch(() => null), loadAdminCopy()])
      .then(([s]) => {
        if (!alive) return
        setGate(s === null ? 'unreachable' : !s.configured ? 'disabled' : s.authenticated && !ended ? 'unlocked' : 'locked')
      })
    // «Abmelden» in another tab (lib/auth) ends the Verwaltung too: ask again, so this one closes.
    // No answer closes it as well: nobody asks a second time
    const denials = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(DENIAL_CHANNEL)
    if (denials) {
      denials.onmessage = () => {
        void getAdminSession().then((s) => s.authenticated, () => false).then((open) => {
          if (!alive || open) return
          ended = true
          setGate((g) => (g === 'unlocked' ? 'locked' : g))
        })
      }
    }
    return () => { alive = false; denials?.close() }
  }, [asks])

  useEffect(() => {
    if (gate !== 'probing') document.title = `KP Front — ${copy.admin.shell.verwaltung}`
  }, [gate, copy])

  // Logging out of admin clears the admin session and any kiosk session (best-effort).
  const fullLogout = useCallback(async () => {
    try { await adminLogout() } catch { /* best-effort */ }
    await logout().catch(() => {})
  }, [logout])

  if (gate === 'probing') return <Splash />

  if (gate === 'disabled') {
    const c = appConfig.copy.admin.unlock
    return (
      <div className="adm-denied">
        <div className="adm-denied-card">
          <h1 className="adm-denied-title">{c.disabledTitle}</h1>
          <p className="adm-denied-tx">{c.disabledBody}</p>
          <div className="adm-denied-actions">
            {/* the admin pair, not the field app's: `.adm-save-btn` is the one accent-filled
                primary in /admin, `.adm-int-btn` the neutral secondary (admin.css) */}
            <a className="btn adm-save-btn" href="/">{appConfig.copy.admin.shell.toLageMap}</a>
            <button type="button" className="btn adm-int-btn" onClick={() => void fullLogout()}>{appConfig.copy.admin.shell.logout}</button>
          </div>
        </div>
      </div>
    )
  }

  // nobody refused anything: the secret would not help
  if (gate === 'unreachable') {
    return (
      <div className="adm-denied">
        <NotLoaded failed message={appConfig.copy.admin.unlock.unreachable} onRetry={async () => setAsks((n) => n + 1)} />
      </div>
    )
  }

  if (gate === 'locked') {
    return <AdminUnlock onUnlocked={() => setGate('unlocked')} onLogout={() => void fullLogout()} />
  }

  return <AdminShell />
}
