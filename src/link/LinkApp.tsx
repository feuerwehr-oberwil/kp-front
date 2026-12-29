import { ShellLoader } from '../components/ShellLoader'
// The Einsatz-Link (/l/<token>) opens the field app for one Einsatz on a personal phone.
// The server limits access to that link's routes (backend/app/auth/incident_link.py).
// LinkBoot follows pending alarms and closed Einsätze. After a network failure, NoticePage
// retries the exchange on reconnect. Every attempt needs a fresh answer from the server.

import { useEffect, useRef, useState } from 'react'
import { FieldApp } from './FieldApp'
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { NoticePage } from '../components/NoticePage'
import { Splash } from '../components/Splash'
import { AuthProvider, useAuth } from '../lib/auth'
import { LINK_AWAITING_POLL_MS, LINK_CLOSED_FOLLOW_MS, exchangeLinkToken, openIncidentLink, type LinkCandidate, type LinkExchange, type LinkFailure } from '../lib/incidentLink'
import { EinsatzRow } from '../components/EinsatzRow'
import { ListCard } from '../components/ListRow'
import { fillTemplate, fmtWhen, hhmm } from '../lib/format'
import { TERMINAL_PATH, linkKindFromToken, linkTokenFromPath } from '../lib/linkMode'
import StandingApp from './StandingApp'

type State =
  | { phase: 'opening' }
  /** the incident isn't in kp-front yet — the exchange is retrying behind this screen */
  | { phase: 'pending' }
  | { phase: 'ok' }
  | { phase: 'failed'; reason: LinkFailure; closedAt?: string | null }
  /** the alarm waits for the EL's assignment while Einsätze run – see AwaitingCard */
  | { phase: 'awaiting'; candidates: LinkCandidate[]; original: string }

/** One card, one instruction. Retry is offered only where waiting or tapping can change the
 *  answer — an expired link and a station that never enabled the feature will not fix
 *  themselves, and a button that keeps failing is worse than no button. */
function LinkMessage({ reason, onRetry }: { reason: LinkFailure; onRetry: () => void }) {
  const C = appConfig.copy.incidentLink // read here, not at module level (locale is set at boot)
  // a dead link names where the next one comes from: «Teilen» at the KP, or the alarm message
  const token = linkTokenFromPath(window.location.pathname)
  const kind = token && linkKindFromToken(token)
  const invalidHint = kind === 'view' || kind === 'atemschutz' ? C.invalidHintShared : C.invalidHint
  const said: Record<LinkFailure, { title: string; hint: string; canRetry: boolean }> = {
    notReady: { title: C.notReadyTitle, hint: C.notReadyHint, canRetry: true },
    invalid: { title: C.invalidTitle, hint: invalidHint, canRetry: false },
    disabled: { title: C.disabledTitle, hint: C.disabledHint, canRetry: false },
    offline: { title: C.offlineTitle, hint: C.offlineHint, canRetry: true },
    error: { title: C.errorTitle, hint: C.errorHint, canRetry: true },
    expired: { title: C.expiredTitle, hint: C.expiredHint, canRetry: false },
    closed: { title: C.closedTitle, hint: C.closedHint, canRetry: false }, // rendered by ClosedCard
  }
  const { title, hint, canRetry } = said[reason]
  return <NoticePage title={title} hint={hint} onRetry={canRetry ? onRetry : undefined} recovers={reason === 'offline'} />
}

/** The Einsatz this link belongs to is CLOSED (staging r6, F2). Not a failure to act on — a state
 *  to wait out: the page asks again once a minute and whenever the phone comes back to it
 *  (LinkBoot), so «Wieder öffnen» brings the board back without anyone tapping anything. Until
 *  then it says when it was closed, and nothing here invites a retry. */
function ClosedCard({ closedAt }: { closedAt?: string | null }) {
  const C = appConfig.copy.incidentLink
  const at = closedAt ? new Date(closedAt) : null
  return (
    <NoticePage role="status" data-link-closed lead={<Icon id="lock" />} title={C.closedTitle}
      hint={[at && Number.isFinite(at.getTime()) && fillTemplate(C.closedAt, { time: hhmm(at) }), C.closedHint]} />
  )
}

/** A Rapport link whose session was refused under the open page. The link itself knows whether its
 *  90 days are over or somebody took it back, so it is asked once. */
function EndedViewLink({ token, onRetry }: { token: string; onRetry: () => void }) {
  const [reason, setReason] = useState<LinkFailure>()
  useEffect(() => {
    let alive = true
    void exchangeLinkToken(token).then((r) => { if (alive) setReason(!r.ok && r.reason === 'expired' ? 'expired' : 'invalid') })
    return () => { alive = false }
  }, [token])
  return reason ? <LinkMessage reason={reason} onRetry={onRetry} /> : <Splash />
}

/** Session established: the normal app, gated on the /me probe that now returns the
 *  link-scoped viewer. A vanished session between exchange and probe reads as an expired
 *  link — the only honest thing left to say, and a reload is the way back. A probe that
 *  could not REACH the server is not that: link users are never cached (auth · USER_CACHE),
 *  so the phone that merely lost signal between the two requests lands here too, and it is
 *  told «Kein Empfang» and retries the exchange when connectivity returns. */
function LinkSession({ token, onRetry }: { token: string; onRetry: () => void }) {
  const { user, loading, probeUnreachable } = useAuth()
  if (loading) return <Splash />
  if (!user && !probeUnreachable && linkKindFromToken(token) === 'view') return <EndedViewLink token={token} onRetry={onRetry} />
  if (!user) return <LinkMessage reason={probeUnreachable ? 'offline' : 'invalid'} onRetry={onRetry} />
  return <FieldApp />
}

/** The screen state an exchange answer leads to. */
function stateOf(r: LinkExchange): State {
  if (r.ok) return { phase: 'ok' }
  if (r.reason === 'awaiting') return { phase: 'awaiting', candidates: r.candidates, original: r.original }
  return { phase: 'failed', reason: r.reason, closedAt: r.closedAt }
}

/**
 * The alarm waits for the EL's assignment (owner pick «ask on the phone», 24.11.2026): Einsätze
 * already run, and which one this alarm belongs to – or none, a second call side by side – is the
 * EL's to say. The phone waits and opens the Einsatz itself once assigned; meanwhile every running
 * Einsatz is a card, the FIRST one (where a Nachalarm is merged) marked and on top, and a tap
 * opens one now.
 */
function AwaitingCard({ candidates, original, onPick }: { candidates: LinkCandidate[]; original: string; onPick: (id: string) => void }) {
  const C = appConfig.copy.incidentLink
  const ordered = [...candidates.filter((c) => c.id === original), ...candidates.filter((c) => c.id !== original)]
  return (
    <NoticePage role="status" lead={<ShellLoader size="surface" />} title={C.awaitingTitle} hint={C.awaitingHint}>
      <p className="cv-hint" id="link-awaiting-choose">{C.awaitingChoose}</p>
      <ListCard className="sl-choose" aria-labelledby="link-awaiting-choose">
        {ordered.map((c) => (
          <EinsatzRow key={c.id} incident={c} when={fmtWhen(c.started_at, { todayShort: true })}
            tag={c.id === original ? C.awaitingOriginal : undefined}
            className={c.id === original ? 'link-original' : undefined} onClick={() => onPick(c.id)} />
        ))}
      </ListCard>
    </NoticePage>
  )
}

function LinkBoot({ token }: { token: string }) {
  const [state, setState] = useState<State>({ phase: 'opening' })
  const [attempt, setAttempt] = useState(0) // «Nochmals versuchen» re-runs the exchange
  // ⚠️ ONE exchange at a time while the alarm waits: every answer may set the session cookie, so a
  // poll answering «assigned to A» after the responder picked B would switch the board under them.
  // A pick waits for the poll in flight, and no poll starts – or is listened to – during a pick.
  const inFlight = useRef<Promise<unknown>>(Promise.resolve())
  const picking = useRef(false)

  useEffect(() => {
    let alive = true
    void openIncidentLink(token, { onPending: () => { if (alive) setState({ phase: 'pending' }) } })
      .then((r) => { if (alive) setState(stateOf(r)) })
    return () => { alive = false }
  }, [token, attempt])

  // a board that never opened frees the choice: the next answer can be «awaiting» again
  const retry = () => { picking.current = false; setState({ phase: 'opening' }); setAttempt((n) => n + 1) }

  // ⚠️ A CLOSED Einsatz is FOLLOWED, not given up on (staging r6, F2). The Atemschutz page
  // reloaded after the close used to land on «eben erst eingetroffen» → «nicht abrufbar» and
  // stay there after «Wieder öffnen» until somebody tapped «Erneut versuchen». Once a minute —
  // and at once when the phone is looked at again — the exchange is asked quietly; a reopen
  // opens the board, anything else (no signal, still closed) keeps the card as it is.
  // …and an alarm WAITING for the EL's assignment is followed the same way, every few seconds: the
  // moment the EL attaches it, the Einsatz opens here by itself (hunt 24.11.2026, access-control F1).
  const awaiting = state.phase === 'awaiting'
  const following = awaiting || (state.phase === 'failed' && state.reason === 'closed')
  useEffect(() => {
    if (!following) return
    let alive = true
    const ask = () => {
      if (picking.current) return
      const asked = exchangeLinkToken(token).then((r) => {
        if (!alive || picking.current) return
        if (r.ok) setState({ phase: 'ok' })
        else if (r.reason === 'closed' || r.reason === 'awaiting') setState(stateOf(r))
        // the link was revoked, expired or switched off: no reopen brings it back, so say so and stop
        // asking. While waiting that also goes for an alarm that went away (archived)
        else if (r.reason === 'invalid' || r.reason === 'disabled' || (awaiting && r.reason === 'notReady')) setState(stateOf(r))
      })
      inFlight.current = asked
    }
    const timer = window.setInterval(ask, awaiting ? LINK_AWAITING_POLL_MS : LINK_CLOSED_FOLLOW_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') ask() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', ask)
    return () => {
      alive = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', ask)
    }
  }, [following, awaiting, token])

  // The AuthProvider mounts only AFTER the exchange: it probes /me once on mount, so mounting
  // it earlier would have it settle on "logged out" before the session cookie exists.
  if (state.phase === 'ok') return <AuthProvider><LinkSession token={token} onRetry={retry} /></AuthProvider>

  // Same branded splash as every other boot path, so tap → chunk → session reads as one launch.
  if (state.phase === 'opening') return <Splash />

  if (state.phase === 'pending') {
    const C = appConfig.copy.incidentLink
    return <NoticePage role="status" lead={<ShellLoader size="surface" />} title={C.pendingTitle} hint={C.pendingHint} />
  }

  if (state.phase === 'awaiting') {
    // a tapped Einsatz opens here: the same exchange, naming the one the responder picked
    const pick = (id: string) => {
      if (picking.current) return
      picking.current = true
      void inFlight.current.then(() => exchangeLinkToken(token, id)).then((r) => {
        picking.current = r.ok // an open board needs no further exchange; anything else resumes the wait
        setState(stateOf(r))
      })
    }
    return <AwaitingCard candidates={state.candidates} original={state.original} onPick={pick} />
  }
  if (state.reason === 'closed') return <ClosedCard closedAt={state.closedAt} />
  return <LinkMessage reason={state.reason} onRetry={retry} />
}

export default function LinkApp() {
  // The enrolled Stations-Terminal has no token in its address — its credential is the
  // device cookie the enrollment left behind (link/StandingApp).
  if (window.location.pathname === TERMINAL_PATH) return <StandingApp token={null} />
  // A path that isn't a link URL at all is answerable without state or a round trip.
  const token = linkTokenFromPath(window.location.pathname)
  if (!token) return <LinkMessage reason="invalid" onRetry={() => window.location.reload()} />
  // The standing kinds (terminal enrollment, fixe Atemschutz-URL) resolve «whichever Einsatz
  // is open» and own their whole lifecycle — idle screen, chooser, poll — in StandingApp.
  const kind = linkKindFromToken(token)
  if (kind === 'terminal' || kind === 'atemschutz-standing') return <StandingApp token={token} />
  return <LinkBoot token={token} />
}
