import type { Trupp } from '../types'

/**
 * Where a Trupp stands in its run – the one answer to «ready, inside, or out?».
 *
 * · `angemeldet` registered or Reserve, not sent in (no clock)
 * · `aktiv` / `rueckzug` inside, the second on its way back
 * · `raus` out, or never sent in («Nicht eingesetzt»; lib/atemschutz · truppNeverDeployed)
 *
 * Ask this, `truppInside` or `truppOut`, never `status` itself (eslint `kp/trupp-phase`): the status
 * and the exit time are one fact in two fields, and the surfaces read them four different ways until
 * 22.12.2026. An exit time wins. Any other status, or none (the loader lets both through), is a crew
 * inside: a watch too many is noticed, a watch that stops is not.
 *
 * «Überfällig» is `deriveTruppLive`'s, and whether a contact clock runs for a crew inside is
 * `truppInField`'s (it also asks for the Atemschutz and an entry).
 */
export type TruppPhase = Exclude<Trupp['status'], 'ueberfaellig'>

type Run = Pick<Trupp, 'status' | 'exitTime'>

export function truppPhase(t: Run): TruppPhase {
  if (t.status === 'raus' || t.exitTime) return 'raus'
  return t.status === 'angemeldet' || t.status === 'rueckzug' ? t.status : 'aktiv'
}

/** sent in and not back out, on a Rückzug too */
export const truppInside = (t: Run): boolean => {
  const phase = truppPhase(t)
  return phase === 'aktiv' || phase === 'rueckzug'
}

/** out, or stood down without a run */
export const truppOut = (t: Run): boolean => truppPhase(t) === 'raus'
