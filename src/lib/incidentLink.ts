// Exchange an Einsatz-Link (/l/<token>) for a session without changing the phone owner's login.
// This module interprets server replies and briefly retries an alarm that precedes its Einsatz.
// LinkApp handles connectivity changes, assignment and reopening. lib/linkMode selects the
// session for every request.

import { ApiError, apiPost, isViewLinkExpired } from './api'
import { linkPageOwnsSession } from './linkMode'
import { settleSignOut } from './signOutOwed'
import { isIncidentClosedRefusal, refusalClosedAt } from './incidentClosed'
import { SLOW_FOLLOW_MS } from './pollBackoff'
import { exchangeFailure, type StandingCandidate, type StandingFailure } from './standingLink'

/** How often a link page showing «Einsatz abgeschlossen» asks again — the same once a minute a
 *  frozen Link follows its closed Einsatz with (lib/useIncidentSync · slowFollow). */
export const LINK_CLOSED_FOLLOW_MS = SLOW_FOLLOW_MS

/**
 * Why the link could not be opened — a responder-facing reason, not an HTTP status.
 *
 * `notReady` deliberately covers ALL of the backend's 404s (incident closed, archived, or not
 * yet ingested by kp-front). The backend answers one status for the three on purpose, so a
 * link can't be used to probe which incidents exist; the UI must not undo that by guessing.
 * From the responder's side they also collapse into the same instruction anyway: this Einsatz
 * isn't on this device, wait a moment or ask the Einsatzleitung.
 *
 * `expired` is a Rapport link past its 90 days. The server says it only to somebody who holds the
 * link's secret, so a stranger with a guessed address reads `invalid`.
 */
export type LinkFailure = StandingFailure | 'notReady' | 'closed' | 'expired'

/** A running Einsatz the waiting phone can open (backend api/incident_link · _candidate). */
export type LinkCandidate = StandingCandidate

/**
 * `closed` is the one exception to «all 404s alike», and it is not a 404: the Atemschutz link's
 * own secret names one Einsatz, so its exchange says «abgeschlossen» outright — the same 409
 * `incident_closed` a running session gets (backend api/incident_link · _open_atemschutz_session;
 * staging r6, F2). It is the one failure a REOPEN undoes, so the page keeps asking
 * (`LINK_CLOSED_FOLLOW_MS`) instead of offering a button.
 */
export type LinkExchange =
  | { ok: true; incidentId: string }
  | { ok: false; reason: LinkFailure; closedAt?: string | null }
  /** The alarm waits for the EL's assignment while Einsätze run (hunt 24.11.2026, access-control
   *  F1): the phone keeps asking and shows `candidates`, `original` the oldest – the one a
   *  Nachalarm is merged onto. Tapping one exchanges again with its id. */
  | { ok: false; reason: 'awaiting'; candidates: LinkCandidate[]; original: string }

/**
 * Trade the link token for the httpOnly session cookie in one attempt.
 */
export async function exchangeLinkToken(token: string, incidentId?: string): Promise<LinkExchange> {
  try {
    // an owed sign-out clears the link cookie too, so it goes before the exchange sets one. The
    // Atemschutz board opens in any case.
    if (!(await settleSignOut()) && !linkPageOwnsSession()) return { ok: false, reason: 'offline' }
    const res = await apiPost<{ incident_id?: string; status?: string; candidates?: LinkCandidate[]; original?: string }>(
      '/api/incident-link/session', { token, ...(incidentId ? { incident_id: incidentId } : {}) })
    if (res?.status === 'awaiting' && res.candidates?.length && res.original) {
      return { ok: false, reason: 'awaiting', candidates: res.candidates, original: res.original }
    }
    return res?.incident_id ? { ok: true, incidentId: res.incident_id } : { ok: false, reason: 'error' }
  } catch (e) {
    if (isIncidentClosedRefusal(e)) return { ok: false, reason: 'closed', closedAt: refusalClosedAt(e) }
    if (isViewLinkExpired(e)) return { ok: false, reason: 'expired' }
    if (e instanceof ApiError && e.status === 404) return { ok: false, reason: 'notReady' } // closed / archived / not ingested
    return { ok: false, reason: exchangeFailure(e) }
  }
}

/** How often a phone waiting for the EL's assignment asks again. */
export const LINK_AWAITING_POLL_MS = 5_000

// The alert can reach the phone a few seconds before KP Front receives the Einsatz.
// Limit retries on 404 because a closed Einsatz can give the same answer.
export const LINK_NOT_READY_ATTEMPTS = 4
export const LINK_NOT_READY_DELAY_MS = 4_000

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Open a link: exchange, and re-exchange while the incident is merely not ingested YET.
 * `onPending` fires before each wait so the screen can name the state it's in (attempt 1 =
 * the first retry). Injectable `exchange`/`sleep` keep the policy testable.
 *
 * ⚠️ It touches NOTHING but the link cookie — no login is shed, none is created. An Atemschutz
 * link used to sign the browser out first, so that the handed-over board would win over a
 * session the phone's owner had of their own; that made the link a thing that reaches into the
 * device, which is exactly what it must not be. The precedence is now the page's to state
 * (lib/linkMode · linkPageOwnsSession), and it lasts only as long as the page.
 */
export async function openIncidentLink(
  token: string,
  opts: {
    onPending?: (attempt: number) => void
    exchange?: (token: string) => Promise<LinkExchange>
    sleep?: (ms: number) => Promise<void>
  } = {},
): Promise<LinkExchange> {
  const exchange = opts.exchange ?? exchangeLinkToken
  const sleep = opts.sleep ?? wait
  let result = await exchange(token)
  for (
    let attempt = 1;
    attempt < LINK_NOT_READY_ATTEMPTS && !result.ok && result.reason === 'notReady';
    attempt += 1
  ) {
    opts.onPending?.(attempt)
    await sleep(LINK_NOT_READY_DELAY_MS)
    result = await exchange(token)
  }
  return result
}
