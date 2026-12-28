import { describe, expect, it } from 'vitest'
import { notfallFacts, notfallOffered, safetyCandidates, safetyInside, safetyMissing, safetyReady, truppInNotfall, alarmBarFor, anyTruppInField, contactSeverity, deriveTruppLive, EARLY_PRESSURE_CORRECTION_MS, earlyEntryCorrection, entryPressureAsks, entryPressureConfirmed, estimatePressure, fmtClock, fmtElapsedWithUnit, fmtElapsedFull, isAtemschutzTrupp, isStandDownExit, peakAtemschutzAlarm, pressureAlarm, truppAlarm, truppCrewWithout, truppEditPatch, truppFieldGroupsChanged, truppFieldsOf, truppInField, truppLogName, truppNeverDeployed, truppStillDeployed, truppStillRegistered, truppTransferState } from './atemschutz'
import type { Trupp } from '../types'
import { alarmRowKey, azChipRedundant, contactStamp, contactViaLink, truppAwaitsEntry, truppGroupTransfer, truppHeadName, truppRegisteredAt } from './atemschutz'

// A Trupp that entered at a fixed reference time; its contact clock starts at entry.
const REF = Date.parse('2026-06-21T10:00:00Z')
const base: Trupp = {
  id: 't1',
  name: 'Müller',
  entryPressureBar: 300,
  entryTime: '2026-06-21T10:00:00Z',
  lastContactTime: '2026-06-21T10:00:00Z',
  status: 'aktiv',
}

describe('crew registration and alarm presentation', () => {
  it('recognizes a registered crew awaiting entry and rejects deployed, removed and finished crews', () => {
    const ready: Trupp = { ...base, status: 'angemeldet', entryTime: '' }
    expect(truppAwaitsEntry(ready)).toBe(true)
    expect(truppAwaitsEntry({ ...ready, removedAt: '2026-06-21T10:01:00Z' })).toBe(false)
    expect(truppAwaitsEntry({ ...ready, entryTime: base.entryTime })).toBe(false)
    expect(truppAwaitsEntry({ ...ready, status: 'aktiv' })).toBe(false)
    expect(truppAwaitsEntry({ ...ready, status: 'raus' })).toBe(false)
    expect(truppHeadName({ name: 'Müller' })).toBe('Müller')
    expect(truppHeadName({})).toBe('')
  })

  it('finds the latest registration, skips other log rows, and does not invent a time for a malformed registration', () => {
    const first = { kind: 'registered' as const, t: '2026-06-21T09:00:00Z', bar: 300 }
    const latest = { ...first, t: '2026-06-21T10:00:00Z' }
    const contact = { kind: 'contact' as const, t: '2026-06-21T10:05:00Z', bar: 280 }
    expect(truppRegisteredAt({ ...base, readings: [first, latest, contact] })).toBe(REF)
    expect(truppRegisteredAt({ ...base, readings: [first, { ...latest, t: 'invalid' }] })).toBeNull()
    expect(truppRegisteredAt({ ...base, readings: [contact] })).toBeNull()
    expect(truppRegisteredAt(base)).toBeNull()
  })

  it('hides only a red alarm already shown for the same crew AND reason', () => {
    const urgent = { id: 't1', reason: 'contact' as const }
    expect(alarmRowKey('t1', 'contact')).toBe('t1:contact')
    expect(azChipRedundant({ peak: 0, urgent }, true, ['t1:contact'])).toBe(false)
    expect(azChipRedundant({ peak: 1, urgent }, true, ['t1:contact'])).toBe(false)
    expect(azChipRedundant({ peak: 2, urgent: null }, true, [])).toBe(false)
    expect(azChipRedundant({ peak: 2, urgent }, true, [])).toBe(true)
    expect(azChipRedundant({ peak: 2, urgent }, false, ['t1:contact'])).toBe(true)
    expect(azChipRedundant({ peak: 2, urgent }, false, ['t1:pressure', 't2:contact'])).toBe(false)
  })

  it('requires roster confirmation before rebuilding compacted member IDs around a guest', () => {
    const crew: Trupp = { ...base, name: 'Leader', leaderPersonId: 'leader', members: ['Guest', 'Nina'], memberPersonIds: ['nina'] }
    expect(truppCrewWithout(crew, 'nina')).toBeNull()
    const slots = [{ name: 'Leader', personId: 'leader', trusted: true }, { name: 'Guest' }, { name: ' Nina ', personId: 'nina', trusted: false }]
    expect(truppCrewWithout(crew, 'leader', slots)).toBeNull()
    expect(truppCrewWithout(crew, 'nina', slots)).toBeNull()
    slots[2].trusted = true
    expect(truppCrewWithout(crew, 'leader', slots)).toEqual({ name: 'Guest', members: ['Nina'], leaderPersonId: undefined, memberPersonIds: ['nina'], who: 'Leader' })
    expect(truppCrewWithout(crew, 'nina', slots)).toEqual({ name: 'Leader', members: ['Guest'], leaderPersonId: 'leader', memberPersonIds: [], who: 'Nina' })
  })
})

describe('contactStamp', () => {
  const at = (min: number) => new Date(REF + min * 60_000).toISOString()
  const t = (over: Partial<Trupp>): Trupp => ({ ...base, entryTime: at(0), lastContactTime: at(60), readings: [], ...over })
  const now = REF + 10 * 60_000

  it('believes a stamp up to two minutes ahead, then counts from the latest earlier report', () => {
    expect(contactStamp(t({ lastContactTime: at(12) }), now)).toBe(at(12))
    expect(contactStamp(t({}), now)).toBe(at(0))
    const readings = [{ t: at(4), bar: 280, kind: 'contact' as const }, { t: at(6), bar: 280, kind: 'crew' as const }, { t: at(60), bar: 280, kind: 'contact' as const }]
    expect(contactStamp(t({ readings }), now)).toBe(at(4))
    expect(contactStamp(t({ readings, contactRestartedAt: at(5) }), now)).toBe(at(5))
  })

  it('without any earlier report the crew is overdue', () => {
    const ahead = t({ entryTime: at(55) })
    expect(contactStamp(ahead, now)).toBeNull()
    expect(deriveTruppLive(ahead, now, 5, 60)).toMatchObject({ sinceContactSec: 6 * 60, overdue: true })
  })
})

describe('deriveTruppLive', () => {
  it('counts elapsed time since entry and contact since the last contact', () => {
    const live = deriveTruppLive(base, REF + 3 * 60_000, 5, 60)
    expect(live.elapsedSec).toBe(180)
    expect(live.sinceContactSec).toBe(180)
    expect(live.status).toBe('aktiv')
    expect(live.overdue).toBe(false)
    expect(live.currentBar).toBe(300) // no reading yet → entry pressure
    expect(live.lowestBar).toBe(300)
  })

  it('resets the contact clock from lastContactTime', () => {
    const t: Trupp = { ...base, lastContactTime: '2026-06-21T10:04:00Z' }
    const live = deriveTruppLive(t, REF + 5 * 60_000, 5, 60)
    expect(live.sinceContactSec).toBe(60) // 5:00 now − 4:00 last contact
    expect(live.status).toBe('aktiv')
  })

  it('shows the last reading + the lowest pressure', () => {
    const t: Trupp = { ...base, lastPressureBar: 150, lowestBar: 120 }
    const live = deriveTruppLive(t, REF + 6 * 60_000, 5, 60)
    expect(live.currentBar).toBe(150)
    expect(live.lowestBar).toBe(120)
  })

  it('escalates to ueberfaellig once contact runs past interval + Nachfrist', () => {
    // last contact at entry, interval 5 min + Nachfrist 60 s ⇒ overdue from 6:00
    const still = deriveTruppLive(base, REF + 5.5 * 60_000, 5, 60)
    expect(still.overdue).toBe(false) // 5:30 — fällig (amber), not yet überfällig
    expect(still.status).toBe('aktiv')
    const live = deriveTruppLive(base, REF + 6 * 60_000, 5, 60)
    expect(live.sinceContactSec).toBe(6 * 60)
    expect(live.overdue).toBe(true)
    expect(live.status).toBe('ueberfaellig')
  })

  it('overdue (contact lost) beats a manual Rückzug', () => {
    const t: Trupp = { ...base, status: 'rueckzug', lastContactTime: '2026-06-21T10:00:00Z' }
    const live = deriveTruppLive(t, REF + 6 * 60_000, 5, 60)
    expect(live.status).toBe('ueberfaellig')
  })

  it('keeps a manual Rückzug while contact is fresh', () => {
    const t: Trupp = { ...base, status: 'rueckzug', lastContactTime: '2026-06-21T10:05:00Z' }
    const live = deriveTruppLive(t, REF + 6 * 60_000, 5, 60)
    expect(live.status).toBe('rueckzug')
  })

  it('treats an explicit exit as raus regardless of contact', () => {
    const t: Trupp = { ...base, status: 'raus', exitTime: '2026-06-21T10:08:00Z' }
    const live = deriveTruppLive(t, REF + 30 * 60_000, 5, 60)
    expect(live.status).toBe('raus')
    expect(live.sinceContactSec).toBeNull() // clock stops once out
  })

  it('stops the Einsatzzeit at the exit and starts the break clock instead', () => {
    const t: Trupp = { ...base, status: 'raus', exitTime: '2026-06-21T10:08:00Z' }
    const live = deriveTruppLive(t, REF + 30 * 60_000, 5, 60)
    expect(live.elapsedSec).toBe(8 * 60) // the deployment lasted 8 minutes — not 30
    expect(live.outSec).toBe(22 * 60) // …and the crew has been out for 22
  })

  it('has no break clock while the Trupp is still in', () => {
    expect(deriveTruppLive(base, REF + 3 * 60_000, 5, 60).outSec).toBeNull()
  })

  it('falls back to entryTime when lastContactTime is empty — no dead clock for an in-field Trupp', () => {
    // an in-field Trupp that never got an explicit contact (or legacy data) must still be timed
    const t: Trupp = { ...base, lastContactTime: '' }
    const live = deriveTruppLive(t, REF + 6 * 60_000, 5, 60)
    expect(live.sinceContactSec).toBe(6 * 60) // counted from entryTime, not null
    expect(live.status).toBe('ueberfaellig')
  })

  it('keeps an angemeldet Trupp out of the contact clock', () => {
    const t: Trupp = { ...base, status: 'angemeldet', entryTime: '', lastContactTime: '' }
    const live = deriveTruppLive(t, REF + 30 * 60_000, 5, 60)
    expect(live.status).toBe('angemeldet')
    expect(live.elapsedSec).toBe(0)
    expect(live.sinceContactSec).toBeNull()
  })
})

describe('estimatePressure (Planungshilfe — expected pressure)', () => {
  const pressure = (minute: number, bar: number) => ({
    t: new Date(REF + minute * 60_000).toISOString(), bar, kind: 'pressure' as const,
  })

  it('uses the configured assumption until a measured pressure drop exists', () => {
    const estimate = estimatePressure(base, REF + 7 * 60_000, 7, 50)
    expect(estimate).toMatchObject({
      bar: 250,
      source: 'assumption',
      rateBarPerMin: 50 / 7,
      basedAt: new Date(REF).toISOString(),
      sampleCount: 1,
    })
  })

  it('projects from confirmed pressure consumption instead of the assumed rate', () => {
    const t: Trupp = {
      ...base,
      readings: [pressure(5, 270), pressure(10, 240)],
      lastPressureBar: 240,
      lastPressureTime: pressure(10, 240).t,
    }
    // 60 bar used in 10 min = 6 bar/min; two more min from the latest 240 bar reading => 228.
    expect(estimatePressure(t, REF + 12 * 60_000, 7, 50)).toMatchObject({
      bar: 228,
      source: 'history',
      rateBarPerMin: 6,
      basedAt: pressure(10, 240).t,
      sampleCount: 3,
    })
  })

  it('uses real intervals and ignores contact rows that repeat the last pressure', () => {
    const t: Trupp = {
      ...base,
      readings: [
        { t: new Date(REF + 5 * 60_000).toISOString(), bar: 300, kind: 'contact' },
        pressure(16, 220),
      ],
    }
    // 80 bar in 16 min = 5 bar/min; contact at minute 5 is not a measurement.
    expect(estimatePressure(t, REF + 20 * 60_000, 7, 50)).toMatchObject({
      bar: 200,
      source: 'history',
      rateBarPerMin: 5,
      sampleCount: 2,
    })
  })

  // ⚠️ Revised 11.08.: a rise no longer restarts the history. A Trupp does not change cylinders
  // inside a burning building, so a value going up is a CORRECTION of what was typed — and
  // restarting cost the estimate its whole span, leaving it projecting off the last two minutes
  // for the rest of the Einsatz. Eingangsdruck against the latest reading, over the whole time
  // under PA, whatever happened in between.
  it('measures from the Eingangsdruck to the latest reading, across a rise', () => {
    const t: Trupp = {
      ...base,
      readings: [pressure(10, 200), pressure(11, 300), pressure(15, 280)],
    }
    // entry 300 → 280 over the 15 min since Eintritt = 1.33 bar/min, projected 2 min further
    expect(estimatePressure(t, REF + 17 * 60_000, 7, 50)).toMatchObject({
      bar: 277,
      source: 'history',
      basedAt: pressure(15, 280).t,
      sampleCount: 4,
    })
  })

  // …and a «current» ABOVE the Eingangsdruck yields no positive rate at all. The honest answer
  // to a record that contradicts itself is the configured assumption, not a negative consumption.
  it('falls back to the assumption when the latest reading is above the Eingangsdruck', () => {
    const t: Trupp = { ...base, readings: [pressure(10, 320)] }
    expect(estimatePressure(t, REF + 12 * 60_000, 7, 50)).toMatchObject({ source: 'assumption' })
  })

  it('re-anchors the fallback at a confirmed value when no drop was measured', () => {
    const t: Trupp = { ...base, readings: [pressure(5, 300)] }
    const estimate = estimatePressure(t, REF + 7 * 60_000, 7, 50)
    expect(estimate).toMatchObject({
      bar: 286,
      source: 'assumption',
      basedAt: pressure(5, 300).t,
      sampleCount: 2,
    })
  })

  it('uses measured history even when fallback assumptions are unavailable', () => {
    const t: Trupp = { ...base, readings: [pressure(10, 250)] }
    expect(estimatePressure(t, REF + 12 * 60_000, 0, 0)).toMatchObject({
      bar: 240,
      source: 'history',
      rateBarPerMin: 5,
    })
  })

  it('never goes negative and rejects unusable data', () => {
    const t: Trupp = { ...base, readings: [pressure(10, 250)] }
    expect(estimatePressure(t, REF + 120 * 60_000, 7, 50)?.bar).toBe(0)
    expect(estimatePressure(base, REF - 60_000, 7, 50)?.bar).toBe(300)
    expect(estimatePressure({ ...base, entryTime: '' }, REF, 7, 50)).toBeNull()
    expect(estimatePressure(base, REF, 0, 0)).toBeNull()
  })
})

/* A Druck recorded in the first minutes after the Eintritt, before any other reading, is the
 * Eingangsdruck asked for late — see EARLY_PRESSURE_CORRECTION_MS for the field reason. */
describe('earlyEntryCorrection', () => {
  const entryRow = { t: base.entryTime, bar: 300, kind: 'entry' as const }

  it('is a correction inside the window with no reading yet, and a measurement past it', () => {
    const t = { ...base, readings: [entryRow] }
    expect(earlyEntryCorrection(t, REF + 60_000)).toBe(true)
    expect(earlyEntryCorrection(t, REF + EARLY_PRESSURE_CORRECTION_MS)).toBe(true)
    expect(earlyEntryCorrection(t, REF + 5 * 60_000)).toBe(false)
  })

  it('is a measurement once any confirmed reading exists in this deployment', () => {
    const t = { ...base, lastPressureBar: 290, lastPressureTime: new Date(REF + 30_000).toISOString(),
      readings: [entryRow, { t: new Date(REF + 30_000).toISOString(), bar: 290, kind: 'pressure' as const }] }
    expect(earlyEntryCorrection(t, REF + 60_000)).toBe(false)
  })

  it('judges a re-deployed Trupp against its CURRENT run, not the first one', () => {
    const entry2 = new Date(REF + 60 * 60_000).toISOString()
    const t: Trupp = { ...base, entryTime: entry2, lastContactTime: entry2, readings: [
      entryRow, { t: new Date(REF + 10 * 60_000).toISOString(), bar: 250, kind: 'pressure' },
      { t: new Date(REF + 20 * 60_000).toISOString(), bar: 240, kind: 'exit' },
      { t: entry2, bar: 300, kind: 'entry' },
    ] }
    expect(earlyEntryCorrection(t, REF + 61 * 60_000)).toBe(true)
  })

  it('never applies to a Trupp without a cylinder, one not yet in, or one already out', () => {
    expect(earlyEntryCorrection({ ...base, kind: 'einfach', readings: [entryRow] }, REF + 60_000)).toBe(false)
    expect(earlyEntryCorrection({ ...base, entryTime: '', status: 'angemeldet' }, REF + 60_000)).toBe(false)
    expect(earlyEntryCorrection({ ...base, exitTime: new Date(REF + 30_000).toISOString(), status: 'raus' }, REF + 60_000)).toBe(false)
  })
})

describe('contactSeverity', () => {
  it('is silent, then amber from the interval, then critical after the Nachfrist', () => {
    expect(contactSeverity(0, 5, 60)).toBe(0) // fresh contact
    expect(contactSeverity(299, 5, 60)).toBe(0) // 4:59 — still silent
    expect(contactSeverity(300, 5, 60)).toBe(1) // 5:00 — Kontakt fällig (amber)
    expect(contactSeverity(359, 5, 60)).toBe(1) // 5:59 — still amber
    expect(contactSeverity(360, 5, 60)).toBe(2) // 6:00 — überfällig alarm
    expect(contactSeverity(null, 5, 60)).toBe(0) // not in the field
  })
})

describe('pressureAlarm (Alarmdruck)', () => {
  it('is silent above the Alarmdruck and fires at or below it', () => {
    expect(pressureAlarm(300, 100)).toBe(false)
    expect(pressureAlarm(101, 100)).toBe(false) // one bar above – still silent
    expect(pressureAlarm(100, 100)).toBe(true) // exactly the Alarmdruck
    expect(pressureAlarm(98, 100)).toBe(true) // the reported case: the Schätzung crossed it
    expect(pressureAlarm(0, 100)).toBe(true)
  })

  it('treats an unknown or non-finite pressure as silent rather than as empty', () => {
    expect(pressureAlarm(null, 100)).toBe(false)
    expect(pressureAlarm(Number.NaN, 100)).toBe(false)
  })

  it('lets a station switch the threshold off with 0, without a special case in the caller', () => {
    expect(pressureAlarm(0, 0)).toBe(false)
    expect(pressureAlarm(50, 0)).toBe(false)
  })
})

describe('fmtClock', () => {
  it('formats seconds as m:ss and handles unknown', () => {
    expect(fmtClock(0)).toBe('0:00')
    expect(fmtClock(65)).toBe('1:05')
    expect(fmtClock(600)).toBe('10:00')
    expect(fmtClock(null)).toBe('–:––')
  })
})

/* The ONE tier. It exists because the board and the app-wide alarm disagreed: from 10.08. the
 * Alarmdruck sounded the tone and reddened the TopBar chip while the Atemschutz card, its row,
 * the header badge and the «Dringlichkeit» sort still read the contact clock alone — so a Trupp
 * at 40 bar with a fresh Funkkontakt had the whole app screaming beside a green, unbadged card. */
describe('truppAlarm — one tier for tone, chip, card, row, badge and sort', () => {
  const live = (sinceContactSec: number | null, currentBar: number) => ({ sinceContactSec, currentBar })
  const doctrine = { alarmBar: 50, alarmBarRueckzug: 30 }

  it('is tier 2 with reason «pressure» at the Alarmdruck, whatever the contact clock says', () => {
    expect(truppAlarm({ status: 'aktiv' }, live(30, 40), 5, 60, doctrine))
      .toEqual({ sev: 2, reason: 'pressure', line: 50 })
  })

  it('pressure OUTRANKS an overdue contact — a radio check does not fix an empty cylinder', () => {
    const a = truppAlarm({ status: 'aktiv' }, live(9999, 40), 5, 60, doctrine)
    expect(a.sev).toBe(2)
    expect(a.reason).toBe('pressure')
  })

  it('holds a Trupp in Rückzug to the lower line (alarmBarFor)', () => {
    expect(truppAlarm({ status: 'rueckzug' }, live(30, 40), 5, 60, doctrine).reason).toBeNull()
    expect(truppAlarm({ status: 'rueckzug' }, live(30, 25), 5, 60, doctrine).reason).toBe('pressure')
  })

  it('has no amber half-step for pressure, but keeps the contact clock\'s', () => {
    expect(truppAlarm({ status: 'aktiv' }, live(5 * 60, 300), 5, 60, doctrine))
      .toEqual({ sev: 1, reason: 'contact', line: 50 })
  })

  it('is silent for a Trupp that is not in the field — no clock, no cylinder watched', () => {
    expect(truppAlarm({ status: 'raus' }, live(null, 10), 5, 60, doctrine))
      .toEqual({ sev: 0, reason: null, line: null })
  })

  it('a configured 0 switches the pressure line off without a special case', () => {
    expect(truppAlarm({ status: 'aktiv' }, live(30, 0), 5, 60, { alarmBar: 0 }).sev).toBe(0)
  })
})

describe('peakAtemschutzAlarm — the Alarmdruck reaches the app-wide surfaces too', () => {
  const REF = Date.parse('2026-08-10T12:00:00Z')
  const inField = (over: Partial<Trupp>): Trupp => ({
    id: 'T1', name: 'Angriff 1', entryPressureBar: 300, entryTime: '2026-08-10T11:58:00Z',
    lastContactTime: '2026-08-10T11:59:30Z', status: 'aktiv', ...over,
  })

  it('raises tier 2 for a Trupp at the Alarmdruck, even with a fresh Funkkontakt', () => {
    // it was on the card and nowhere else: nobody who was not looking at the board heard about it
    const r = peakAtemschutzAlarm([inField({ lastPressureBar: 100 })], REF, 10, 60, 100)
    expect(r.peak).toBe(2)
    expect(r.urgent?.reason).toBe('pressure')
    expect(r.urgent?.bar).toBe(100)
  })

  it('stays silent above the Alarmdruck', () => {
    expect(peakAtemschutzAlarm([inField({ lastPressureBar: 110 })], REF, 10, 60, 100).peak).toBe(0)
  })

  it('points at the Trupp with the LEAST air left when two are below it', () => {
    const r = peakAtemschutzAlarm(
      [inField({ id: 'a', name: 'A', lastPressureBar: 90 }), inField({ id: 'b', name: 'B', lastPressureBar: 60 })],
      REF, 10, 60, 100,
    )
    expect(r.urgent?.name).toBe('B')
    expect(r.severities).toEqual({ a: 2, b: 2 })
  })

  it('gives the one-slot app-wide warning to Alarmdruck ahead of missed contact', () => {
    const r = peakAtemschutzAlarm(
      [
        inField({ id: 'contact', name: 'Kontakt', lastContactTime: '2026-08-10T11:40:00Z' }),
        inField({ id: 'pressure', name: 'Druck', lastPressureBar: 100 }),
      ],
      REF, 5, 60, 100,
    )
    expect(r.urgent).toMatchObject({ id: 'pressure', reason: 'pressure', bar: 100 })
    expect(r.severities).toEqual({ contact: 2, pressure: 2 })
  })

  it('leaves the contact clock alone when no Alarmdruck is configured', () => {
    expect(peakAtemschutzAlarm([inField({ lastPressureBar: 10 })], REF, 10, 60).peak).toBe(0)
  })
})

describe('peakAtemschutzAlarm', () => {
  const at = (sinceContactMin: number, over: Partial<Trupp> = {}): Trupp => ({
    ...base,
    lastContactTime: new Date(REF - sinceContactMin * 60_000).toISOString(),
    entryTime: new Date(REF - Math.max(sinceContactMin, 1) * 60_000).toISOString(),
    ...over,
  })

  it('is silent when no Trupp is near the interval', () => {
    expect(peakAtemschutzAlarm([at(1)], REF, 5, 60)).toEqual({ peak: 0, urgent: null, severities: {} })
    expect(peakAtemschutzAlarm([], REF, 5, 60)).toEqual({ peak: 0, urgent: null, severities: {} })
  })

  it('reports the per-Trupp tier for the surfaces that draw a Trupp elsewhere (hose lines)', () => {
    const r = peakAtemschutzAlarm([{ ...at(1), id: 'quiet' }, { ...at(5), id: 'due' }, { ...at(7), id: 'over' }], REF, 5, 60)
    // only non-zero tiers ride along, so the map re-renders on a real transition and not per tick
    expect(r.severities).toEqual({ due: 1, over: 2 })
  })

  it('flags tier 1 (fällig) from the interval mark and names the Trupp', () => {
    const r = peakAtemschutzAlarm([{ ...at(5), name: 'Angriff' }], REF, 5, 60) // 5:00 — fällig, Nachfrist running
    expect(r.peak).toBe(1)
    // contactAt anchors the chip's self-ticking clock (the state object stays reference-stable)
    expect(r.urgent).toMatchObject({ name: 'Angriff', severity: 1, sinceContactSec: 300, contactAt: REF - 300_000 })
  })

  it('flags tier 2 (überfällig) past interval + Nachfrist', () => {
    const r = peakAtemschutzAlarm([at(6)], REF, 5, 60) // 6:00 ≥ 5:00 interval + 60 s Nachfrist
    expect(r.peak).toBe(2)
    expect(r.urgent?.severity).toBe(2)
  })

  it('picks the worst, longest-waiting Trupp as urgent', () => {
    const r = peakAtemschutzAlarm(
      [{ ...at(5), id: 'a', name: 'Warn' }, { ...at(7), id: 'b', name: 'Over' }, { ...at(6), id: 'c', name: 'OverLess' }],
      REF, 5, 60,
    )
    expect(r.peak).toBe(2)
    expect(r.urgent?.name).toBe('Over') // tier 2 beats tier 1; among tier-2 the longest wins
  })

  it('ignores Trupps not in the field (angemeldet / raus)', () => {
    expect(peakAtemschutzAlarm([at(9, { status: 'raus', exitTime: base.entryTime })], REF, 5, 60).peak).toBe(0)
    expect(peakAtemschutzAlarm([at(9, { status: 'angemeldet' })], REF, 5, 60).peak).toBe(0)
  })
})

describe('truppInField / anyTruppInField (1 Hz tick gate)', () => {
  it('is true for an entered, still-in Trupp', () => {
    expect(truppInField(base)).toBe(true) // aktiv, entryTime set, no exit
    expect(truppInField({ ...base, status: 'rueckzug' })).toBe(true)
    expect(truppInField({ ...base, status: 'ueberfaellig' })).toBe(true)
  })

  it('is false before entry, after exit, or with no entry time', () => {
    expect(truppInField({ ...base, status: 'angemeldet', entryTime: '' })).toBe(false)
    expect(truppInField({ ...base, status: 'raus', exitTime: base.entryTime })).toBe(false)
    expect(truppInField({ ...base, exitTime: base.entryTime })).toBe(false) // exit set beats a stale status
    expect(truppInField({ ...base, entryTime: '' })).toBe(false)
  })

  it('anyTruppInField gates the tick: off when empty or all out, on when one is in', () => {
    expect(anyTruppInField([])).toBe(false)
    expect(anyTruppInField([{ ...base, status: 'raus', exitTime: base.entryTime }])).toBe(false)
    expect(anyTruppInField([{ ...base, status: 'angemeldet', entryTime: '' }])).toBe(false)
    expect(anyTruppInField([
      { ...base, id: 'a', status: 'raus', exitTime: base.entryTime },
      { ...base, id: 'b', status: 'aktiv' },
    ])).toBe(true)
  })
})

/* The Abschluss asks a different question than the alarm does: not «whose cylinder am I
 * watching» but «is anybody still on the record as being out there» — so a work squad counts
 * here where it deliberately does not count for the tick above. */
describe('truppStillDeployed (the Abschluss question)', () => {
  const plain: Trupp = { ...base, kind: 'einfach', entryPressureBar: 0, lowestBar: 0 }

  it('counts a Trupp that went in and never came back, Atemschutz or not', () => {
    expect(truppStillDeployed(base)).toBe(true)
    expect(truppStillDeployed({ ...base, status: 'rueckzug' })).toBe(true)
    // …and this is the one that separates it from truppInField
    expect(truppStillDeployed(plain)).toBe(true)
    expect(truppInField(plain)).toBe(false)
  })

  it('is false for one that never went in, or that was reported out', () => {
    expect(truppStillDeployed({ ...base, status: 'angemeldet', entryTime: '' })).toBe(false)
    expect(truppStillDeployed({ ...base, status: 'raus', exitTime: base.entryTime })).toBe(false)
    expect(truppStillDeployed({ ...base, exitTime: base.entryTime })).toBe(false)
  })
})

describe('entryPressureConfirmed — an Eingangsdruck set on purpose', () => {
  const at = (m: number) => new Date(REF + m * 60_000).toISOString()
  it('is false for the untouched default, true for a measured run start or the Anmeldung before it', () => {
    expect(entryPressureConfirmed({ readings: [{ t: at(0), bar: 300, kind: 'entry' }] })).toBe(false)
    expect(entryPressureConfirmed({ readings: [{ t: at(0), bar: 250, kind: 'entry', measured: true }] })).toBe(true)
    expect(entryPressureConfirmed({ readings: [
      { t: at(0), bar: 250, kind: 'registered', measured: true },
      { t: at(0), bar: 250, kind: 'crew', crew: { name: 'A', members: [] } },
      { t: at(1), bar: 250, kind: 'entry' },
    ] })).toBe(true)
  })

  it('belongs to the running deployment only', () => {
    expect(entryPressureConfirmed({ readings: [
      { t: at(0), bar: 250, kind: 'entry', measured: true },
      { t: at(20), bar: 120, kind: 'exit' },
      { t: at(30), bar: 300, kind: 'entry' },
    ] })).toBe(false)
  })

  it('closes the early-correction window', () => {
    const t: Trupp = { ...base, readings: [{ t: base.entryTime, bar: 250, kind: 'entry', measured: true }] }
    expect(earlyEntryCorrection(t, REF + 60_000)).toBe(false)
    expect(earlyEntryCorrection({ ...t, readings: [{ t: base.entryTime, bar: 300, kind: 'entry' }] }, REF + 60_000)).toBe(true)
  })
})

describe('isStandDownExit — «nicht eingesetzt» is never an «Austritt»', () => {
  const at = (m: number) => new Date(REF + m * 60_000).toISOString()
  it('is a stand-down only when the run opened with an Anmeldung and never went in', () => {
    const standDown = [
      { t: at(0), bar: 300, kind: 'registered' as const },
      { t: at(0), bar: 300, kind: 'crew' as const, crew: { name: 'A', members: [] } },
      { t: at(5), bar: 300, kind: 'exit' as const },
    ]
    expect(isStandDownExit(standDown, 2)).toBe(true)
    const real = [{ t: at(0), bar: 300, kind: 'registered' as const }, { t: at(1), bar: 300, kind: 'entry' as const }, { t: at(9), bar: 120, kind: 'exit' as const }]
    expect(isStandDownExit(real, 2)).toBe(false)
    expect(isStandDownExit(real, 1)).toBe(false)
  })
})

describe('truppStillRegistered (the Abschluss asks about the crew that stood ready)', () => {
  const ready: Trupp = { ...base, status: 'angemeldet', entryTime: '', lastContactTime: '', auftrag: 'sichern' }

  it('counts an Atemschutz-Trupp still angemeldet, and nothing else', () => {
    expect(truppStillRegistered(ready)).toBe(true)
    expect(truppStillRegistered(base)).toBe(false)
    expect(truppStillRegistered({ ...ready, status: 'raus' })).toBe(false)
  })

  it('leaves out a crew parked as Reserve after an earlier sortie — it WAS inside', () => {
    expect(truppStillRegistered({ ...ready, readings: [
      { t: '2026-06-21T10:00:00Z', bar: 300, kind: 'entry' },
      { t: '2026-06-21T10:20:00Z', bar: 120, kind: 'exit' },
      { t: '2026-06-21T10:30:00Z', bar: 300, kind: 'registered' },
    ] })).toBe(false)
  })

  it('leaves out a work squad and a card taken off the board', () => {
    expect(truppStillRegistered({ ...ready, kind: 'einfach' })).toBe(false)
    expect(truppStillRegistered({ ...ready, removedAt: '2026-06-21T10:05:00Z' })).toBe(false)
  })
})

describe('truppFieldsOf — an edit that changes one thing', () => {
  it('hands the Trupp back as the form would, with the one override', () => {
    const t: Trupp = { ...base, members: ['Meier'], auftrag: 'loeschen', ziel: '2. OG', lineNo: 3, funkkanal: 11, equipment: ['wbk'], color: '#e8392b' }
    expect(truppFieldsOf(t, { auftrag: 'sichern' })).toEqual({
      name: 'Müller', members: ['Meier'], auftrag: 'sichern', ziel: '2. OG', lineNo: 3, funkkanal: 11,
      pressure: 300, leaderPersonId: undefined, memberPersonIds: undefined, kind: undefined, equipment: ['wbk'],
    })
  })
})

describe('truppEditPatch / truppFieldGroupsChanged — an edit writes only what it touched', () => {
  const t: Trupp = { ...base, members: ['Meier'], auftrag: 'loeschen', ziel: 'UG', lineNo: 2, funkkanal: 11, equipment: ['wbk'] }

  it('names the groups that differ, reading absent, empty and whitespace as one', () => {
    const f = truppFieldsOf(t)
    expect(truppFieldGroupsChanged(f, { ...f })).toEqual([])
    expect(truppFieldGroupsChanged(f, { ...f, ziel: ' UG ' })).toEqual([])
    expect(truppFieldGroupsChanged(f, { ...f, auftrag: 'retten', equipment: [] })).toEqual(['auftrag', 'equipment'])
    // the form re-linking a typed name to the roster is not a crew change
    expect(truppFieldGroupsChanged(f, { ...f, leaderPersonId: 'p9' })).toEqual([])
    expect(truppFieldGroupsChanged(f, { ...f, members: ['Meier', 'Huber'] })).toEqual(['crew'])
    expect(truppFieldGroupsChanged({ ...f, kind: undefined }, { ...f, kind: 'atemschutz' })).toEqual([])
  })

  it('keeps a change another device made to a field this form did not touch', () => {
    const now: Trupp = { ...t, auftrag: 'retten', ziel: 'UG West' } // saved on phone A
    const form = { ...truppFieldsOf(t), equipment: ['wbk', 'retthaube'] } // phone B ticked a chip
    const out = truppEditPatch(now, form, ['equipment'])
    expect(out).toMatchObject({ auftrag: 'retten', ziel: 'UG West', equipment: ['wbk', 'retthaube'] })
  })
})

describe('entryPressureAsks — the ONE plausibility question', () => {
  const d = { entryPressureMin: 270, defaultPressureBar: 300 }

  it('asks below the station minimum, never at or above it, and never with no upper bound', () => {
    expect(entryPressureAsks(180, d)).toBe(true)
    expect(entryPressureAsks(260, d)).toBe(true)
    expect(entryPressureAsks(270, d)).toBe(false)
    expect(entryPressureAsks(320, d)).toBe(false)
  })

  it('is off at 0, and never asks about the station’s own default or about no reading', () => {
    expect(entryPressureAsks(180, { ...d, entryPressureMin: 0 })).toBe(false)
    expect(entryPressureAsks(200, { entryPressureMin: 270, defaultPressureBar: 200 })).toBe(false)
    expect(entryPressureAsks(0, d)).toBe(false)
  })
})

// ⚠️ 03.09.: every automatic Atemschutz row named the Truppführer and nobody else, so the
// record said «Trupp Fabich Mischa überfällig» while two people were inside — and a genuine
// one-man Trupp (Eichenberger) was indistinguishable from a pair whose second member had never
// been entered. Both printed one name.
describe('truppLogName — the number in front of the crew (12.09.)', () => {
  const t = { no: 2, name: 'Fabich Mischa', members: ['Dürring Jan'] }
  it('names the crew behind the number on a safety row, the leader alone on a housekeeping one', () => {
    expect(truppLogName(t)).toBe('2 (Fabich Mischa / Dürring Jan)')
    expect(truppLogName(t, 'leader')).toBe('2 (Fabich Mischa)')
  })
  it('prints the bare number when no name was ever entered, and the old form without a number', () => {
    expect(truppLogName({ no: 4, name: '' })).toBe('4')
    expect(truppLogName({ name: 'Fabich Mischa', members: ['Dürring Jan'] }, 'leader')).toBe('Fabich Mischa')
  })
})

describe('truppLogName — who a Verlauf row about this Trupp is about', () => {
  it('names the whole crew, leader first', () => {
    expect(truppLogName({ name: 'Fabich Mischa', members: ['Dürring Jan'] })).toBe('Fabich Mischa / Dürring Jan')
  })

  it('invents nobody: a Trupp with no members recorded is exactly its own name', () => {
    expect(truppLogName({ name: 'Eichenberger Bastian' })).toBe('Eichenberger Bastian')
    expect(truppLogName({ name: 'Eichenberger Bastian', members: [] })).toBe('Eichenberger Bastian')
  })

  it('does not print the Truppführer twice when the crew list repeats them', () => {
    expect(truppLogName({ name: 'Probst Tristan', members: ['Probst Tristan', 'Degen Florian'] }))
      .toBe('Probst Tristan / Degen Florian')
  })

  it('drops blanks rather than printing an empty slot', () => {
    expect(truppLogName({ name: 'Schiely Silvan', members: ['  ', 'Meier Alessandro'] }))
      .toBe('Schiely Silvan / Meier Alessandro')
    expect(truppLogName({})).toBe('')
  })

  /* ⚠️ It marks NOBODY (reverted 04.09., same day). Who leads the Trupp is real and the record
   * has to say it — but as the Gruppenführer's Funktion («AS-GF», lib/roleAssignment ·
   * truppRoleNote), which the Verlauf appends to his first mention on its own. A «GF » written
   * into this string would have arrived twice over on the same name. */
  it('writes plain names — the Gruppenführer is marked by his Funktion, not in here', () => {
    expect(truppLogName({ name: 'Brunner Thomas', members: ['Müller Hans'] }))
      .toBe('Brunner Thomas / Müller Hans')
  })
})

/* ── «In diesen Trupp verschieben» (11.09., user report) ────────────────────────────────────
 * The double-assignment warning used to be a dead end. What it now offers is one tap out of the
 * OTHER Trupp — and the whole safety question is which other Trupps that may be done to. */
describe('truppCrewWithout / truppTransferState — moving somebody out of the Trupp that holds them', () => {
  const pair: Trupp = { ...base, status: 'angemeldet', entryTime: '', lastContactTime: '',
    name: 'Müller', members: ['Frei', 'Amrein'], leaderPersonId: 'p1', memberPersonIds: ['p2', 'p3'] }

  it('takes an AdF out and leaves the rest of the crew as it was', () => {
    expect(truppCrewWithout(pair, 'p2')).toEqual({
      name: 'Müller', members: ['Amrein'], leaderPersonId: 'p1', memberPersonIds: ['p3'], who: 'Frei',
    })
  })

  // the Trupp's name IS its Gruppenführer (types · Trupp.name), so handing the leader over
  // promotes the next member — the same thing dragging a name up the form does
  it('promotes the next member when the Gruppenführer is the one being moved', () => {
    expect(truppCrewWithout(pair, 'p1')).toEqual({
      name: 'Frei', members: ['Amrein'], leaderPersonId: 'p2', memberPersonIds: ['p3'], who: 'Müller',
    })
  })

  it('refuses to empty a Trupp — that is a deletion, not a transfer', () => {
    const solo: Trupp = { ...pair, members: [], memberPersonIds: [] }
    expect(truppCrewWithout(solo, 'p1')).toBeNull()
    expect(truppTransferState(solo, 'p1')).toBe('blocked')
  })

  it('says nothing to move for somebody who is not in it at all', () => {
    expect(truppCrewWithout(pair, 'pX')).toBeNull()
    expect(truppTransferState(pair, 'pX')).toBe('blocked')
    expect(truppTransferState(undefined, 'p1')).toBe('blocked')
  })

  it('allows the move out of a Trupp that is only registered, or already out', () => {
    expect(truppTransferState(pair, 'p2')).toBe('ready')
    expect(truppTransferState({ ...pair, status: 'raus', entryTime: '2026-06-21T10:00:00Z',
      exitTime: '2026-06-21T10:40:00Z' }, 'p2')).toBe('ready')
  })

  /* ⚠️ …and NEVER out of a crew that is still out there. Its Eintritt is stamped, its Kontaktuhr
   * is running, and the Atemschutzüberwachung is watching exactly these people — rewriting who is
   * in it from another Trupp's form would leave that watch standing for a crew that never went in
   * that way. The warning keeps its sentence there and says so instead. */
  it('refuses the move while that Trupp is deployed', () => {
    expect(truppTransferState({ ...pair, status: 'aktiv', entryTime: '2026-06-21T10:00:00Z' }, 'p2'))
      .toBe('deployed')
  })
})

describe('truppNeverDeployed', () => {
  it('is true only for a closed Trupp that never went under PA', () => {
    // the Sicherungstrupp that was stood down: registered, closed, no entry
    expect(truppNeverDeployed({ ...base, status: 'raus', entryTime: '', exitTime: '2026-06-21T11:00:00Z' })).toBe(true)
  })

  it('is false for a Trupp that came out of the field, and while it is still registered', () => {
    expect(truppNeverDeployed({ ...base, status: 'raus', exitTime: '2026-06-21T11:00:00Z' })).toBe(false)
    expect(truppNeverDeployed({ ...base, status: 'angemeldet', entryTime: '' })).toBe(false)
    expect(truppNeverDeployed({ ...base, status: 'aktiv' })).toBe(false)
  })
})

// ⚠️ The second threshold, and the one half of the 27.07. decision that was reopened on purpose:
// a Trupp in Rückzug has already been told to come out, so holding it to the same turn-back
// pressure means the card warns for the whole walk back — which is how a warning stops meaning
// anything. Below the Rückzug line it speaks up again: that is a crew taking too long to get out.
describe('alarmBarFor', () => {
  const dz = { alarmBar: 100, alarmBarRueckzug: 50 }

  it('holds a working Trupp to the Alarmdruck and one on its way out to the lower line', () => {
    expect(alarmBarFor({ status: 'aktiv' }, dz)).toBe(100)
    expect(alarmBarFor({ status: 'ueberfaellig' }, dz)).toBe(100)
    expect(alarmBarFor({ status: 'rueckzug' }, dz)).toBe(50)
  })

  it('falls back to the one threshold when a station configured none', () => {
    expect(alarmBarFor({ status: 'rueckzug' }, { alarmBar: 100 })).toBe(100)
  })

  it('is what decides the cross-surface alarm, not the status alone', () => {
    const base = {
      id: 't1', name: 'Keller Anna', entryPressureBar: 300, entryTime: '2026-08-18T10:00:00Z',
      lastContactTime: new Date().toISOString(), lowestBar: 80, lastPressureBar: 80, readings: [],
    }
    const now = Date.now()
    // 80 bar: below the working line, above the Rückzug one
    const working = peakAtemschutzAlarm([{ ...base, status: 'aktiv' }], now, 5, 60, 100, 50)
    const leaving = peakAtemschutzAlarm([{ ...base, status: 'rueckzug' }], now, 5, 60, 100, 50)
    expect(working.peak).toBe(2)
    expect(working.urgent?.reason).toBe('pressure')
    expect(leaving.peak).toBe(0)
  })
})

/* ── Trupps WITHOUT Atemschutz (types · TruppKind, 03.09.) ─────────────────────────────────────
 * The board grew a second section for plain work squads. Everything in this module is about
 * cylinders and contact intervals, so none of it may apply to one — and the gate sits in exactly
 * two places (`isAtemschutzTrupp` reading the discriminator, `deriveTruppLive` refusing to start
 * a contact clock). These tests pin that the whole alarm path inherits it. */
describe('a Trupp without Atemschutz', () => {
  const plain: Trupp = { ...base, kind: 'einfach', entryPressureBar: 0, lowestBar: 0 }

  it('resolves an ABSENT kind as Atemschutz — no record written before 03.09. changes meaning', () => {
    expect(isAtemschutzTrupp(base)).toBe(true)
    expect(isAtemschutzTrupp({ kind: 'atemschutz' })).toBe(true)
    expect(isAtemschutzTrupp({ kind: 'einfach' })).toBe(false)
  })

  it('keeps an UNKNOWN kind under monitoring — only an explicit einfach is exempt (audit F01)', () => {
    const typo = { ...base, kind: 'atemschut' } as unknown as Trupp
    expect(isAtemschutzTrupp(typo)).toBe(true)
    expect(deriveTruppLive(typo, REF + 60 * 60_000, 5, 60).overdue).toBe(true)
  })

  it('runs an Einsatzzeit but no contact clock, and can never overlay to ueberfaellig', () => {
    // an hour past the interval + Nachfrist — a PA Trupp would be überfällig long since
    const live = deriveTruppLive(plain, REF + 60 * 60_000, 5, 60)
    expect(live.elapsedSec).toBe(3600) // the row's «Einsatzzeit» still counts
    expect(live.sinceContactSec).toBeNull()
    expect(live.overdue).toBe(false)
    expect(live.status).toBe('aktiv')
    // …and the PA Trupp beside it, same times, still escalates
    expect(deriveTruppLive(base, REF + 60 * 60_000, 5, 60).status).toBe('ueberfaellig')
  })

  it('is silent in truppAlarm even at 0 bar and an hour out of contact', () => {
    const now = REF + 60 * 60_000
    const live = deriveTruppLive(plain, now, 5, 60)
    expect(truppAlarm(plain, live, 5, 60, { alarmBar: 100, alarmBarRueckzug: 50 })).toEqual({
      sev: 0, reason: null, line: null,
    })
  })

  it('never reaches the cross-surface alarm (tone, TopBar chip, NavRail dot)', () => {
    const state = peakAtemschutzAlarm([plain], REF + 60 * 60_000, 5, 60, 100, 50)
    expect(state.peak).toBe(0)
    expect(state.urgent).toBeNull()
    expect(state.severities).toEqual({})
  })

  it('does not arm the app-wide 1 Hz tick on its own', () => {
    expect(truppInField(plain)).toBe(false)
    expect(anyTruppInField([plain])).toBe(false)
    // one PA Trupp in the field is still enough to arm it
    expect(anyTruppInField([plain, base])).toBe(true)
  })
})

describe('fmtElapsedFull — long durations read as time, not as raw minutes', () => {
  it('keeps the clock shape below the hour and rolls to h:mm:ss past it', () => {
    expect(fmtElapsedFull(0)).toBe('0:00')
    expect(fmtElapsedFull(59 * 60 + 59)).toBe('59:59')
    expect(fmtElapsedFull(3600)).toBe('1:00:00')
    expect(fmtElapsedFull(2 * 3600 + 12 * 60 + 27)).toBe('2:12:27')
  })

  // the 08.09. field shot: a record that ran across shifts printed «7936:27»
  it('stops pretending to tick past a day', () => {
    expect(fmtElapsedFull(7936 * 60 + 27)).toBe('5 d 12 h')
    expect(fmtElapsedFull(null)).toBe('–:––')
  })
})


/* Staging r4: after a close and a reopen, every crew inside read «Alarmdruck … laut Schätzung
 * erreicht» — the projection ran through the whole hour the Einsatz stood closed. Time spent
 * closed is not time under PA. */
describe('estimatePressure · time spent closed does not count', () => {
  const at = (min: number) => new Date(Date.parse('2026-09-25T12:00:00Z') + min * 60_000).toISOString()
  const base = {
    id: 't', name: 'Tst', status: 'aktiv', entryPressureBar: 300, entryTime: at(0), lastContactTime: at(0),
    readings: [{ t: at(10), bar: 250, kind: 'pressure' as const }],
  } as unknown as Trupp
  const now = Date.parse(at(75))

  it('projects only the time the Einsatz ran: 10 min before the close + 5 after the reopen', () => {
    const paused = { ...base, pausedFrom: at(20), contactRestartedAt: at(70) }
    const open = estimatePressure(base, now, 6.8, 40)!
    const withPause = estimatePressure(paused, now, 6.8, 40)!
    // 5 bar/min measured: the running view projects 65 min, the paused one 15 min
    expect(open.bar).toBe(0)
    expect(withPause.bar).toBe(250 - 5 * 15)
  })

  it('a reading taken after the reopen rates over running time only', () => {
    const paused = { ...base, pausedFrom: at(20), contactRestartedAt: at(70), readings: [{ t: at(72), bar: 240, kind: 'pressure' as const }] }
    // 60 bar over 72 min wall clock — but 22 min of it under PA
    expect(estimatePressure(paused, Date.parse(at(72)), 6.8, 40)!.rateBarPerMin).toBeCloseTo(60 / 22, 5)
  })
})

// staging r4
describe('fmtElapsedWithUnit — a duration that says it is one', () => {
  it('carries its unit, so «23:39» is never read as a clock time', () => {
    expect(fmtElapsedWithUnit(23 * 60 + 39)).toBe('23:39 min')
    expect(fmtElapsedWithUnit(3600 + 125)).toBe('1:02:05 h')
    expect(fmtElapsedWithUnit(2 * 86_400 + 3 * 3600)).toBe('2 d 3 h')
    expect(fmtElapsedWithUnit(null)).toBe('–:––')
  })
})

// F1, 08.10.2026
describe('the Atemschutznotfall', () => {
  const N = '2026-06-21T10:04:00Z'
  const live = (t: Trupp, now: number) => deriveTruppLive(t, now, 5, 60)
  const doctrine = { alarmBar: 100, alarmBarRueckzug: 50 }

  it('is tier 2 with its own reason, ahead of a fresh Kontakt, a low Druck and an overdue clock', () => {
    const fresh: Trupp = { ...base, notfallAt: N, lastContactTime: N }
    const low: Trupp = { ...base, notfallAt: N, lastPressureBar: 40 }
    for (const t of [fresh, low]) {
      expect(truppAlarm(t, live(t, REF + 20 * 60_000), 5, 60, doctrine)).toMatchObject({ sev: 2, reason: 'notfall' })
    }
  })

  it('stays loud for a crew already reported out — it ends only by «Notfall beendet»', () => {
    const out: Trupp = { ...base, notfallAt: N, status: 'raus', exitTime: '2026-06-21T10:06:00Z' }
    expect(truppAlarm(out, live(out, REF + 7 * 60_000), 5, 60, doctrine).reason).toBe('notfall')
    // …but a card taken off the board is in none
    expect(truppInNotfall({ ...out, removedAt: '2026-06-21T10:08:00Z' })).toBe(false)
  })

  it('takes the TopBar chip from every other alarm, ticking from the trigger', () => {
    const now = REF + 30 * 60_000
    const overdue: Trupp = { ...base, id: 'od', name: 'Lang' } // 30 min without contact
    const low: Trupp = { ...base, id: 'lo', name: 'Tief', lastPressureBar: 30, lastContactTime: '2026-06-21T10:29:00Z' }
    const nf: Trupp = { ...base, id: 'nf', name: 'Not', notfallAt: '2026-06-21T10:28:00Z', lastContactTime: '2026-06-21T10:29:30Z' }
    const s = peakAtemschutzAlarm([overdue, low, nf], now, 5, 60, 100, 50)
    expect(s.peak).toBe(2)
    expect(s.urgent).toMatchObject({ id: 'nf', reason: 'notfall', sinceContactSec: 120, contactAt: Date.parse('2026-06-21T10:28:00Z') })
    expect(s.severities).toEqual({ od: 2, lo: 2, nf: 2 })
  })

  it('is offered on an Atemschutz-Trupp inside only, and not twice', () => {
    expect(notfallOffered(base)).toBe(true)
    expect(notfallOffered({ ...base, status: 'rueckzug' })).toBe(true)
    expect(notfallOffered({ ...base, notfallAt: N })).toBe(false)
    expect(notfallOffered({ ...base, status: 'angemeldet', entryTime: '' })).toBe(false)
    expect(notfallOffered({ ...base, status: 'raus', exitTime: N })).toBe(false)
    expect(notfallOffered({ ...base, kind: 'einfach' })).toBe(false)
  })

  it('knows a READY Sicherungstrupp exactly as the board models one — «Sichern», under PA, angemeldet', () => {
    const ready: Trupp = { ...base, id: 's1', auftrag: 'sichern', status: 'angemeldet', entryTime: '', lastContactTime: '' }
    const others: Trupp[] = [
      { ...ready, id: 's2', auftrag: 'loeschen' },
      { ...ready, id: 's3', kind: 'einfach' },
      { ...ready, id: 's4', removedAt: N },
      { ...ready, id: 's5', status: 'raus', exitTime: N },
    ]
    const sentIn: Trupp = { ...ready, id: 's6', status: 'aktiv', entryTime: N, lastContactTime: N }
    expect(safetyReady([ready, ...others, sentIn]).map((t) => t.id)).toEqual(['s1'])
    expect(safetyInside([ready, ...others, sentIn]).map((t) => t.id)).toEqual(['s6'])
  })

  // FEEDBACK.1 (17.11.2026): the standing «Kein Sicherungstrupp» row names these
  it('names the PA crews inside while nobody stands ready – and nobody once one does, or in a Notfall', () => {
    const ready: Trupp = { ...base, id: 's1', auftrag: 'sichern', status: 'angemeldet', entryTime: '', lastContactTime: '' }
    const inside: Trupp = { ...base, id: 'a', auftrag: 'loeschen' }
    const plain: Trupp = { ...base, id: 'w', kind: 'einfach' }
    const out: Trupp = { ...base, id: 'o', status: 'raus', exitTime: N }
    expect(safetyMissing([inside, plain, out]).map((t) => t.id)).toEqual(['a'])
    expect(safetyMissing([inside, ready])).toEqual([])
    expect(safetyMissing([out, plain])).toEqual([])
    // a Sicherungstrupp sent in is not «uncovered»; a running Notfall has its own banner
    expect(safetyMissing([{ ...ready, status: 'aktiv', entryTime: N, lastContactTime: N }])).toEqual([])
    expect(safetyMissing([inside, { ...base, id: 'nf', notfallAt: N }])).toEqual([])
  })

  // owner, 30.10.2026 («Becomes Sicherung»): any other crew can be named, a busy one included
  it('offers every other Atemschutz-Trupp as Sicherungstrupp — bereit, then drin, then draussen', () => {
    const ready: Trupp = { ...base, id: 'b', auftrag: 'loeschen', status: 'angemeldet', entryTime: '', lastContactTime: '' }
    const c = safetyCandidates([
      { ...base, id: 'nf', notfallAt: N }, // the casualty itself
      { ...base, id: 'out', status: 'raus', exitTime: N },
      { ...base, id: 'in', auftrag: 'loeschen' },
      { ...base, id: 'rz', status: 'rueckzug' },
      ready,
      { ...ready, id: 'plain', kind: 'einfach' },
      { ...ready, id: 'gone', removedAt: N },
      { ...ready, id: 'siReady', auftrag: 'sichern' }, // already the Sicherungstrupp
      { ...base, id: 'siIn', auftrag: 'sichern' },
    ])
    expect({ ready: c.ready.map((t) => t.id), inside: c.inside.map((t) => t.id), out: c.out.map((t) => t.id) })
      .toEqual({ ready: ['b'], inside: ['in', 'rz'], out: ['out'] })
  })

  it('states what the record last KNEW — the Druck with its time, never a Schätzung', () => {
    const t: Trupp = { ...base, notfallAt: N, lastPressureBar: 180, lastPressureTime: '2026-06-21T10:02:00Z', lastContactTime: '2026-06-21T10:03:00Z', funkkanal: 11 }
    expect(notfallFacts(t, REF + 5 * 60_000)).toEqual({
      sinceSec: 60, bar: 180, barAt: '2026-06-21T10:02:00Z', barAgeSec: 180, contactAt: '2026-06-21T10:03:00Z', funkkanal: 11,
    })
    // never reported: the Eingangsdruck, no age
    expect(notfallFacts({ ...base, notfallAt: N }, REF + 5 * 60_000)).toMatchObject({ bar: 300, barAt: null, barAgeSec: null, funkkanal: null })
  })
})

/* The tag scan's «Verschieben und übernehmen» asks for several people at once (Sol review
 * 19.11.2026): two who may each leave alone may not leave together, and a Trupp that came out or
 * was deleted while the question was open is never rewritten. */
describe('truppGroupTransfer', () => {
  const two = (over: Partial<Trupp> = {}): Trupp => ({
    id: 'T9', name: 'Keller Anna', members: ['Frei Nina'], leaderPersonId: 'p1', memberPersonIds: ['p2'],
    entryPressureBar: 300, entryTime: '', lastContactTime: '', status: 'angemeldet', ...over,
  })

  it('lets one of a two-person crew go, not both', () => {
    expect(truppGroupTransfer(two(), ['p2']).state).toBe('ready')
    expect(truppGroupTransfer(two(), ['p1', 'p2']).state).toBe('blocked')
  })

  it('builds the second removal on the first', () => {
    const r = truppGroupTransfer(two({ members: ['Frei Nina', 'Amrein Patrick'], memberPersonIds: ['p2', 'p3'] }), ['p2', 'p3'])
    expect(r).toMatchObject({ state: 'ready', who: ['Frei Nina', 'Amrein Patrick'], crew: { name: 'Keller Anna', members: [] } })
  })

  it('never touches a Trupp that is out, deleted or inside', () => {
    expect(truppGroupTransfer(two({ status: 'raus' }), ['p2']).state).toBe('blocked')
    expect(truppGroupTransfer(two({ removedAt: '2026-11-19T10:00:00Z' }), ['p2']).state).toBe('blocked')
    expect(truppGroupTransfer(two({ status: 'aktiv', entryTime: '2026-11-19T10:00:00Z' }), ['p2']).state).toBe('deployed')
  })
})

// owner pick UX journeys M·12 (25.11.2026): the Kontakt tile says when the last Kontakt came from the link
describe('contactViaLink', () => {
  const T = (min: number) => new Date(Date.UTC(2026, 10, 25, 22, min)).toISOString()
  const inside = (readings: Trupp['readings']): Trupp => ({
    id: 'a', name: 'Weber Fabian', status: 'aktiv', entryPressureBar: 300, entryTime: T(0), lastContactTime: T(0), readings,
  })

  it('is the time of the newest clock-resetting row while it came from the link', () => {
    expect(contactViaLink(inside([{ t: T(0), bar: 300, kind: 'entry' }, { t: T(10), bar: 300, kind: 'contact', via: 'link' }]))).toBe(T(10))
    // a Druck from the link is a Kontakt too
    expect(contactViaLink(inside([{ t: T(0), bar: 300, kind: 'entry' }, { t: T(9), bar: 270, kind: 'pressure', via: 'link' }]))).toBe(T(9))
  })

  it('ends with the next Kontakt logged elsewhere, and is nothing out of the field', () => {
    const rows: Trupp['readings'] = [{ t: T(0), bar: 300, kind: 'entry' }, { t: T(10), bar: 300, kind: 'contact', via: 'link' }, { t: T(12), bar: 300, kind: 'contact' }]
    expect(contactViaLink(inside(rows))).toBeNull()
    // a crew row is not a Kontakt – it does not hide the link's
    expect(contactViaLink(inside([...rows.slice(0, 2), { t: T(11), bar: 300, kind: 'crew', crew: { name: 'x', members: [] } }]))).toBe(T(10))
    expect(contactViaLink({ ...inside(rows.slice(0, 2)), status: 'raus', exitTime: T(20) })).toBeNull()
  })

  it('ends with the upgrade to Atemschutz, which restarts the clock', () => {
    const rows: Trupp['readings'] = [{ t: T(0), bar: 300, kind: 'entry' }, { t: T(10), bar: 300, kind: 'contact', via: 'link' },
      { t: T(12), bar: 300, kind: 'paOff' }, { t: T(15), bar: 300, kind: 'paOn' }]
    expect(contactViaLink(inside(rows))).toBeNull()
  })
})
