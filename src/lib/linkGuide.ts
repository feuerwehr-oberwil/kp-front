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

/** The Kontakt this hand logged a moment ago (ISO), or null. Read off the Trupp, so ↶ takes the
 *  receipt with it. */
export function freshContact(t: Trupp, ack: { id: string; at: number } | null, now: number): string | null {
  if (!ack || ack.id !== t.id || now - ack.at >= RECEIPT_MS) return null
  const at = Date.parse(t.lastContactTime)
  return at >= ack.at - 2_000 ? t.lastContactTime : null
}
