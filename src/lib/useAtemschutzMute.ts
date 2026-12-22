import { useCallback, useEffect, useState } from 'react'
import { audioUnlocked, onAudioState, primeAudio } from './alarm'

const MUTE_KEY = 'kp.atemschutz.alarmMute'
// The context's `statechange` (alarm.ts · onAudioState) is the primary signal; this slow tick is
// the backstop for a resume() whose transition WebKit does not report. It stops the moment
// audio runs (the normal case after the first Einsatz tap) — and, on a device whose audio never
// unlocks (a pure viewer), after the first resume-driven re-check instead of running for good.
const AUDIO_POLL_MS = 2000

/** Is the bell muted for this Einsatz on this device? Read outside the hook by the alarm of an
 *  Einsatz this device is NOT standing in (AtemschutzAlarmMeldung · ForeignAtemschutzMeldungen). */
export function atemschutzMutedFor(incidentId: string): boolean {
  try { return localStorage.getItem(MUTE_KEY) === incidentId } catch { return false }
}

/**
 * Only the Trupps bell can mute the device. Opening a Trupp or hiding a row leaves the bell alone.
 *
 *  • **an** – the page can play the tone and request a local notification if permitted.
 *  • **stumm** – the page suppresses both. The bell never changes server push subscriptions.
 *  • **nicht freigegeben** – the browser blocks the tone. A tap retries the audio unlock.
 *
 * The mute is per DEVICE (a silent tablet is a property of the room, not of the Einsatz) but
 * scoped to ONE Einsatz: the key stores the incident id it was set for, so the next Einsatz
 * starts armed. It used to hold a bare `'1'` with no scope and no expiry — a tablet muted at a
 * drill in February was still silent at a real Einsatz in August. An old `'1'` matches no
 * incident id and therefore reads as unmuted, which is the migration.
 */
export function useAtemschutzMute(incidentId: string) {
  const [mutedFor, setMutedFor] = useState<string | null>(() => {
    try { return localStorage.getItem(MUTE_KEY) } catch { return null }
  })
  const muted = mutedFor === incidentId

  const toggle = useCallback(() => {
    const next = muted ? null : incidentId
    try {
      if (next) localStorage.setItem(MUTE_KEY, next)
      else localStorage.removeItem(MUTE_KEY)
    } catch { /* ignore — the mute is a preference, not a record */ }
    setMutedFor(next)
  }, [muted, incidentId])

  /** A new Notfall re-arms a bell muted earlier in the Einsatz. */
  const arm = useCallback(() => {
    try { if (localStorage.getItem(MUTE_KEY) === incidentId) localStorage.removeItem(MUTE_KEY) } catch { /* preference only */ }
    setMutedFor((v) => (v === incidentId ? null : v))
  }, [incidentId])
  const [audioReady, setAudioReady] = useState(audioUnlocked)
  // true once the app has come back to the foreground at least once — the poll's off switch
  const [resumed, setResumed] = useState(false)
  // Re-read on every state transition the context reports, AND when the app resumes
  // (visibility/focus): a phone call or Siri leaves WebKit's context `'interrupted'` — a state
  // the old «poll until running, then stop for good» never saw again, so the bell kept saying
  // «an» over a silent tone. Read afresh, the bell flips back to «nicht freigegeben» and its tap
  // re-primes (the retry every pip makes in alarm.ts needs a gesture on WebKit).
  useEffect(() => {
    const check = () => setAudioReady(audioUnlocked())
    const off = onAudioState(check)
    const onResume = () => { if (!document.hidden) { check(); setResumed(true) } }
    document.addEventListener('visibilitychange', onResume)
    window.addEventListener('focus', onResume)
    return () => {
      off()
      document.removeEventListener('visibilitychange', onResume)
      window.removeEventListener('focus', onResume)
    }
  }, [])
  useEffect(() => {
    if (audioReady || resumed) return
    const t = setInterval(() => setAudioReady(audioUnlocked()), AUDIO_POLL_MS)
    return () => clearInterval(t)
  }, [audioReady, resumed])

  /** Retry the unlock from a user gesture (the bell's own tap). */
  const unlockAudio = useCallback(() => {
    primeAudio()
    setAudioReady(audioUnlocked())
  }, [])

  // Only worth saying while the alarm claims to be on: a muted bell promises no tone anyway,
  // and two warnings about the same silence would be one too many.
  return { muted, arm, toggle, audioBlocked: !audioReady && !muted, unlockAudio }
}
