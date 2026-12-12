import { describe, expect, it } from 'vitest'
import { deriveTruppLive, truppInNotfall } from './atemschutz'
import { mergeWorkspace } from './mergeWorkspace'
import type { Trupp, TruppReading } from '../types'

// Astra hunt bold idea B1, first step (12.12.2026): «derive the live Atemschutz card from the
// run». Before any storage change, this checks the card against a view built ONLY from the Trupp's
// append-only log – the latest entry/exit row says whether the crew is inside, the latest
// notfall/notfallEnde row whether a Notfall stands. The two offline merges the hunt replayed
// (kp-front-1, kp-front-2) made the card and the log disagree; with the merge fix they agree in
// both orders. A later step may build the card from such a view; this test is the yardstick.

type Kind = TruppReading['kind']

/** The latest row of `kinds` by its own time – not by array position, which the merge decides. */
function latest(readings: readonly TruppReading[], kinds: readonly Kind[]): Kind | undefined {
  const rows = readings.filter((r) => kinds.includes(r.kind)).sort((a, b) => Date.parse(a.t) - Date.parse(b.t))
  return rows[rows.length - 1]?.kind
}

/** What the log alone says. A `registered` row opens a run held outside (Sicherungstrupp). */
function logView(t: Trupp) {
  const readings = t.readings ?? []
  return {
    inside: latest(readings, ['registered', 'entry', 'exit']) === 'entry',
    notfall: latest(readings, ['notfall', 'notfallEnde']) === 'notfall',
  }
}

/** What the card shows: the running contact clock and the Notfall banner. */
function cardView(t: Trupp, now: number) {
  return { inside: deriveTruppLive(t, now, 10, 60).sinceContactSec != null, notfall: truppInNotfall(t) }
}

const at = (hhmm: string) => `2026-12-12T${hhmm}:00.000Z`
const row = (hhmm: string, kind: Kind): TruppReading => ({ t: at(hhmm), bar: 300, kind })
const entered = [row('03:00', 'entry')]
const trupp = (over: Partial<Trupp>): Trupp => ({
  id: 't1', name: 'Meier', status: 'aktiv', entryPressureBar: 300, entryTime: at('03:00'),
  lastContactTime: at('03:00'), lowestBar: 300, readings: entered, ...over,
} as Trupp)
const merged = (base: Trupp, mine: Trupp, theirs: Trupp): Trupp =>
  (mergeWorkspace({ trupps: [base] }, { trupps: [mine] }, { trupps: [theirs] }) as { trupps: Trupp[] }).trupps[0]

const base = trupp({})
const outAt = (hhmm: string) => trupp({ status: 'raus', exitTime: at(hhmm), readings: [...entered, row(hhmm, 'exit')] })
const notfallRows = [...entered, row('03:01', 'notfall')]
const notfall = trupp({ notfallAt: at('03:01'), readings: notfallRows })
const notfallEnded = (hhmm: string) => {
  const { notfallAt: _n, ...rest } = notfall
  return trupp({ ...rest, readings: [...notfallRows, row(hhmm, 'notfallEnde')] })
}

const cases: { name: string; base: Trupp; tablet: Trupp; phone: Trupp }[] = [
  {
    // kp-front-1: both devices log «Raus», the phone sends the crew back in at 03:35
    name: 'a late «Raus» against a re-entry',
    base,
    tablet: outAt('03:02'),
    phone: trupp({ entryTime: at('03:35'), lastContactTime: at('03:35'),
      readings: [...entered, row('03:03', 'exit'), row('03:35', 'entry')] }),
  },
  {
    // kp-front-2: both devices end the Notfall, the phone raises a second one at 03:35
    name: 'a late «Notfall beendet» against a second Notfall',
    base: notfall,
    tablet: notfallEnded('03:02'),
    phone: trupp({ ...notfall, notfallAt: at('03:35'),
      readings: [...notfallRows, row('03:03', 'notfallEnde'), row('03:35', 'notfall')] }),
  },
]

describe('the Atemschutz card against a view derived from the log (B1, first step)', () => {
  const now = Date.parse(at('03:40'))
  for (const c of cases) {
    it(`${c.name}: card and log agree in both merge orders`, () => {
      for (const [mine, theirs] of [[c.tablet, c.phone], [c.phone, c.tablet]]) {
        const out = merged(c.base, mine, theirs)
        expect(cardView(out, now)).toEqual(logView(out))
      }
    })
  }
})
