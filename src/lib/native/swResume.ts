// Native-only checks before replacing a live WebView with a waiting build.
import { hasPendingWorkspaceWrite } from '../api/workspaceSync'
import { isTypingTarget } from '../hotkeys'
import { hasUnsettledLocalWrite } from '../idb'
import { shouldCheckNativeResume } from '../updatePolicy'

/** Local state must survive a reload, including writes not yet committed to the offline cache. */
function idleForUpdate(): boolean {
  return document.visibilityState === 'visible' && !isTypingTarget(document.activeElement)
    && !document.querySelector('select:focus,dialog[open],[role="dialog"],[role="alertdialog"],[data-sync="storage"],.pin-grid')
    && !hasUnsettledLocalWrite() && !hasPendingWorkspaceWrite()
}

/** The update check resolves when installation starts. Follow that worker until it can apply. */
async function checkNativeResume(r: ServiceWorkerRegistration, apply: () => void) {
  // Refresh even an existing waiting registration: after several deployments it can
  // point to an intermediate build. Offline, the installed copy can still take over.
  try { await r.update() } catch { /* use any build already on the device */ }
  if (r.waiting) { apply(); return }
  const worker = r.installing
  if (!worker) return
  const settled = () => {
    if (worker.state !== 'installed' && worker.state !== 'redundant') return
    worker.removeEventListener('statechange', settled)
    if (worker.state === 'installed') apply()
  }
  worker.addEventListener('statechange', settled)
}

/** Watch for a long background stay and cancel silent activation on renewed interaction. */
export function listenForResume(r: ServiceWorkerRegistration, isApplying: () => boolean, apply: (safe: boolean) => void) {
  let activity = 0
  const markActivity = () => { activity++ }
  window.addEventListener('pointerdown', markActivity, true)
  window.addEventListener('keydown', markActivity, true)
  let hiddenAt = document.visibilityState === 'hidden' ? Date.now() : null
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt ??= Date.now()
      markActivity()
      return
    }
    const away = hiddenAt === null ? 0 : Date.now() - hiddenAt
    hiddenAt = null
    if (isApplying() || !shouldCheckNativeResume(away)) return
    const since = activity
    void checkNativeResume(r, () => apply(since === activity && idleForUpdate()))
  })
}
