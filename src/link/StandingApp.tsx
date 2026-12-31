// Standing-link surfaces (2026-09-09): the Stations-Terminal (/terminal, enrolled via
// /l/t<secret>) and the fixe Atemschutz-URL (/l/s<secret>, the laminated QR).
//
// One state machine for both, because they share the whole lifecycle: exchange → «ok» mounts
// the normal app on the resolved Einsatz, «idle» is the calm kein-Einsatz screen, «choose»
// lists the open Einsätze when more than one runs. The SAME exchange runs on a timer for as
// long as the page lives — it is the boot, the poll and the recovery in one: the idle screen
// wakes up on an alarm, a closed Einsatz falls back to idle, a fresh session cookie rides
// every answer. That is what makes the terminal an unattended appliance: nobody at the PC
// ever has to tap anything (except the chooser, which only exists while >1 Einsatz runs).
//
// The terminal's enrollment is the one asymmetry: /l/t<secret> exchanges the secret ONCE (the
// backend leaves the long-lived device cookie behind), then rewrites the address to /terminal
// and lives on the cookie — the secret leaves the address bar, the bookmark, the history.

import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { FieldApp } from './FieldApp'
import { appConfig } from '../config/appConfig'
import { fmtWhen, formatTime } from '../lib/format'
import { EinsatzRow } from '../components/EinsatzRow'
import { ListCard } from '../components/ListRow'
import { Icon, IconSprite } from '../lib/icons'
import { NoticePage } from '../components/NoticePage'
import { Splash } from '../components/Splash'
import { AuthProvider, useAuth } from '../lib/auth'
import { TERMINAL_PATH } from '../lib/linkMode'
import { useUnattendedUpdates } from '../lib/unattended'
import { useWakeLock } from '../lib/useWakeLock'
import {
  STANDING_POLL_MS,
  exchangeStandingToken,
  exchangeTerminalSession,
  type StandingCandidate,
  type StandingExchange,
  type StandingFailure,
} from '../lib/standingLink'

// its own chunk: the phone with the laminated code needs neither the wall nor its map
const TerminalScreen = lazy(() => import('../monitor/TerminalScreen'))

type State =
  | { phase: 'opening' }
  | { phase: 'ok'; incidentId: string }
  | { phase: 'idle' }
  | { phase: 'choose'; candidates: StandingCandidate[]; /** the tapped one, until the answer */ picked?: string }
  | { phase: 'failed'; reason: StandingFailure }

/** Session established: the normal app, which the backend has narrowed to the resolved
 *  Einsatz. A vanished session is NOT an error state here — the poll outside owns liveness
 *  and will re-exchange or fall back to idle on its next tick — so this waits.
 *
 *  ⚠️ One state does not mend itself: the probe ended WITHOUT a user because the server or the
 *  station's config could not be read (lib/auth · `probeUnreachable`). The provider is keyed by
 *  the Einsatz and probes once, so the poll's next good answer changes nothing. `onRetry` starts
 *  the exchange again, which remounts the provider — by hand, and by itself after one poll
 *  interval: a depot screen has nobody to tap it. */
function StandingSession({ terminal, onRetry }: { terminal: boolean; onRetry: () => void }) {
  const { user, loading, probeUnreachable } = useAuth()
  const stuck = !loading && !user && probeUnreachable
  useEffect(() => {
    if (!stuck) return
    const timer = window.setTimeout(onRetry, STANDING_POLL_MS)
    return () => clearTimeout(timer)
  }, [stuck, onRetry])
  if (stuck) return <FailedCard reason="offline" terminal={terminal} onRetry={onRetry} />
  if (loading || !user) return <Splash />
  return <FieldApp />
}

/**
 * The laminated Atemschutz code while nothing runs. It breathes – a slow 6 s ring, never a blink: it is
 * read from arm's length by somebody who has just scanned, and their one question is «lebt das?».
 * «Zuletzt geprüft HH:MM:SS» answers it with the time of the last poll (STANDING_POLL_MS).
 * The waiting terminal shows the wall monitor's screen instead (monitor/TerminalScreen).
 */
function IdleScreen({ checkedAt }: { checkedAt: number | null }) {
  const C = appConfig.copy.standingLink
  return (
    <div className="sl-idle" role="status">
      <IconSprite />
      <span className="sl-glyph" aria-hidden="true"><Icon id="gauge" /></span>
      <span className="sl-kicker"><Icon id="gauge" />{appConfig.copy.atemschutz.title}</span>
      <div className="sl-middle">
        {/* three rings on one 6s cycle, 2s apart */}
        <span className="sl-ring" aria-hidden="true">
          <i /><i /><i />
          <Icon id="gauge" />
        </span>
        <h2 className="sl-state">
          {C.idleTitle}
          <small>{C.idleHintAs}</small>
        </h2>
      </div>
      {checkedAt != null && (
        <span className="sl-checked">
          <span className="sl-blip" />
          {C.checkedLabel} <b>{formatTime(new Date(checkedAt), true)}</b>
        </span>
      )}
    </div>
  )
}

// Several Einsätze run: THE Einsatz row (components/EinsatzRow, LISTS.2) – the hatched Übung tag,
// the short address, the Zeit Alarmierung as every row reads a time (lib/format · fmtWhen
// todayShort: the clock today, the day before it otherwise).
function Chooser({ candidates, picked, onPick }: { candidates: StandingCandidate[]; picked?: string; onPick: (id: string) => void }) {
  const C = appConfig.copy.standingLink
  return (
    <NoticePage role="status" lead={null} title={C.chooseTitle} hint={C.chooseHint}>
      <ListCard className="sl-choose">
        {candidates.map((c) => (
          <EinsatzRow key={c.id} incident={c} when={fmtWhen(c.started_at, { todayShort: true })} busy={picked === c.id} disabled={!!picked} onClick={() => onPick(c.id)} />
        ))}
      </ListCard>
    </NoticePage>
  )
}

/** One card, one instruction. `invalid` reads differently per surface: the terminal needs
 *  re-enrolling from the Verwaltung, the laminated QR needs re-printing — same lever
 *  (rotation), different piece of paper. Neither fixes itself, so no retry is offered;
 *  offline/error DO keep the poll running behind the card and add a manual retry. */
function FailedCard({ reason, terminal, onRetry }: { reason: StandingFailure; terminal: boolean; onRetry: () => void }) {
  const C = appConfig.copy.standingLink
  const CL = appConfig.copy.incidentLink
  const said: Record<StandingFailure, { title: string; hint: string; canRetry: boolean }> = {
    invalid: terminal
      ? { title: C.notEnrolledTitle, hint: C.notEnrolledHint, canRetry: false }
      : { title: C.asInvalidTitle, hint: C.asInvalidHint, canRetry: false },
    disabled: { title: C.disabledTitle, hint: C.disabledHint, canRetry: false },
    offline: { title: CL.offlineTitle, hint: CL.offlineHint, canRetry: true },
    error: { title: CL.errorTitle, hint: CL.errorHint, canRetry: true },
  }
  const { title, hint, canRetry } = said[reason]
  return <NoticePage title={title} hint={hint} onRetry={canRetry ? onRetry : undefined} />
}

export default function StandingApp({ token }: { token: string | null }) {
  // `token === null` is the enrolled terminal (/terminal, device cookie). A `t…` token is the
  // terminal's ENROLLMENT visit; an `s…` token is the standing Atemschutz page, whose token
  // stays in the address bar for its whole life (the laminated QR IS the address).
  const terminal = token === null || token.startsWith('t')
  const [tok, setTok] = useState(token)
  const [state, setState] = useState<State>({ phase: 'opening' })
  // The Einsatz this page is bound to (or the chooser pick in flight) — a ref, because the
  // poll loop reads it between renders and a stale closure would un-make a made choice.
  const boundRef = useRef<string | null>(null)
  const [tick, setTick] = useState(0) // manual retry / chooser pick → poll now
  const askAgain = useCallback(() => setTick((n) => n + 1), [])
  /** start the exchange again: back to the splash, poll now (which remounts the session) */
  const retry = useCallback(() => { setState({ phase: 'opening' }); setTick((n) => n + 1) }, [])
  /* When the poll last got an answer — the «Zuletzt geprüft» the idle screen closes with.
   * ⚠️ Stamped in the IDLE branch only, deliberately. Every other phase either has a screen of
   * its own to say it or, in the `ok` case, is a mounted app: the branch above goes to lengths
   * to hand `setState` the SAME object so a poll never re-renders it, and a timestamp ticking
   * in this component every 10s would re-render the whole board right past that care. */
  const [checkedAt, setCheckedAt] = useState<number | null>(null)

  useEffect(() => {
    let alive = true
    let timer: number | undefined

    const apply = (r: StandingExchange) => {
      if (r.ok) {
        const res = r.resolution
        if (res.status === 'ok') {
          boundRef.current = res.incidentId
          // Same Einsatz → same state object, so the mounted app never re-mounts on a poll.
          setState((prev) => (prev.phase === 'ok' && prev.incidentId === res.incidentId ? prev : { phase: 'ok', incidentId: res.incidentId }))
        } else if (res.status === 'idle') {
          boundRef.current = null
          setCheckedAt(Date.now())
          setState((prev) => (prev.phase === 'idle' ? prev : { phase: 'idle' }))
        } else {
          setState({ phase: 'choose', candidates: res.candidates })
        }
        return
      }
      // A transient failure must not tear down a running board — the next tick decides. The waiting
      // terminal stays up too: it says by itself when it is not current.
      if ((r.reason === 'offline' || r.reason === 'error')) {
        setState((prev) => (prev.phase === 'ok' || (terminal && prev.phase === 'idle') ? prev : { phase: 'failed', reason: r.reason }))
        return
      }
      setState({ phase: 'failed', reason: r.reason })
    }

    const run = async () => {
      const r = tok ? await exchangeStandingToken(tok, boundRef.current) : await exchangeTerminalSession(boundRef.current)
      if (!alive) return
      apply(r)
      // The terminal's enrollment succeeded → the device cookie is set: drop the secret from
      // the address bar for good and live on the cookie from the next tick on.
      if (tok && terminal && r.ok) {
        window.history.replaceState({}, '', TERMINAL_PATH)
        setTok(null) // re-runs this effect; the fresh loop replaces this one
        return
      }
      // A dead credential does not fix itself by asking again — stop until a human acts.
      if (!r.ok && (r.reason === 'invalid' || r.reason === 'disabled')) return
      timer = window.setTimeout(() => void run(), STANDING_POLL_MS)
    }

    void run()
    return () => { alive = false; if (timer !== undefined) clearTimeout(timer) }
  }, [tok, terminal, tick])

  // Nobody sits at the terminal while it waits, so it stays lit and takes a new build by itself (while
  // idle: monitor/useWall). During an Einsatz the app decides about the screen (IncidentWorkspace), and
  // no build is applied. A crash starts the page again (components/ErrorBoundary).
  useWakeLock(terminal && state.phase !== 'ok')
  useUnattendedUpdates(terminal && state.phase === 'failed')

  if (state.phase === 'ok') {
    // Keyed by the Einsatz: a new resolution is a new session cookie, and the AuthProvider
    // probes /me once on mount — remounting is what makes it probe again.
    return <AuthProvider key={state.incidentId}><StandingSession terminal={terminal} onRetry={retry} /></AuthProvider>
  }
  if (state.phase === 'opening') return <Splash />
  if (state.phase === 'idle') {
    return terminal
      ? <Suspense fallback={<Splash />}><TerminalScreen onAlarm={askAgain} /></Suspense>
      : <IdleScreen checkedAt={checkedAt} />
  }
  if (state.phase === 'choose') {
    return <Chooser candidates={state.candidates} picked={state.picked} onPick={(id) => { boundRef.current = id; setState({ ...state, picked: id }); setTick((n) => n + 1) }} />
  }
  return <FailedCard reason={state.reason} terminal={terminal} onRetry={retry} />
}
