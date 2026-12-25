import { describe, expect, it } from 'vitest'
import {
  SLOT_MS, bandAssignWindow, bandCell, bandCellNeedsResolve, bandCellSegments, bandCellWindow,
  bandCounts, bandSplitPlan, mergePersonShifts, splitShiftAtBand,
  bandCoverFraction, barGeometry,
  ceilSlot, unshownShifts,
  conflictingShiftIds, coverage, coverageNow, draftBand, draftShift, dragShift, floorSlot,
  intervalSpan, overlaps, shiftInBand, shiftSpan, shiftsFor, sortBands,
  timeAtFraction, timelineSpan, fitSpan, fitScrollLeft, nextHorizon,
} from './shifts'
import type { AttendanceState, Shift, ShiftBand } from '../types'

const T = (h: number, m = 0) => `2026-07-26T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`
const ms = (iso: string) => Date.parse(iso)
const shift = (id: string, personId: string, from: string, to: string): Shift => ({ id, personId, from, to })

describe('slot grid', () => {
  it('snaps to the half hour so a bar never starts on half a column', () => {
    expect(floorSlot(ms(T(14, 17)))).toBe(ms(T(14, 0)))
    expect(ceilSlot(ms(T(14, 17)))).toBe(ms(T(14, 30)))
    expect(ceilSlot(ms(T(14, 30)))).toBe(ms(T(14, 30))) // already on the grid
  })
})

describe('fitSpan — the Zeitplan opens on the Einsatz so far + 1 h (sweep B5)', () => {
  const H = 3_600_000

  it('a 10-hour Einsatz opens on ~11 h, from its start to an hour past now', () => {
    const sp = fitSpan(T(2), ms(T(12)))
    expect(sp.from).toBe(ms(T(2)))
    expect(sp.to).toBe(ms(T(13)))
    expect((sp.to - sp.from) / H).toBe(11)
  })

  it('puts «Jetzt» at ¾ once the Einsatz has run 3 h', () => {
    const sp = fitSpan(T(9), ms(T(12)))
    expect((ms(T(12)) - sp.from) / (sp.to - sp.from)).toBe(0.75)
  })

  it('a just-started Einsatz still opens on 2 h, with the room ahead, never before the alarm', () => {
    const sp = fitSpan(T(12), ms(T(12, 37)))
    expect(sp.from).toBe(ms(T(12)))
    expect(sp.to - sp.from).toBe(2 * H)
    // an Einsatz with no start yet behaves like one that starts now
    const none = fitSpan(null, ms(T(12, 10)))
    expect(none.from).toBe(ms(T(12)))
    expect(none.to - none.from).toBe(2 * H)
  })

  it('sits on the slot grid, so bars never start on half a column', () => {
    const sp = fitSpan(T(8, 7), ms(T(12, 41)))
    expect(sp.from % SLOT_MS).toBe(0)
    expect(sp.to % SLOT_MS).toBe(0)
    expect(sp.to).toBe(ms(T(14))) // 13:41 rounded up
  })

  it('past four days keeps the right end and gives up the oldest hours', () => {
    const now = ms(T(12)) + 5 * 24 * H
    const sp = fitSpan(T(12), now)
    expect(sp.to).toBe(now + H)
    expect(sp.to - sp.from).toBe(96 * H)
  })

  it('a start in the future (clock skew) does not push the window past now', () => {
    const sp = fitSpan(T(14), ms(T(12)))
    expect(sp.from).toBe(ms(T(12)))
  })

  it('is what timelineSpan gives while no Zeitraum is picked', () => {
    expect(timelineSpan(T(2), [], {}, ms(T(12)), null)).toEqual(fitSpan(T(2), ms(T(12))))
  })
})

describe('fitScrollLeft — an overflowing fitted window parks «Jetzt» at ¾ of the lanes', () => {
  const span = { from: ms(T(2)), to: ms(T(13)) } // 11 h

  it('scrolls so now stands at ¾ of the visible width', () => {
    // 11 h on 506px (46px/h): now (10 h in) is at 460px; 160px visible → 460 − 120 = 340
    const left = fitScrollLeft(span, ms(T(12)), 506, 160)
    expect(left).toBe(340)
    expect((460 - left) / 160).toBe(0.75)
  })

  it('a phone too wide for ¾ (the hour ahead is less than a quarter) ends flush right', () => {
    // 220px visible: ¾ would leave 55px ahead, the track has only 46 → parked at the end
    expect(fitScrollLeft(span, ms(T(12)), 506, 220)).toBe(286)
  })

  it('never scrolls past either end', () => {
    expect(fitScrollLeft(span, ms(T(12, 55)), 506, 220)).toBe(506 - 220)
    expect(fitScrollLeft(span, ms(T(2, 30)), 506, 220)).toBe(0)
    expect(fitScrollLeft({ from: 1, to: 1 }, 1, 506, 220)).toBe(0)
  })
})

describe('nextHorizon — the zoom steps on from wherever the axis is', () => {
  const L = [3, 6, 9, 12, 18, 24]
  it('steps along the ladder', () => {
    expect(nextHorizon(L, 12, 1)).toBe(18)
    expect(nextHorizon(L, 12, -1)).toBe(9)
  })
  it('from a fitted length between stops, the first tap always moves', () => {
    expect(nextHorizon(L, 2, 1)).toBe(3)
    expect(nextHorizon(L, 11, 1)).toBe(12)
    expect(nextHorizon(L, 11, -1)).toBe(9)
  })
  it('is clamped to the ends', () => {
    expect(nextHorizon(L, 24, 1)).toBe(24)
    expect(nextHorizon(L, 2, -1)).toBe(3)
    expect(nextHorizon(L, 40, 1)).toBe(24)
  })
})

describe('timelineSpan', () => {
  const att: AttendanceState = {}

  it('is exactly as long as the Zeitraum asks for', () => {
    const span = timelineSpan(T(12), [], att, ms(T(13)))
    expect(span.from).toBe(ms(T(12)))
    expect(span.to - span.from).toBe(12 * 3_600_000)
    expect(timelineSpan(T(12), [], att, ms(T(13)), 6).to - ms(T(12))).toBe(6 * 3_600_000)
  })

  it('does NOT stretch to swallow a shift planned into tomorrow', () => {
    // asking for a narrow window and getting a 30 h axis is the opposite of what was asked;
    // a far-off shift is reached by widening the Zeitraum, not by the axis deciding for you
    const far = [shift('s1', 'p1', T(22), '2026-07-28T04:00:00.000Z')]
    const span = timelineSpan(T(12), far, att, ms(T(13)), 6)
    expect(span.to - span.from).toBe(6 * 3_600_000)
  })

  it('does not stretch for a long executed block either', () => {
    const withAtt: AttendanceState = {
      p1: { status: 'left', displayNameSnapshot: 'M', intervals: [{ from: T(12), to: '2026-07-27T06:00:00.000Z' }] },
    }
    expect(timelineSpan(T(12), [], withAtt, ms(T(13)), 12).to - ms(T(12))).toBe(12 * 3_600_000)
  })

  it('stays near NOW on a long incident instead of opening on an empty yesterday', () => {
    const now = ms(T(12)) + 50 * 3_600_000
    const span = timelineSpan(T(12), [], att, now)
    expect(span.from).toBeGreaterThanOrEqual(now - 3 * 3_600_000)
  })

  it('still opens at the incident start while that is the nearer edge', () => {
    expect(timelineSpan(T(12), [], att, ms(T(13))).from).toBe(ms(T(12)))
  })

  it('refuses a nonsense window rather than collapsing the axis', () => {
    expect(timelineSpan(T(12), [], att, ms(T(13)), 0).to - ms(T(12))).toBe(3_600_000)
    expect(timelineSpan(T(12), [], att, ms(T(13)), 999).to - ms(T(12))).toBe(96 * 3_600_000)
  })
})

describe('barGeometry', () => {
  const span = { from: ms(T(12)), to: ms(T(24)) }

  it('places a bar as fractions of the window', () => {
    const g = barGeometry(ms(T(18)), ms(T(21)), span)
    expect(g?.left).toBeCloseTo(0.5)
    expect(g?.width).toBeCloseTo(0.25)
  })

  it('clips a bar that runs past the window rather than overflowing it', () => {
    const g = barGeometry(ms(T(6)), ms(T(15)), span)
    expect(g?.left).toBe(0)
    expect(g?.width).toBeCloseTo(0.25)
  })

  it('drops a bar that lies entirely outside', () => {
    expect(barGeometry(ms(T(2)), ms(T(5)), span)).toBeNull()
  })
})

describe('spans', () => {
  it('refuses a shift whose end is not after its start', () => {
    expect(shiftSpan(shift('s', 'p', T(18), T(14)))).toBeNull()
    expect(shiftSpan(shift('s', 'p', T(14), T(14)))).toBeNull()
    expect(shiftSpan({ id: 's', personId: 'p', from: 'kaputt', to: T(14) })).toBeNull()
  })

  it('runs an OPEN presence block to now, so the solid bar grows while someone is on site', () => {
    expect(intervalSpan({ from: T(14) }, ms(T(16)))).toEqual({ from: ms(T(14)), to: ms(T(16)) })
  })
})

describe('overlap flagging', () => {
  it('does not call back-to-back shifts a conflict', () => {
    expect(overlaps(shift('a', 'p1', T(14), T(18)), shift('b', 'p1', T(18), T(22)))).toBe(false)
  })

  it('flags both sides of a real overlap — two ASSIGNED shifts at the same time', () => {
    const list = [
      { ...shift('a', 'p1', T(14), T(19)), confirmed: true },
      { ...shift('b', 'p1', T(18), T(22)), confirmed: true },
    ]
    expect(conflictingShiftIds(list)).toEqual(new Set(['a', 'b']))
  })

  // The everyday pair the sheet exists to show: a window is offered, part of it is assigned.
  // Testing raw time overlap painted this red, which taught people to ignore the colour.
  it('leaves an assignment sitting inside its own availability alone', () => {
    const list = [
      shift('a', 'p1', T(17, 30), T(21)),
      { ...shift('b', 'p1', T(18, 30), T(20)), confirmed: true },
    ]
    expect(conflictingShiftIds(list).size).toBe(0)
  })

  it('does not flag two overlapping offers either — nothing is committed yet', () => {
    const list = [shift('a', 'p1', T(14), T(19)), shift('b', 'p1', T(18), T(22))]
    expect(conflictingShiftIds(list).size).toBe(0)
  })

  it('never confuses two different people', () => {
    const list = [
      { ...shift('a', 'p1', T(14), T(19)), confirmed: true },
      { ...shift('b', 'p2', T(14), T(19)), confirmed: true },
    ]
    expect(conflictingShiftIds(list).size).toBe(0)
  })
})

describe('coverage — the hole at 02:00 a wall of bars hides', () => {
  const span = { from: ms(T(12)), to: ms(T(16)) }
  const at = (slots: ReturnType<typeof coverage>, iso: string) => slots.find((c) => c.at === ms(iso))!

  it('counts the three states apart, per slot', () => {
    const list = [
      { ...shift('a', 'p1', T(12), T(14)), confirmed: true },
      shift('b', 'p2', T(12), T(16)),              // offered, not assigned
    ]
    const slots = coverage(list, {}, span, ms(T(16)))
    expect(at(slots, T(13)).planned).toBe(1)     // only the confirmed one
    expect(at(slots, T(13)).available).toBe(1)
    expect(at(slots, T(15)).planned).toBe(0)     // p1's shift ended — the gap is visible
    expect(at(slots, T(15)).available).toBe(1)
  })

  it('counts who is actually there, from the presence blocks', () => {
    const att: AttendanceState = {
      p1: { status: 'left', displayNameSnapshot: 'M', intervals: [{ from: T(12), to: T(13) }] },
      p2: { status: 'present', displayNameSnapshot: 'H', intervals: [{ from: T(12) }] },
    }
    const slots = coverage([], att, span, ms(T(16)))
    expect(at(slots, T(12, 30)).actual).toBe(2)
    expect(at(slots, T(13, 30)).actual).toBe(1) // p1 gone, p2's open block runs on
  })

  it('claims nothing about the future — actual stays 0 past now', () => {
    const att: AttendanceState = { p1: { status: 'present', displayNameSnapshot: 'M', intervals: [{ from: T(12) }] } }
    const slots = coverage([], att, span, ms(T(14)))
    expect(at(slots, T(13)).actual).toBe(1)
    expect(at(slots, T(15)).actual).toBe(0)
  })

  it('counts the running slot at now itself, not at its middle', () => {
    const att: AttendanceState = {
      p1: { status: 'present', displayNameSnapshot: 'M', intervals: [{ from: T(12) }] },
      p2: { status: 'present', displayNameSnapshot: 'H', intervals: [{ from: T(12), to: T(13) }, { from: T(14, 4) }] },
      p3: { status: 'left', displayNameSnapshot: 'K', intervals: [{ from: T(12), to: T(14, 3) }] },
    }
    const list = [{ ...shift('a', 'p1', T(12), T(14, 10)), confirmed: true }]
    for (const now of [T(14, 5), T(14, 9)]) {
      const slots = coverage(list, att, span, ms(now))
      expect(at(slots, T(14))).toMatchObject({ planned: 1, available: 0, actual: 2 })
      expect(at(slots, T(14))).toMatchObject(coverageNow(list, att, ms(now)))
      expect(at(slots, T(14, 30)).actual).toBe(0)
    }
  })

  it('counts a person once per state, however many of their shifts overlap', () => {
    const list = [
      { ...shift('a', 'p1', T(12), T(15)), confirmed: true },
      { ...shift('b', 'p1', T(13), T(16)), confirmed: true },
      shift('c', 'p2', T(12), T(15)),
      shift('d', 'p2', T(13), T(16)),
    ]
    const now = ms(T(14, 5))
    expect(coverageNow(list, {}, now)).toEqual({ planned: 1, available: 1, actual: 0 })
    const slots = coverage(list, {}, span, now)
    expect(at(slots, T(13, 30))).toMatchObject({ planned: 1, available: 1 })
    expect(at(slots, T(14, 30))).toMatchObject({ planned: 1, available: 1 })
  })

  it('does not count somebody whose old entry says «left» without a time', () => {
    const att: AttendanceState = { p1: { status: 'left', displayNameSnapshot: 'M', checkedInAt: T(12) } }
    expect(coverageNow([], att, ms(T(14, 5))).actual).toBe(0)
  })

  it('covers the window in half-hour slots', () => {
    expect(coverage([], {}, span, ms(T(16)))).toHaveLength((span.to - span.from) / SLOT_MS)
  })
})

describe('row helpers', () => {
  it('gives a person their own shifts, earliest first', () => {
    const list = [shift('b', 'p1', T(20), T(23)), shift('a', 'p1', T(14), T(18)), shift('c', 'p2', T(14), T(18))]
    expect(shiftsFor(list, 'p1').map((x) => x.id)).toEqual(['a', 'b'])
  })

})

describe('draftShift', () => {
  it('opens on the next slot boundary for one default watch', () => {
    const d = draftShift('p1', ms(T(14, 17)), T(12), 8)
    expect(d.from).toBe(T(14, 30))
    expect(d.to).toBe('2026-07-26T22:30:00.000Z')
    expect(d.id.startsWith('sh')).toBe(true)
  })

  it('anchors to the incident start while that is still ahead (planning before the alarm time)', () => {
    expect(draftShift('p1', ms(T(10)), T(12), 4).from).toBe(T(12))
  })
})


describe('direct manipulation on the grid', () => {
  const span = { from: ms(T(12)), to: ms(T(24)) }

  it('snaps a tap to the half-hour grid', () => {
    expect(timeAtFraction(0.5, span)).toBe(ms(T(18)))
    expect(timeAtFraction(0.51, span)).toBe(ms(T(18)))   // 18:07 → 18:00
    expect(timeAtFraction(0.54, span)).toBe(ms(T(18, 30)))
  })

  it('never yields an invalid time from an unmeasurable lane or a coordinate-less press', () => {
    // a zero-width lane mid-layout used to produce NaN and crash the surface on the next render
    expect(timeAtFraction(NaN, span)).toBe(span.from)
    expect(timeAtFraction(Infinity, span)).toBe(span.to)
  })

  it('moves a bar whole, keeping its length', () => {
    const sh = shift('a', 'p1', T(14), T(18))
    const moved = dragShift(sh, 'move', 2 * 3_600_000, span)
    expect(moved.from).toBe(T(16))
    expect(moved.to).toBe(T(20))
  })

  it('keeps a moved bar its own length, wherever it lands', () => {
    const sh = shift('a', 'p1', T(14), T(18))
    const out = dragShift(sh, 'move', -99 * 3_600_000, span)
    expect(Date.parse(out.to) - Date.parse(out.from)).toBe(4 * 3_600_000)
  })

  // the window is a viewport, not a constraint on the data: clamping to it used to snap any shift
  // LONGER than the visible window to the window start — 10:00–22:00 became 14:00–02:00 on a 6 h
  // horizon, four hours adrift, from a one-minute slip, with no undo
  it('never relocates a shift that is longer than the visible window', () => {
    const narrow = { from: ms(T(14)), to: ms(T(20)) } // 6 h
    const long = shift('a', 'p1', T(10), T(22))       // 12 h
    const out = dragShift(long, 'move', 60_000, narrow)
    expect(out.from).toBe(T(10))
    expect(out.to).toBe(T(22))
  })

  it('stretches one end without ever inverting the bar', () => {
    const sh = shift('a', 'p1', T(14), T(18))
    expect(dragShift(sh, 'from', 2 * 3_600_000, span).from).toBe(T(16))
    expect(dragShift(sh, 'to', -2 * 3_600_000, span).to).toBe(T(16))
    // dragged past its other end it stops one slot short, not backwards
    expect(dragShift(sh, 'from', 99 * 3_600_000, span).from).toBe(T(17, 30))
    expect(dragShift(sh, 'to', -99 * 3_600_000, span).to).toBe(T(14, 30))
  })

  it('leaves a shift alone when the drag distance is not a number', () => {
    const sh = shift('a', 'p1', T(14), T(18))
    expect(dragShift(sh, 'move', NaN, span)).toBe(sh)
  })
})

// ---------------------------------------------------------------- Schichtbänder (the columns)

const band = (id: string, from: string, to: string, label = ''): ShiftBand => ({ id, label, from, to })
const inBand = (id: string, personId: string, from: string, to: string, bandId: string, confirmed?: boolean): Shift =>
  ({ id, personId, from, to, bandId, ...(confirmed ? { confirmed } : {}) })

describe('bandCell — a column reads the shift that covers it, state and all', () => {
  const früh = band('bd1', T(7), T(12), 'Früh')

  it('shows somebody as available when their own offer covers the whole window', () => {
    // THE point: they drew 06–13 on the axis, so they ARE free for 07–12. Asking them to tap a
    // cell to say so a second time is the surface asking a question it already has the answer to.
    const own = shift('a', 'p1', T(6), T(13))
    expect(bandCell([own], 'p1', früh)).toMatchObject({ state: 'available', shift: own, derived: true })
  })

  it('shows the REAL hours when the offer covers only part of the window', () => {
    // «frei» here would promise five hours somebody never offered
    const own = shift('a', 'p1', T(10), T(20))
    expect(bandCell([own], 'p1', früh)).toMatchObject({ state: 'deviating', derived: true })
  })

  it('shows somebody geplant across the window as GEPLANT, filed under the band or not', () => {
    // reported 28.07.: geplant 10:00–20:00 read «verfügbar» in both watches it covers. `confirmed`
    // is the shift's own state — refusing to read it is not caution, it is the column disagreeing
    // with the plan.
    const own: Shift = { id: 'a', personId: 'p1', from: T(6), to: T(13), confirmed: true }
    expect(bandCell([own], 'p1', früh).state).toBe('confirmed')
  })

  it('prefers the assignment over an availability that covers just as much', () => {
    // «verfügbar 09–11» and «geplant 10–20» each cover two of Früh's five hours; the one that says
    // where the person is actually going is the one the column has to show
    const frei = shift('frei', 'p1', T(9), T(11))
    const plan: Shift = { id: 'plan', personId: 'p1', from: T(10), to: T(20), confirmed: true }
    expect(bandCell([frei, plan], 'p1', früh).shift?.id).toBe('plan')
  })

  it('lets a STORED member win the cell over any other offer that also overlaps', () => {
    const member = inBand('m', 'p1', T(7), T(12), 'bd1', true)
    const own = shift('a', 'p1', T(6), T(13))
    expect(bandCell([own, member], 'p1', früh)).toMatchObject({ state: 'confirmed', shift: member, derived: false })
  })

  it('keeps a member in its band after its times were dragged away, hatched', () => {
    // nobody falls out of a column because somebody nudged the band by five minutes
    const drifted = inBand('a', 'p1', T(9), T(14), 'bd1', true)
    expect(bandCell([drifted], 'p1', früh)).toMatchObject({ state: 'deviating', shift: drifted, derived: false })
  })

  it('picks the offer that covers MOST of the window when several overlap', () => {
    const little = shift('a', 'p1', T(11), T(12))
    const lots = shift('b', 'p1', T(8), T(12))
    expect(bandCell([little, lots], 'p1', früh).shift?.id).toBe('b')
  })

  it('is empty for somebody who has offered nothing that reaches the window', () => {
    expect(bandCell([shift('a', 'p1', T(14), T(18))], 'p1', früh)).toMatchObject({ state: 'empty', segments: [] })
    expect(bandCell([], 'p1', früh).state).toBe('empty')
  })

  it('reads the plain two states off a member sitting exactly on the band', () => {
    expect(bandCell([inBand('a', 'p1', T(7), T(12), 'bd1')], 'p1', früh).state).toBe('available')
    expect(bandCell([inBand('a', 'p1', T(7), T(12), 'bd1', true)], 'p1', früh).state).toBe('confirmed')
  })

  it('finds the stored member by bandId and never by matching clocks', () => {
    expect(shiftInBand([shift('a', 'p1', T(7), T(12))], 'p1', 'bd1')).toBeUndefined()
  })
})

describe('bandCellWindow — a cell shows only its own column', () => {
  const früh = band('bd1', T(7), T(12), 'Früh')

  it('clamps a longer offer to the band', () => {
    // reported 28.07.: verfügbar 05–08 in a watch ending at 06:00 must read 05–06 — the rest of
    // that stretch is a fact about the Zeitplan axis, not about this column
    const cell = bandCell([shift('a', 'p1', T(5), T(8))], 'p1', band('bd9', T(4), T(6)))
    expect(bandCellWindow(cell, band('bd9', T(4), T(6)))).toEqual({ from: T(5), to: T(6) })
  })

  it('clamps a member whose times drifted past the band end', () => {
    const cell = bandCell([inBand('a', 'p1', T(9), T(14), 'bd1', true)], 'p1', früh)
    expect(bandCellWindow(cell, früh)).toEqual({ from: T(9), to: T(12) })
  })

  it('has no cell at all once a member has been dragged clear of its band', () => {
    // reported 28.07.: «20:30–21» printed inside a 12–17 watch, counted as one assigned person who
    // covers none of it. Membership means «in this window»; once the window has moved on, the
    // column is silent and the row's «eigene Zeiten» mark carries those hours instead.
    const cell = bandCell([inBand('a', 'p1', T(14), T(18), 'bd1', true)], 'p1', früh)
    expect(cell).toMatchObject({ state: 'empty', segments: [] })
    expect(bandCellWindow(cell, früh)).toBeNull()
    expect(bandCounts([inBand('a', 'p1', T(14), T(18), 'bd1', true)], früh)).toMatchObject({ available: 0, confirmed: 0 })
  })

  it('lists a drifted-out member under the times no column is showing', () => {
    const drifted = inBand('a', 'p1', T(14), T(18), 'bd1', true)
    expect(unshownShifts([drifted], 'p1', [früh]).map((x) => x.id)).toEqual(['a'])
    // …and stays quiet the moment a column does pick those hours up
    const spät = band('bd2', T(13), T(19), 'Spät')
    expect(unshownShifts([drifted], 'p1', [früh, spät])).toEqual([])
  })
})

describe('bandAssignWindow — a tap assigns only what was offered', () => {
  const früh = band('bd1', T(7), T(12), 'Früh')

  it('assigns the whole window for an empty cell', () => {
    expect(bandAssignWindow({ state: 'empty', segments: [], partial: true, derived: false }, früh)).toEqual({ from: T(7), to: T(12) })
  })

  it('assigns the OVERLAP for somebody whose offer only reaches into the window', () => {
    // confirming a 10–20 offer into a 07–12 watch must assign 10–12, not five hours they never
    // said they could do
    const cell = bandCell([shift('a', 'p1', T(10), T(20))], 'p1', früh)
    expect(bandAssignWindow(cell, früh)).toEqual({ from: T(10), to: T(12) })
  })

  it('assigns the whole covered stretch, not one shift\'s share of it', () => {
    // reported 28.07.: «verfügbar 09–12», made of a 09–11 and a 10–20 offer, assigned only 09–11
    // and left 11–12 offered — so a tap on a settled cell put it straight back to «teilweise»
    const list = [shift('a', 'p1', T(9), T(11)), shift('b', 'p1', T(10), T(20))]
    const cell = bandCell(list, 'p1', früh)
    expect(cell.segments).toHaveLength(1)
    expect(bandAssignWindow(cell, früh)).toEqual({ from: T(9), to: T(12) })
  })

  it('assigns the BAND when the offer covers all of it, never the offer', () => {
    // reported 28.07.: Schicht 12–17, Verfügbarkeit 10–18 — tapping must plan 12–17 and must not
    // stretch the watch out to somebody's whole day
    const spät = band('bd2', T(12), T(17), 'Spät')
    const cell = bandCell([shift('a', 'p1', T(10), T(18))], 'p1', spät)
    expect(bandAssignWindow(cell, spät)).toEqual({ from: T(12), to: T(17) })
  })
})

describe('bandCounts — whole people, one cell one count', () => {
  const früh = band('bd1', T(7), T(12), 'Früh') // five hours

  it('counts a member on the band as a whole one, in its own state', () => {
    const list = [inBand('a', 'p1', T(7), T(12), 'bd1'), inBand('b', 'p2', T(7), T(12), 'bd1', true)]
    expect(bandCounts(list, früh)).toMatchObject({ available: 1, confirmed: 1 })
  })

  it('counts a derived availability too — the head must agree with the cells below it', () => {
    expect(bandCounts([shift('a', 'p1', T(6), T(13))], früh)).toMatchObject({ available: 1, confirmed: 0 })
  })

  it('counts a partly covering person as ONE person, not as a fraction of one', () => {
    // «0,8» is not a headcount. The head is now exactly what you get by counting the cells below
    // it — the nuance lives in the cell, which prints the hours it actually covers.
    expect(bandCoverFraction(inBand('a', 'p1', T(9), T(14), 'bd1', true), früh)).toBeCloseTo(0.6)
    expect(bandCounts([inBand('a', 'p1', T(9), T(14), 'bd1', true)], früh)).toMatchObject({ available: 0, confirmed: 1 })
  })

  it('counts one person ONCE, even holding both a member shift and a wider offer', () => {
    // one cell is one count — otherwise the head says two where the grid shows one
    const list = [shift('a', 'p1', T(6), T(13)), inBand('m', 'p1', T(7), T(12), 'bd1', true)]
    expect(bandCounts(list, früh)).toMatchObject({ available: 0, confirmed: 1 })
  })

  it('never counts more than one for a shift that swallows the whole band', () => {
    expect(bandCoverFraction(inBand('a', 'p1', T(0), T(23), 'bd1'), früh)).toBe(1)
  })

  it('counts nothing for a shift clear of the band, and does not go negative', () => {
    expect(bandCoverFraction(inBand('a', 'p1', T(14), T(18), 'bd1'), früh)).toBe(0)
    expect(bandCounts([shift('a', 'p1', T(14), T(18))], früh)).toMatchObject({ available: 0, confirmed: 0 })
  })

  it('counts a shift filed under ANOTHER band by the state that shift carries', () => {
    // confirmed there means the person is on those hours, and these are the same hours
    expect(bandCounts([inBand('a', 'p1', T(7), T(12), 'bd2', true)], früh)).toMatchObject({ available: 0, confirmed: 1 })
    expect(bandCounts([inBand('a', 'p1', T(7), T(12), 'bd2')], früh)).toMatchObject({ available: 1, confirmed: 0 })
  })
})

describe('draftBand — what the sheet opens on', () => {
  it('starts the second band where the last one ended, running just as long', () => {
    // «wir fahren 07–12 und 12–17» is one sentence; typing 12:00 twice is the re-entry the whole
    // grid exists to remove
    const d = draftBand([band('bd1', T(7), T(12))], ms(T(9)), null, 4)
    expect(d.from).toBe(T(12))
    expect(d.to).toBe(T(17))
  })

  it('anchors the first band on the next half hour when the incident is already running', () => {
    const d = draftBand([], ms(T(9, 10)), T(7), 5)
    expect(d.from).toBe(T(9, 30))
    expect(d.to).toBe(T(14, 30))
  })

  it('anchors the first band on the incident start while that is still ahead', () => {
    const d = draftBand([], ms(T(6)), T(7), 5)
    expect(d.from).toBe(T(7))
  })
})

describe('sortBands', () => {
  it('orders by start, then end, then id — stable, so a column never swaps under a finger', () => {
    const list = [band('b', T(12), T(17)), band('c', T(7), T(14)), band('a', T(7), T(12))]
    expect(sortBands(list).map((x) => x.id)).toEqual(['a', 'c', 'b'])
    expect(list.map((x) => x.id)).toEqual(['b', 'c', 'a']) // input untouched
  })
})

describe('conflicts inside bands', () => {
  it('flags one person assigned in two overlapping bands, and leaves offers alone', () => {
    // «Überlappende Bänder erlaubt»: leer/verfügbar may overlap freely — only two CONFIRMED
    // shifts of the same person are a genuine double booking, and even then it is reported,
    // never refused
    const offers = [inBand('a', 'p1', T(7), T(12), 'bd1'), inBand('b', 'p1', T(10), T(15), 'bd2')]
    expect(conflictingShiftIds(offers).size).toBe(0)
    const booked = [inBand('a', 'p1', T(7), T(12), 'bd1', true), inBand('b', 'p1', T(10), T(15), 'bd2', true)]
    expect([...conflictingShiftIds(booked)].sort()).toEqual(['a', 'b'])
  })
})

describe('bandCellSegments — what a window actually holds', () => {
  const früh = band('bd1', T(7), T(12), 'Früh')

  it('splits the reported case into the three things it really is', () => {
    // verfügbar 09–11 + geplant 10–20 inside a 07–12 watch: nothing until 09, offered until 10,
    // assigned from 10. One word was never true of that.
    const list = [shift('a', 'p1', T(9), T(11)), { id: 'b', personId: 'p1', from: T(10), to: T(20), confirmed: true }]
    expect(bandCellSegments(list, 'p1', früh)).toEqual([
      { from: ms(T(9)), to: ms(T(10)), state: 'available' },
      { from: ms(T(10)), to: ms(T(12)), state: 'confirmed' },
    ])
    const cell = bandCell(list, 'p1', früh)
    expect(cell.state).toBe('mixed')
    expect(cell.partial).toBe(true) // 07–09 is nobody
  })

  it('lets assigned win wherever it reaches — time that is both is simply assigned', () => {
    const list = [shift('a', 'p1', T(7), T(12)), { id: 'b', personId: 'p1', from: T(9), to: T(11), confirmed: true }]
    expect(bandCellSegments(list, 'p1', früh)).toEqual([
      { from: ms(T(7)), to: ms(T(9)), state: 'available' },
      { from: ms(T(9)), to: ms(T(11)), state: 'confirmed' },
      { from: ms(T(11)), to: ms(T(12)), state: 'available' },
    ])
  })

  it('stays a plain single state when one shift covers the whole window', () => {
    const cell = bandCell([shift('a', 'p1', T(6), T(13))], 'p1', früh)
    expect(cell.state).toBe('available')
    expect(cell.partial).toBe(false)
  })

  it('marks the head when somebody counted does not cover the whole watch', () => {
    // «2» would say two people are on this watch, when at 07:00 there is one
    const list = [
      { id: 'a', personId: 'p1', from: T(7), to: T(12), bandId: 'bd1', confirmed: true },
      { id: 'b', personId: 'p2', from: T(10), to: T(12), bandId: 'bd1', confirmed: true },
    ]
    expect(bandCounts(list, früh)).toMatchObject({ confirmed: 2, confirmedPartial: true })
    expect(bandCounts([list[0]], früh)).toMatchObject({ confirmed: 1, confirmedPartial: false })
  })
})

describe('splitting at a band edge', () => {
  const spät = band('bd2', T(12), T(17), 'Spät')
  const wide: Shift = { id: 'w', personId: 'p1', from: T(10), to: T(20), confirmed: true }

  it('asks before a tap would change time outside its own column', () => {
    // the invariant: a tap never reaches past the watch it sits in
    expect(bandCellNeedsResolve(bandCell([wide], 'p1', spät), spät)).toBe(true)
    // …but adding an assignment INSIDE somebody's offer touches nothing beyond it
    const offer = shift('o', 'p1', T(10), T(20))
    expect(bandCellNeedsResolve(bandCell([offer], 'p1', spät), spät)).toBe(false)
    // …and a stretch lying wholly inside the watch has nothing outside to protect
    const inside: Shift = { id: 'i', personId: 'p1', from: T(13), to: T(15), bandId: 'bd2', confirmed: true }
    expect(bandCellNeedsResolve(bandCell([inside], 'p1', spät), spät)).toBe(false)
  })

  it('names the pieces a cut would make, before anything moves', () => {
    expect(bandSplitPlan([wide], 'p1', spät)).toEqual([{
      shift: wide,
      pieces: [
        { from: ms(T(10)), to: ms(T(12)), inside: false },
        { from: ms(T(12)), to: ms(T(17)), inside: true },
        { from: ms(T(17)), to: ms(T(20)), inside: false },
      ],
    }])
    // nothing to say about a stretch that needs no cut
    expect(bandSplitPlan([{ ...wide, from: T(13), to: T(15) }], 'p1', spät)).toEqual([])
  })

  it('cuts so the change stops at the column, and keeps the first id for the sync', () => {
    const out = splitShiftAtBand(wide, spät, false, (n) => `new${n}`)
    expect(out.map((x) => [x.id, x.from, x.to, !!x.confirmed])).toEqual([
      ['w', T(10), T(12), true],      // the original id survives — see mergeWorkspace
      ['new1', T(12), T(17), false],  // only this piece changed
      ['new2', T(17), T(20), true],
    ])
  })

  it('drops a band membership from pieces that no longer touch that band', () => {
    const member: Shift = { id: 'm', personId: 'p1', from: T(10), to: T(20), bandId: 'bd2', confirmed: true }
    const out = splitShiftAtBand(member, spät, false, (n) => `new${n}`)
    expect(out.map((x) => x.bandId)).toEqual([undefined, 'bd2', undefined])
  })

  it('grows same-state neighbours back together so flipping cannot shred a stretch', () => {
    const list: Shift[] = [
      { id: 'a', personId: 'p1', from: T(10), to: T(12), confirmed: true },
      { id: 'b', personId: 'p1', from: T(12), to: T(17), confirmed: true },
      { id: 'c', personId: 'p1', from: T(17), to: T(20), confirmed: true },
    ]
    const out = mergePersonShifts(list, 'p1')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ id: 'a', from: T(10), to: T(20) })
  })

  it('never merges across a difference — two facts stay two', () => {
    const list: Shift[] = [
      { id: 'a', personId: 'p1', from: T(10), to: T(12), confirmed: true },
      { id: 'b', personId: 'p1', from: T(12), to: T(17) }, // verfügbar
    ]
    expect(mergePersonShifts(list, 'p1')).toHaveLength(2)
    const banded: Shift[] = [
      { id: 'a', personId: 'p1', from: T(10), to: T(12), bandId: 'bd1', confirmed: true },
      { id: 'b', personId: 'p1', from: T(12), to: T(17), bandId: 'bd2', confirmed: true },
    ]
    expect(mergePersonShifts(banded, 'p1')).toHaveLength(2)
  })
})
