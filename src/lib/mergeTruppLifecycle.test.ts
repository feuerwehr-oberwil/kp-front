import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SetStateAction } from 'react'
import type { Trupp, TruppFields } from '../types'
import { deriveTruppLive, isAtemschutzTrupp, notfallOffered, truppAwaitsEntry, truppInNotfall } from './atemschutz'
import { mergeWorkspace } from './mergeWorkspace'
import { isOutTrupp } from './truppActions/core'
import { useTruppActions as truppActions } from './useTruppActions' // a plain closure factory, no hooks inside

// Two devices that have not seen each other's changes, each doing up to three things the board
// offers, merged in both orders – every combination, through the REAL actions. The per-field merge
// built Trupps this way that no single device can reach, and each one was a crew inside with its
// watch off (state-machine survey, 22.12.2026). `mergeWorkspace.test` names the cases; this one
// holds the rule: a merge never makes a state that one device alone could not.

vi.mock('./ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('./ui')>(), toast: () => 0, undoToast: () => 0,
}))

const T0 = Date.parse('2026-07-06T10:00:00Z')
const at = (min: number) => T0 + min * 60_000
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
afterEach(() => { vi.useRealTimers() })

const MOVES = {
  enter: { offered: truppAwaitsEntry, run: (a) => a.setTruppStatus('T1', 'aktiv') },
  retreat: { offered: (t) => t.status === 'aktiv', run: (a) => a.setTruppStatus('T1', 'rueckzug') },
  goOn: { offered: (t) => t.status === 'rueckzug', run: (a) => a.setTruppStatus('T1', 'aktiv') },
  exit: { offered: (t) => t.status !== 'raus', run: (a) => a.setTruppStatus('T1', 'raus') }, // «Nicht eingesetzt» too
  reserve: { offered: isOutTrupp, run: (a, t) => a.reactivateTrupp('T1', fields(t), true) },
  again: { offered: isOutTrupp, run: (a, t) => a.reactivateTrupp('T1', fields(t)) },
  notfall: { offered: notfallOffered, run: (a) => a.triggerNotfall('T1') },
  remove: { offered: (t) => !truppInNotfall(t), run: (a) => a.deleteTrupp('T1') },
} satisfies Record<string, { offered: (t: Trupp) => boolean; run: (a: ReturnType<typeof truppActions>, t: Trupp) => void }>
type Move = keyof typeof MOVES
const ALL = Object.keys(MOVES) as Move[]

const fields = (t: Trupp): TruppFields => ({ name: t.name, members: t.members, pressure: 300, kind: t.kind })
const fresh = (): Trupp => ({
  id: 'T1', no: 1, name: 'Keller Anna', entryPressureBar: 300, lowestBar: 300, entryTime: '', lastContactTime: '', status: 'angemeldet',
  readings: [{ t: new Date(T0).toISOString(), bar: 300, kind: 'registered' }],
})

/** The Trupp after `moves` on one device, a minute apart from `from`; null when the board would
 *  not have offered one of them. */
function play(start: Trupp, moves: readonly Move[], from: number): Trupp | null {
  let trupps = [structuredClone(start)]
  const noop = () => {}
  for (const [i, move] of moves.entries()) {
    vi.setSystemTime(at(from + i))
    if (trupps[0].removedAt || !MOVES[move].offered(trupps[0])) return null
    const actions = truppActions({
      trupps, drawings: [], entities: [], objects: [], board: {}, building: null,
      setTrupps: (a: SetStateAction<Trupp[]>) => { trupps = typeof a === 'function' ? a(trupps) : a },
      setBoard: noop, setDocRaw: noop, log: noop, logPlan: noop, emit: noop, setMode: noop, setActivePlanId: noop,
      setPanel: noop, setPlanFocus: noop, mapCenter: () => [7.5, 47.5], focusMapEntity: noop, focusMapDrawing: noop,
      liveTrupps: () => trupps,
    })
    MOVES[move].run(actions, trupps[0])
  }
  // …as the server hands it out
  return JSON.parse(JSON.stringify(trupps[0])) as Trupp
}

const words = (n: number): Move[][] => (n === 0 ? [[]] : words(n - 1).flatMap((w) => [w, ...(w.length === n - 1 ? ALL.map((m) => [...w, m]) : [])]))
const merge = (base: Trupp, mine: Trupp, theirs: Trupp) =>
  (mergeWorkspace({ trupps: [base] }, { trupps: [mine] }, { trupps: [theirs] }, undefined, undefined, { numbers: 'off' }) as { trupps: Trupp[] }).trupps[0]

const inside = (t: Trupp) => t.status === 'aktiv' || t.status === 'rueckzug'
const LIFE = new Set(['registered', 'entry', 'resume', 'rueckzug', 'exit'])
/** what no single device can produce – each one a crew nobody watches */
function broken(t: Trupp): string[] {
  const last = (t.readings ?? []).filter((r) => LIFE.has(r.kind)).slice(-1)[0]?.kind
  const live = deriveTruppLive(t, at(24 * 60), 5, 60)
  return [
    inside(t) && !t.removedAt && live.status !== 'ueberfaellig' && 'inside, and no clock runs',
    !inside(t) && last !== 'registered' && last !== 'exit' && `${t.status}, but the last row is «${last}»`,
    t.status === 'angemeldet' && !!t.entryTime && 'angemeldet with an entry',
    t.status === 'raus' && !t.exitTime && 'raus without an exit',
    !!t.removedAt && !!t.notfallAt && 'off the board in a Notfall',
  ].filter((x) => typeof x === 'string')
}

describe('two devices on one Trupp, neither knowing the other', () => {
  const bases: Record<string, Move[]> = {
    angemeldet: [], 'im Einsatz': ['enter'], 'auf Rückzug': ['enter', 'retreat'], draussen: ['enter', 'exit'], 'als Reserve': ['enter', 'exit', 'reserve'],
  }
  it.each(Object.entries(bases))('from «%s»: every merge is a state one device can reach, in either order', (_name, moves) => {
    const base = play(fresh(), moves, 1)!
    expect(isAtemschutzTrupp(base)).toBe(true)
    const plays = (len: number, from: number) => words(len).filter((w) => w.length)
      .flatMap((w) => { const t = play(base, w, from); return t ? [{ w, t }] : [] })
    const found: string[] = []
    let merges = 0
    // …with either device the later one: ten minutes apart, minute by minute between each other, and
    // in the very same millisecond
    for (const [fromA, fromB] of [[10, 20], [20, 10], [10, 11.5], [11.5, 10], [10, 10]]) {
      const theirs = plays(2, fromB)
      for (const a of plays(3, fromA)) for (const b of theirs) {
        merges++
        const one = merge(base, a.t, b.t), two = merge(base, b.t, a.t)
        const say = (what: string) => found.push(`A[${a.w.join(' ')}]@${fromA} B[${b.w.join(' ')}]@${fromB}: ${what}`)
        expect(broken(a.t)).toEqual([])
        for (const x of new Set([...broken(one), ...broken(two)])) say(x)
        const phase = (t: Trupp) => JSON.stringify([t.status, t.entryTime, t.exitTime, t.removedAt, t.notfallAt])
        if (phase(one) !== phase(two)) say(`the order decides: ${phase(one)} / ${phase(two)}`)
      }
    }
    expect(merges).toBeGreaterThan(100)
    expect(found.slice(0, 12)).toEqual([])
  })
})
