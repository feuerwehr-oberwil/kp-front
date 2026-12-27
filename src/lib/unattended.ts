// What a page needs that runs for months with nobody in front of it (the wall monitor, the waiting Stations-Terminal): it takes
// updates by itself, starts again after a crash, and shows the PC's watchdog that it is alive.
import { useEffect } from 'react'
import { applyUpdateNow, onUpdateAvailable } from './swUpdate'

const CRASH_RELOAD_MS = 10_000
/** At most one update attempt per half hour: a worker that never activates must not turn the wall
 *  into a reload loop. */
const UPDATE_GAP_MS = 30 * 60_000
const UPDATE_KEY = 'kp-unattended-update-at'

/** Start the page again shortly after a crash. The pause keeps a crash at every start from
 *  spinning. */
export function reloadAfterCrash(): void {
  window.setTimeout(() => location.reload(), CRASH_RELOAD_MS)
}

function mayUpdate(now: number): boolean {
  try {
    if (now - Number(localStorage.getItem(UPDATE_KEY) ?? 0) < UPDATE_GAP_MS) return false
    localStorage.setItem(UPDATE_KEY, String(now))
    return true
  } catch { return false }
}

/** Apply a waiting build while `quiet`, never during an alarm. */
export function useUnattendedUpdates(quiet: boolean): void {
  useEffect(() => {
    if (!quiet) return
    let waiting = false
    const apply = () => { if (waiting && mayUpdate(Date.now())) void applyUpdateNow() }
    const off = onUpdateAvailable((available) => { waiting = available; apply() })
    const id = window.setInterval(apply, 60_000)
    return () => { off(); clearInterval(id) }
  }, [quiet])
}

/**
 * The window title as a sign of life. ⚠️ `scripts/monitor-kiosk.ps1` reads it: a title that has not
 * changed for five minutes is a frozen page, and «frei» is when it may restart the browser. So the
 * title changes every minute and keeps both parts, whatever the station's language.
 */
export function useLifeSign(quiet: boolean, clock: string): void {
  useEffect(() => { document.title = `KP Monitor | ${quiet ? 'frei' : 'alarm'} | ${clock}` }, [quiet, clock])
}
