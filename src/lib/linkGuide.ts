// What the link board tells a person who has never seen it: who to call next, and whether the shown
// Trupp is the one. Pure, so the page (components/LinkGuide) and the start page (LinkStart) cannot
// disagree. The tier comes from `truppAlarm`, like every other sign of an alarm.
import type { Trupp } from '../types'
import { deriveTruppLive, isAtemschutzTrupp, truppAlarm, truppInNotfall, type TruppAlarm } from './atemschutz'
import { truppInside } from './truppPhase'

export interface GuideRules { intervalMin: number; graceSec: number; doctrine: { alarmBar?: number; alarmBarRueckzug?: number } }

/** A Trupp inside, with the seconds to its next Kontakt (0 or less: call now). */
export interface DueCall { t: Trupp; inSec: number; alarm: TruppAlarm }

/** Every Trupp inside, the next one to call first. A Trupp in a Notfall is not in it: its own page and
 *  the red strip lead there. */
export function dueCalls(trupps: readonly Trupp[], now: number, { intervalMin, graceSec, doctrine }: GuideRules): DueCall[] {
  return trupps
    .filter((t) => isAtemschutzTrupp(t) && truppInside(t) && !truppInNotfall(t))
    .map((t) => {
      const live = deriveTruppLive(t, now, intervalMin, graceSec)
      return { t, inSec: intervalMin * 60 - (live.sinceContactSec ?? 0), alarm: truppAlarm(t, live, intervalMin, graceSec, doctrine) }
    })
    .sort((a, b) => a.inSec - b.inSec)
}

/** How long a Kontakt's receipt stands. */
export const RECEIPT_MS = 30_000

/** The Kontakt this hand confirmed last: which Trupp, when (serverNow ms), and the Kontakt before it. */
export interface ContactAck { id: string; at: number; before?: string }

/** The Kontakt this hand logged a moment ago (ISO), or null. Read off the Trupp, so ↶ takes the
 *  receipt with it, also when the Kontakt before was only seconds old. */
export function freshContact(t: Trupp, ack: ContactAck | null, now: number): string | null {
  if (!ack || ack.id !== t.id || t.lastContactTime === ack.before || now - ack.at >= RECEIPT_MS) return null
  const at = Date.parse(t.lastContactTime)
  return at >= ack.at - 2_000 ? t.lastContactTime : null
}

/** A red Trupp as `pullTo` remembers it. */
export const redKey = (id: string, notfall: boolean) => notfall ? `${id}!` : id

/** The Trupp the page turns to by itself when the red ones change: the most urgent that turned red, or
 *  got its Notfall, just now (`ranked`: every red one, the most urgent first; `seen`: their keys before).
 *  From a page that is red itself it turns only to one that outranks everything. A Notfall that ended
 *  is no news. */
export function pullTo(ranked: readonly { id: string; notfall: boolean }[], seen: readonly string[], shown: string | null): string | null {
  const next = ranked.find(({ id, notfall }) => !seen.includes(redKey(id, true)) && (notfall || !seen.includes(id)))
  if (!next) return null
  return next === ranked[0] || !shown || !ranked.some((r) => r.id === shown) ? next.id : null
}
