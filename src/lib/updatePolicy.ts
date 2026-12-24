// Pure decision rules for the service-worker update flow — kept free of the
// virtual:pwa-register import so they stay unit-testable (swUpdate.ts wires them up).

/** How long after page load a discovered update may still be applied silently. */
export const BOOT_APPLY_WINDOW_MS = 15_000
/** Native WebViews commonly keep the same page alive across app switches. */
export function shouldCheckNativeResume(backgroundMs: number): boolean {
  return backgroundMs >= 30_000
}

/** Forced reload if the SW 'controlling' event never delivers one after skipWaiting. */
export const RELOAD_WATCHDOG_MS = 4_000
/** Minimum gap between visibility-resume update checks (always-on tablets). */
export const RESUME_CHECK_MIN_GAP_MS = 5 * 60 * 1000
/** How long the look for a newer build (the Einsatz data came from one) may take before the
 *  «Neuere App-Version nötig» row stands. The build still reloads in by itself if it arrives later. */
export const NEWER_BUILD_GRACE_MS = 8_000

/** A freshly discovered update may be applied WITHOUT asking only at boot: shortly after
 *  load, before the operator has touched anything (nothing is in progress, so the reload is
 *  invisible), and at most once per tab session — a broken build must never reload-loop.
 *  Everything else goes through the banner (prompt semantics, the 3am rule) — except a build
 *  the Einsatz data asks for (swUpdate · requireNewerBuild): that view is read-only meanwhile,
 *  so nothing can be in progress either. */
export function shouldAutoApply(opts: {
  msSinceLoad: number
  interacted: boolean
  alreadyAutoApplied: boolean
}): boolean {
  return opts.msSinceLoad < BOOT_APPLY_WINDOW_MS && !opts.interacted && !opts.alreadyAutoApplied
}

// ── automatic-apply budget ──────────────────────────────────────────────────────────────
// All AUTOMATIC applies (boot silent apply + stalled-update recovery) share one persistent
// budget. It must live in localStorage, NOT sessionStorage: on iOS standalone the watchdog's
// forced reload can land in a fresh session, so a session-scoped counter reset every cycle —
// a wedged waiting worker then reload-looped forever behind the «Neue Version wird geladen»
// cover (field report 2026-07-08). The window lets a later deploy earn a fresh budget.

export const MAX_AUTO_APPLY_ATTEMPTS = 3
export const AUTO_APPLY_WINDOW_MS = 6 * 60 * 60 * 1000

export interface AutoApplyRecord { n: number; at: number }

/** May another automatic apply be attempted? `rec` is the persisted counter (null = none). */
export function autoApplyBudgetLeft(rec: AutoApplyRecord | null, now: number): boolean {
  if (!rec || now - rec.at > AUTO_APPLY_WINDOW_MS) return true
  return rec.n < MAX_AUTO_APPLY_ATTEMPTS
}

/** The counter after spending one attempt now (windows restart once the old one expires). */
export function recordAutoApply(rec: AutoApplyRecord | null, now: number): AutoApplyRecord {
  if (!rec || now - rec.at > AUTO_APPLY_WINDOW_MS) return { n: 1, at: now }
  return { n: rec.n + 1, at: rec.at }
}

// ── the operator's own apply ─────────────────────────────────────────────────────────────

/**
 * May this device apply a waiting build IN PLACE — skipWaiting, then reload?
 *
 * Everywhere except iOS. The in-place path was removed for everybody on 2026-07-09 because iOS
 * standalone wedges: the waiting worker never activates, the forced reload lands back on the old
 * build, and the operator is left staring at a cover. That has never been an Android or a desktop
 * problem — and there the alternative is worse than the bug it avoids: a waiting build activates
 * only when EVERY client of the origin is gone, which on Android means the installed app AND any
 * forgotten browser tab on the same site. Swiping the app away then changes nothing, which is
 * exactly what a Samsung user reported (16.09.2026).
 *
 * iOS keeps the restart wording: closing an app there is one gesture people already know, and it
 * always works.
 */
export const canApplyInPlace = (platform: string, native = false): boolean => native || platform !== 'ios'
