// Service-worker lifecycle. registerType is 'prompt' (vite.config.ts): a new build does NOT
// silently take over mid-work — it installs and WAITS, so the running app is never reloaded
// out from under an operator mid-incident (the 3am rule: nothing surprising). Two surfaces:
//   · Boot window: an update discovered right after page load, before any interaction, is
//     applied silently — nothing is in progress yet, so the reload is invisible and simply
//     reopening the app after a deploy auto-updates.
//   · Native WebView: a long background stay gives the resumed page another chance to apply,
//     after checking for open editors and writes still on their way to disk.
//   · Mid-session: a waiting build is ANNOUNCED via onUpdateAvailable (UpdateBanner), and on
//     every platform but iOS the announcement carries «Jetzt aktualisieren» — one tap through
//     `applyUpdateNow` (16.09.2026). The automatic in-place apply stays off: the skipWaiting
//     dance wedges on iOS standalone (the reload lands back on the old build — field reports
//     2026-07-08/09), which is why iOS still reads «App schliessen & neu öffnen». Android needs
//     the button, because there a waiting build activates only when EVERY client of the origin
//     is gone — the installed app AND any forgotten browser tab on the same site, so swiping the
//     app away changes nothing (field report 16.09.2026). (There is no manual "check for
//     updates" — the 5-min poll + visibility-resume check discover deploys automatically.)
// Applies go through applyWaitingBuild(); a watchdog forces the reload if the SW
// 'controlling' event never delivers one — vite-plugin-pwa's updateSW() only POSTS
// skipWaiting. They share a localStorage-backed attempt budget (updatePolicy): iOS
// standalone can wedge a waiting worker so activation never happens, and can also reset
// sessionStorage across the watchdog's forced reloads, which made a session-scoped retry
// cap useless (field report 2026-07-08). A silent apply that never lands surrenders to
// the banner — the operator keeps a working (old) build plus the restart hint.
// Automatic reloads carry the snail's launch clock into the next static boot cover
// (snailLaunch + index.html): applying an update must not show a second entrance.
//   · Data from a newer build (sweep 30.10.2026 #19): an Einsatz saved by a newer build turns
//     the workspace read-only and calls `requireNewerBuild` — this module looks for that build
//     and reloads into it by itself, at any time (the automatic budget still caps it). Only if
//     none arrives does `onNewerBuildMissing` raise the one «Neuere App-Version nötig» row.
//   · Phone app: its next version comes from the store. Both buttons open the store page, and the
//     server can name the oldest version that is still good (`noteOldestApp`).
import { registerSW } from 'virtual:pwa-register'
import { autoApplyBudgetLeft, NEWER_BUILD_GRACE_MS, recordAutoApply, RELOAD_WATCHDOG_MS, RESUME_CHECK_MIN_GAP_MS, shouldAutoApply, type AutoApplyRecord } from './updatePolicy'
import { isNativeApp } from './nativePlatform'
import { BUILD_TIME, GIT_SHA, STORE_VERSION } from './buildInfo'
import { STORE_PAGE } from './storePage'
import { forgetSnailLaunch, rememberSnailLaunch } from './snailLaunch'

// Build identity for the landed-vs-stalled comparison. The git sha ALONE is not enough:
// Docker/Railway builds have no .git (dockerignored), so every prod build reported
// GIT_SHA='dev' — a landed update then compared dev===dev, was misdiagnosed as STALLED,
// the «Aktualisiert» toast never fired, and the auto-apply budget was never reset. After
// enough deploys in one 6 h window the budget ran dry and every reload showed the banner
// (field report 2026-07-18). BUILD_TIME is stamped per `vite build`, so this is unique
// per deployable build even without git.
const BUILD_ID = `${GIT_SHA}@${BUILD_TIME}`

// 5 min, not hourly: with no manual check, an app that stays FOREGROUNDED (active incident,
// desk testing) discovers a deploy only through this poll — the visibility-resume check never
// fires. The check is a conditional GET of sw.js (304 when unchanged), so the cost is nil.
const UPDATE_INTERVAL_MS = 5 * 60 * 1000
// stamped with the OLD build's git sha before the update reload; consumed at next boot to
// tell a real update (sha changed) from a STALLED one (same sha — iOS sometimes never
// activates the waiting worker, so the watchdog reload lands back on the old build).
// localStorage, not sessionStorage: iOS standalone reloads may open a fresh session.
const JUST_UPDATED_KEY = 'kp-sw-just-updated'
const ATTEMPTS_KEY = 'kp-sw-auto-attempts'    // persisted automatic-apply budget (see updatePolicy)

const readAttempts = (): AutoApplyRecord | null => {
  try {
    const v = localStorage.getItem(ATTEMPTS_KEY)
    return v ? (JSON.parse(v) as AutoApplyRecord) : null
  } catch {
    // storage unreadable (private mode) → report an exhausted budget: with no way to COUNT
    // attempts, automatic applies could loop — the banner path stays available
    return { n: Number.MAX_SAFE_INTEGER, at: Date.now() }
  }
}
const spendAttempt = () => {
  try { localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(recordAutoApply(readAttempts(), Date.now()))) } catch { /* ignore */ }
}

let updateSW: ((reloadPage?: boolean) => Promise<void>) | null = null
let registration: ServiceWorkerRegistration | undefined
let updateWaiting = false
let applying = false
// ⚠️ A SET, not one callback. It used to be a single subscriber «by design — the app mounts
// exactly one UpdateBanner»; since 16.09.2026 the menu carries the same «Jetzt aktualisieren»
// button (a dismissed banner is exactly the state somebody goes looking in the menu for), so
// two places listen and both must hear the retraction.
const listeners = new Set<(available: boolean) => void>()
const notify = (available: boolean) => { for (const cb of [...listeners]) cb(available) }
let loadedAt = 0
let interacted = false
// Every reload this module wants goes through reloadOnce() — see applyWaitingBuild for why a
// second location.reload() while the first navigation commits is the thing to avoid.
let reloadStarted = false
let resumeLaunch = false
const reloadOnce = () => {
  if (reloadStarted) return
  reloadStarted = true
  if (resumeLaunch) rememberSnailLaunch()
  window.location.reload()
}

// One boot-time read of the pre-reload stamp: same build ⇒ the apply STALLED (we're still
// on the old build); different build ⇒ the update landed (drives the «Aktualisiert» toast).
const bootStamp = ((): string | null => {
  try {
    const v = localStorage.getItem(JUST_UPDATED_KEY)
    localStorage.removeItem(JUST_UPDATED_KEY)
    return v
  } catch { return null }
})()
const stalledUpdate = bootStamp === BUILD_ID
const landedUpdate = bootStamp != null && bootStamp !== BUILD_ID
// a landed update proves activation works — reset the attempt budget for the next deploy
if (landedUpdate) { try { localStorage.removeItem(ATTEMPTS_KEY) } catch { /* ignore */ } }

/** A blocked automatic apply always offers the same waiting worker for a manual retry. */
function applyOrAnnounce(r: ServiceWorkerRegistration, safe: boolean) {
  if (!r.waiting || applying) return
  updateWaiting = true
  if (!safe || !autoApplyBudgetLeft(readAttempts(), Date.now())) { notify(true); return }
  spendAttempt()
  void applyWaitingBuild(true)
}

export function initServiceWorker() {
  loadedAt = Date.now()
  const native = isNativeApp() ? import('./native/swResume') : null
  const markInteracted = () => { interacted = true }
  window.addEventListener('pointerdown', markInteracted, { once: true, capture: true })
  window.addEventListener('keydown', markInteracted, { once: true, capture: true })
  updateSW = registerSW({
    immediate: true,
    // ⚠️ vite-plugin-pwa (1.x) reloads the page ITSELF on workbox's 'controlling' event once
    // onNeedRefresh has fired, unless this hook is given — and `updateSW(false)` does not turn
    // that off (its argument is ignored). So the plugin's bare reload used to race reloadOnce on
    // the very same controllerchange: the double reload the guard below exists to prevent.
    // Routed through the guard it is ONE reload; when nothing here is applying (another window
    // of the app activated the build) it still reloads, exactly as the plugin did.
    onNeedReload: reloadOnce,
    onRegisteredSW(_swUrl, r) {
      registration = r
      if (!r) return
      // No worker waiting at boot ⇒ whatever update the attempt record belonged to has
      // RESOLVED (activated via full restart, or never existed) — a leftover budget would
      // only block the NEXT deploy's silent apply (dense-deploy days burned it and every
      // reload showed the banner). A truly wedged worker is still waiting here, so the
      // reload-loop protection is untouched.
      if (!r.waiting) { try { localStorage.removeItem(ATTEMPTS_KEY) } catch { /* ignore */ } }
      // Stalled-update recovery: the previous page life stamped an apply, but we booted into
      // the SAME build with the new worker still waiting (iOS occasionally never activates it
      // in-page — the operator used to be stuck on «Neue Version wird geladen» until they
      // killed the app). Right after a fresh navigation the activation reliably goes through,
      // so re-post SKIP_WAITING directly and let the applyUpdate listener reload. Capped so a
      // pathologically stuck worker can never reload-loop.
      // deploy polling is set up FIRST, unconditionally — the stalled-recovery path below
      // used to return early without it, leaving a recovered-but-stale app deaf to deploys
      let lastCheck = Date.now()
      // never check mid-apply: a poll that installs yet ANOTHER worker while an apply's
      // skipWaiting/reload is in flight races the activation (iOS freeze reports 2026-07-18)
      const check = () => { if (applying) return; lastCheck = Date.now(); r.update().catch(() => { /* offline — retry next tick */ }) }
      setInterval(check, UPDATE_INTERVAL_MS)
      // A tablet waking from standby shouldn't wait up to an hour to hear about a deploy.
      if (native) {
        void native.then((m) => m.listenForResume(r, () => applying, (safe) => applyOrAnnounce(r, safe)))
      } else document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && Date.now() - lastCheck > RESUME_CHECK_MIN_GAP_MS) check()
      })
      // The announced build can take over without this page applying it — another window
      // of the app applies it, or a late activation lands after a surrendered stall. The
      // moment the new worker controls the page the pending update is resolved (a plain
      // next start now activates it trivially), so RETRACT the banner instead of keeping
      // an «Update verfügbar» for a version that is already in charge. The applying path
      // reloads on this same event before the check below runs.
      navigator.serviceWorker?.addEventListener('controllerchange', () => {
        if (!applying && updateWaiting) {
          updateWaiting = false
          notify(storeVersionWanted)
          // the new worker taking over proves activation works on this device — earn the
          // next deploy a fresh automatic-apply budget, same as a landed silent update
          try { localStorage.removeItem(ATTEMPTS_KEY) } catch { /* ignore */ }
        }
      })
      // A waiting worker on a native cold start needs no foreground transition.
      if (native || stalledUpdate) applyOrAnnounce(r, !native || !interacted)
      // the Einsatz data asked for a newer build before the registration was here
      seekNewerBuild()
    },
    onNeedRefresh() {
      // A new build finished installing and is waiting.
      updateWaiting = true
      if (newerNeeded) { applyForNewerData(); return }
      if (applying) return
      const budgetLeft = autoApplyBudgetLeft(readAttempts(), Date.now())
      if (shouldAutoApply({ msSinceLoad: Date.now() - loadedAt, interacted, alreadyAutoApplied: !budgetLeft })) {
        spendAttempt()
        void applyWaitingBuild(true)
        return
      }
      // Mid-session: never apply — announce it. The banner explains that the new version
      // becomes active on the next app start (full close + reopen).
      notify(true)
    },
  })
}

// ── the Einsatz data needs a newer build (sweep 30.10.2026 #19) ─────────────────────────────
// An old cached build opened an Einsatz a newer build had saved (the owner's iPhone on the
// Atemschutz-Link: «Einsatzdaten stammen von einer neueren App-Version» plus «3 beschädigte
// Einträge»). The silent update only ran in the 15 s boot window before any tap, and the link
// view has no update banner — so the old build stayed. Now the data itself asks for the build.

let newerNeeded = false
let newerMissing = false
const missingListeners = new Set<(missing: boolean) => void>()
const markMissing = () => {
  if (newerMissing) return
  newerMissing = true
  for (const cb of [...missingListeners]) cb(true)
}

/** A waiting build, applied for the data: automatic (budget-capped — a wedged worker cannot
 *  reload-loop), but neither the boot window nor a tap holds it back — the view is read-only. */
function applyForNewerData() {
  if (applying) return
  if (!autoApplyBudgetLeft(readAttempts(), Date.now())) { notify(true); markMissing(); return }
  spendAttempt()
  void applyWaitingBuild(true)
}

/** Look for the build now: apply one that waits, or ask the server for one. Nothing found
 *  (or offline) → the row. No registration yet → onRegisteredSW calls back here; none ever
 *  (no service worker, dev) → the grace timer raises the row. */
function seekNewerBuild() {
  if (!newerNeeded || applying) return
  if (updateWaiting) { applyForNewerData(); return }
  const r = registration
  if (!r) return
  r.update().then(() => { if (!r.installing && !r.waiting) markMissing() }, markMissing)
}

/**
 * The Einsatz on screen was saved by a NEWER build than this one (lib/workspace · gateReport):
 * fetch that build and reload into it, by itself. Idempotent. The caller keeps the workspace
 * read-only meanwhile — this build would save the blob without everything it could not read.
 */
export function requireNewerBuild(): void {
  if (newerNeeded) return
  newerNeeded = true
  window.setTimeout(markMissing, NEWER_BUILD_GRACE_MS)
  seekNewerBuild()
}

/** Subscribe to «no newer build could be had» — `cb(true)` once the look failed or took longer
 *  than NEWER_BUILD_GRACE_MS (at once for a late subscriber). Returns an unsubscribe. */
export function onNewerBuildMissing(cb: (missing: boolean) => void): () => void {
  missingListeners.add(cb)
  if (newerMissing) cb(true)
  return () => { missingListeners.delete(cb) }
}

// ── a phone app's next version is in its store ──────────────────────────────────────────────
let storeVersionWanted = false
/** The next version is in the store, and none waits on this device (Android's own worker file
 *  changes with a store update, and that build waits here like in a browser). */
export const updateIsInStore = (): boolean => !!STORE_PAGE && !updateWaiting
const openStore = (): boolean => {
  if (!STORE_PAGE || updateWaiting) return false
  window.open(STORE_PAGE, '_blank')
  return true
}
const versionParts = (v: string) => (/\d+(?:\.\d+)*/.exec(v)?.[0] ?? '0').split('.').map(Number)

/** The oldest phone app that is still good, per store, as the server says it (`GET /api/config` ·
 *  `appsMin`). An older one shows the update row with the way to the store: the only word that
 *  reaches a phone which already has a bad version. Nothing is locked, and a later answer takes the
 *  row back. */
export function noteOldestApp(oldest: Record<string, string> | null | undefined): void {
  const have = versionParts(STORE_VERSION)
  const gap = versionParts(oldest?.[STORE_VERSION.split('-')[0]] ?? '').map((n, i) => n - (have[i] ?? 0)).find((d) => d !== 0) ?? 0
  if (gap > 0 === storeVersionWanted) return
  storeVersionWanted = gap > 0
  notify(updateWaiting || storeVersionWanted)
}

/** «Aktualisieren» on the newer-data row: a phone app's store page, the waiting build if there is
 *  one, otherwise a fresh start — whose boot looks for the build again (and lands on the same row when still offline). */
export function updateForNewerData(): void {
  if (openStore()) return
  if (updateWaiting && !applying) { void applyWaitingBuild(); return }
  reloadOnce()
}

/** Subscribe to the pending-update state: `cb(true)` when a new build is waiting (fires
 *  immediately if one already is), `cb(false)` when the wait resolves without us (the
 *  worker activated) so the banner retracts. Returns an unsubscribe. Any number of
 *  subscribers (the banner and the menu both listen — see `listeners`). */
export function onUpdateAvailable(cb: (available: boolean) => void): () => void {
  listeners.add(cb)
  if (updateWaiting || storeVersionWanted) cb(true)
  return () => { listeners.delete(cb) }
}

/**
 * Apply the waiting build NOW, because somebody asked for it.
 *
 * ⚠️ The same machinery as the boot-window apply (skipWaiting, one guarded reload, watchdog,
 * surrender) and deliberately NOT the same budget: that budget caps what the app does by itself
 * so a wedged worker cannot reload-loop. A tap is a decision, and refusing it would leave the
 * operator with the thing this button exists to fix.
 *
 * Offered only where an in-place activation is reliable (updatePolicy · canApplyInPlace — iOS
 * keeps the restart wording), and a no-op when nothing is waiting or an apply is already running.
 */
export function applyUpdateNow(): Promise<void> {
  // told again, so the row can be tapped again by somebody who comes back without the update
  if (openStore()) { notify(true); return Promise.resolve() }
  return applyWaitingBuild()
}

/** Apply the waiting build silently: skipWaiting + reload the page. Only the automatic
 *  boot-window and stalled-recovery paths call this automatically; `applyUpdateNow` is the
 *  operator's own door to it (16.09.2026). Never shows a blocking
 *  cover, so a wedged worker can only cost brief reload flickers. No-op if nothing is
 *  waiting or an apply is already in flight. */
async function applyWaitingBuild(automatic = false): Promise<void> {
  if (!updateSW || !updateWaiting || applying) return
  applying = true
  resumeLaunch = automatic
  // stamp the CURRENT (old) build id — the next boot compares it to its own to tell
  // "update landed" from "activation stalled, still the old build"
  try { localStorage.setItem(JUST_UPDATED_KEY, BUILD_ID) } catch { /* no confirmation toast then */ }
  // Own the reload — and issue it exactly ONCE. Three triggers race here (this
  // controllerchange listener, the watchdog below, and vite-plugin-pwa's own reload on
  // workbox's 'controlling'); on iOS standalone a second location.reload() fired while the
  // first navigation is committing can blank/freeze the webview (field reports
  // 2026-07-18: app frozen right after an update). So: updateSW(false) only posts
  // skipWaiting, and every reload — the plugin's too, via onNeedReload (23.09.2026: the
  // `false` alone never silenced it) — goes through the guarded reloadOnce(). First controller
  // change → reload (the normal path, sub-second). Watchdog: if nothing happened after
  // RELOAD_WATCHDOG_MS, re-post SKIP_WAITING straight to the waiting worker (the
  // vite/workbox message can get lost in an activation stall), give it a beat, reload.
  reloadStarted = false // this apply owns its reload, as a fresh page life would
  navigator.serviceWorker?.addEventListener('controllerchange', reloadOnce, { once: true })
  window.setTimeout(() => {
    if (reloadStarted) return // a reload is already committing — don't kick the worker again
    try { registration?.waiting?.postMessage({ type: 'SKIP_WAITING' }) } catch { /* reload regardless */ }
    window.setTimeout(reloadOnce, 600)
  }, RELOAD_WATCHDOG_MS)
  // Final backstop: if we are STILL executing this page after the watchdog's forced reload
  // (iOS standalone has been seen to swallow location.reload() during an activation stall),
  // surrender — clear the apply, un-stamp, and surface the banner: the operator keeps a
  // working (old) build plus the restart hint, which is the path that always works. A reload
  // that merely takes long is fine: this timer dies with the page the moment one lands.
  window.setTimeout(() => {
    applying = false
    reloadStarted = false // a later manual/retry path may reload again
    resumeLaunch = false
    forgetSnailLaunch()
    try { localStorage.removeItem(JUST_UPDATED_KEY) } catch { /* stale stamp is handled at boot */ }
    notify(true)
  }, RELOAD_WATCHDOG_MS + 4_000)
  await updateSW(false)
}

/** Did the previous page life end in an update reload that actually LANDED (new build)?
 *  One-shot semantics via the boot-time stamp read — the caller shows the "Aktualisiert"
 *  confirmation toast exactly once. A stalled apply (same build) returns false, so the
 *  toast can never congratulate an update that didn't happen. */
let justUpdatedConsumed = false
export function consumeJustUpdated(): boolean {
  if (justUpdatedConsumed) return false
  justUpdatedConsumed = true
  return landedUpdate
}
