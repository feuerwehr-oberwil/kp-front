// What THIS device has put aside from the Meldeleiste (owner's picks and note, 24.12.2026): an arrow
// or a swipe into the bar makes every row small, a sign in the top bar (components/MeldungenSign) counts them,
// and a tap on it opens them again. EVERY row can go, the Atemschutz alarm too: whoever works on the
// Karte is not always the one who watches the crews. The tone, the OS notification and every other
// device go on as before – this is the picture on one screen, never synced, gone with the page.
//
// ⚠️ A row that was put aside comes back alone when it gets WORSE, and only then: a louder tone, or a
// new fact (`Meldung.facts`: one more Trupp inside, the next Trupp overdue). There is no timer. A row
// that ENDED is forgotten, so the same alarm on its next occasion stands in full.
//
// The rules only; the register that holds them is lib/useMeldung.

import type { Meldung, MeldungTone } from './meldungen'

const LOUD: Record<MeldungTone, number> = { calm: 0, info: 1, warn: 2, alarm: 3 }

/** a row as it stood when it was put aside, less what has ended since */
type Aside = { tone: MeldungTone; facts: readonly string[] }
/** the rows put aside, by `Meldung.id` */
export type Folded = ReadonlyMap<string, Aside>

const aside = (m: Meldung): Aside => ({ tone: m.tone, facts: m.facts ?? [] })

const gotWorse = (was: Aside, m: Meldung) =>
  LOUD[m.tone] > LOUD[was.tone] || (m.facts ?? []).some((f) => !was.facts.includes(f))

/** `rows` put aside, as the operator saw them, on top of what is aside already. */
export const putAside = (folded: Folded, rows: readonly Meldung[]): Folded =>
  new Map([...folded, ...rows.map((m) => [m.id, aside(m)] as const)])

/** After a change of the register: a row that got worse is no longer aside. The others keep only the
 *  facts that still hold, so a fact that ends and comes again is new. */
export function openWorse(folded: Folded, items: readonly Meldung[]): Folded {
  const next = new Map(folded)
  for (const m of items) {
    const was = folded.get(m.id)
    if (!was) continue
    if (gotWorse(was, m)) next.delete(m.id)
    else next.set(m.id, aside(m))
  }
  return next
}

/** Rows that ended are forgotten. */
export const dropEnded = (folded: Folded, items: readonly Meldung[]): Folded =>
  new Map([...folded].filter(([id]) => items.some((m) => m.id === id)))
