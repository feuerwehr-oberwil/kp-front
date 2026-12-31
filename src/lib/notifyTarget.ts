// The routing target of a tapped system notification when the app was COLD-STARTED by the
// tap. A running app gets the target as a postMessage (sw-notify.js → the App listeners),
// but a killed app boots too late for that — so the SW opens '/?kpn=<target>' and the app
// consumes the param exactly once at mount, stripping it from the URL/history so a reload
// or bookmark never re-triggers the route.

/** Pure extraction — 'kpn' from a search string ('?kpn=divera' → 'divera'). */
export function extractNotifyTarget(search: string): string | null {
  const v = new URLSearchParams(search).get('kpn')
  return v || null
}

/** Does a target belong to one of the accepted surfaces? A target may carry a payload after the
 *  surface name — 'atemschutz:t123' points at one Trupp's card — so 'atemschutz' accepts both
 *  the bare form (old service workers / old pushes still send it) and any 'atemschutz:…'.
 *  ⚠️ Prefix + ':' only, never a bare startsWith: 'atemschutzXY' is a different target. */
export function matchesNotifyTarget(target: string, accepted: string[]): boolean {
  return accepted.some((a) => target === a || target.startsWith(`${a}:`))
}

let consumed = false
let bootTarget: string | null = null
/** the Einsatz the target belongs to: only its workspace may claim it */
let bootIncident: string | null = null
/** App has not taken the tap yet, so that Einsatz may still have to be opened (claimNotifiedEinsatz) */
let waitsForApp = false

/** Read-and-strip the boot notification target from the URL. Idempotent (StrictMode
 *  double-mount safe): the first call consumes the param; later calls return the held value
 *  until a surface claims it. */
function consumeBootNotifyTarget(): string | null {
  if (consumed) return bootTarget
  consumed = true
  try {
    bootTarget = extractNotifyTarget(window.location.search)
    if (bootTarget) {
      const url = new URL(window.location.href)
      bootIncident = url.searchParams.get('einsatz')
      waitsForApp = !!bootIncident
      url.searchParams.delete('kpn')
      url.searchParams.delete('einsatz')
      window.history.replaceState(null, '', url.pathname + url.search + url.hash)
    }
  } catch { bootTarget = null; bootIncident = null; waitsForApp = false }
  return bootTarget
}

/** One-shot claim by the surface that owns the target: returns the boot target if it names one
 *  of the `accepted` surfaces (bare or with a ':payload' suffix — see matchesNotifyTarget) and
 *  clears it — so a remounting consumer (e.g. IncidentWorkspace on an incident switch) can
 *  never route the same tap twice. The FULL target comes back; the claimer parses the suffix.
 *  A target that names its Einsatz goes only to that one (`incidentId`), after App has taken the tap. */
export function claimBootNotifyTarget(accepted: string[], incidentId?: string): string | null {
  const t = consumeBootNotifyTarget()
  const mine = !bootIncident || (!waitsForApp && bootIncident === incidentId)
  if (t && mine && matchesNotifyTarget(t, accepted)) {
    bootTarget = null
    bootIncident = null
    return t
  }
  return null
}

/** Hand a target to the workspace that opens for it, as if a notification had cold-started the
 *  app with it — the alarm row of another Einsatz (AtemschutzAlarmMeldung ·
 *  ForeignAtemschutzMeldungen) switches Einsatz, and the workspace that mounts for it claims
 *  'atemschutz:<truppId>' and opens the board ON that Trupp (IncidentWorkspace · route). null
 *  drops what still waits. */
export function handOverNotifyTarget(target: string | null, incidentId: string | null = null): void {
  consumeBootNotifyTarget()
  bootTarget = target
  bootIncident = target && incidentId
  waitsForApp = false
}

/** Keep a tap that names its Einsatz from the first moment of the page: on the PIN pad App is not
 *  there yet, and it takes the tap after the login (useNotifiedEinsatz). Called once by main.tsx. */
export function keepTappedNotifications(): void {
  navigator.serviceWorker?.addEventListener('message', (e: MessageEvent) => {
    const { type, target, incidentId } = (e.data ?? {}) as { type?: unknown; target?: unknown; incidentId?: unknown }
    if (type !== 'kp-notification-click' || typeof target !== 'string' || typeof incidentId !== 'string') return
    handOverNotifyTarget(target, incidentId)
    waitsForApp = true
    window.dispatchEvent(new Event('kp-notify-einsatz'))
  })
}

/** What Chromium hands a running app when its icon is used again (launch_handler · focus-existing). */
type LaunchQueue = { setConsumer: (consumer: (launch: { targetURL?: string }) => void) => void }

/** An icon shortcut used while the app runs: Chromium only focuses the window, so its target comes
 *  here. The launch that started this page is in its address already. Called once by main.tsx. */
export function keepLaunchedShortcuts(): void {
  let start: string | null = window.location.href
  const { launchQueue } = window as Window & { launchQueue?: LaunchQueue }
  launchQueue?.setConsumer(({ targetURL }) => {
    const own = targetURL === start
    start = null
    const target = targetURL && !own ? extractNotifyTarget(new URL(targetURL).search) : null
    if (!target) return
    handOverNotifyTarget(target)
    window.dispatchEvent(new Event('kp-notify-target'))
  })
}

/** One-shot claim by App: the waiting target that names its Einsatz. */
export function claimNotifiedEinsatz(): { incidentId: string; target: string } | null {
  const target = consumeBootNotifyTarget()
  if (!target || !bootIncident || !waitsForApp) return null
  const incidentId = bootIncident
  handOverNotifyTarget(null)
  return { incidentId, target }
}
