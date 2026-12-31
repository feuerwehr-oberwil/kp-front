import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyAction, attendanceForPickedName, attendanceForTypedName, autoOpenTarget, captureJournalRows,
  isStaleAction, returnTimeConflict, saveAction, setAttendance, type AttendanceTarget, type CaptureAction, type CapturePerson, unsentLines,
} from './captureClient'
import { changedReportMetaLines, formatDateTime } from './report'
import { resetServerClock } from './serverClock'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from './format'
import type { AttendanceEntry } from '../types'
import type { Workspace } from './incidents'
import type { ReportMeta } from './workspace'

const NOW = '2026-07-08T14:00:00.000Z'

describe('setAttendance — one explicit button per state', () => {
  const ALARM = '2026-07-08T13:15:00.000Z'
  const LATER = '2026-07-08T15:00:00.000Z'
  const first = setAttendance(undefined, 'Meier', 'station', NOW, ALARM)!

  it('first Magazin / Vor Ort opens the block at the alarm time, not the tap (retro capture)', () => {
    expect(first).toMatchObject({ status: 'present', ort: 'station', displayNameSnapshot: 'Meier', intervals: [{ from: ALARM }] })
    expect(setAttendance(undefined, 'Meier', 'scene', NOW)).toMatchObject({ ort: 'scene', intervals: [{ from: NOW }] })
  })

  it('a move while present changes only the Ort', () => {
    const moved = setAttendance(first, 'Meier', 'scene', LATER)!
    expect(moved).toEqual({ ...first, ort: 'scene' })
    expect(setAttendance(moved, 'Meier', 'scene', LATER)).toBe(moved) // same Ort: nothing moves
  })

  it('Abmelden closes the block at the tap; a second Abmelden changes nothing', () => {
    const left = setAttendance(first, 'Meier', 'left', LATER)!
    expect(left).toMatchObject({ status: 'left', leftAt: LATER, intervals: [{ from: ALARM, to: LATER }] })
    expect(setAttendance(left, 'Meier', 'left', NOW)).toBe(left)
    expect(setAttendance(undefined, 'Meier', 'left', NOW)).toBeUndefined()
  })

  it('«Wieder da» opens a NEW block at the tap and keeps the old block and the Bemerkung', () => {
    const left = { ...setAttendance(first, 'Meier', 'left', LATER)!, note: 'Fahrer TLF' }
    const back = setAttendance(left, 'Meier', 'scene', '2026-07-08T16:00:00.000Z', ALARM)!
    expect(back).toMatchObject({
      status: 'present', ort: 'scene', note: 'Fahrer TLF', checkedInAt: ALARM,
      intervals: [{ from: ALARM, to: LATER }, { from: '2026-07-08T16:00:00.000Z' }],
    })
  })

  it('needs the missing departure on an old record before a return can open another block', () => {
    const legacy: AttendanceEntry = { status: 'left', checkedInAt: ALARM, displayNameSnapshot: 'Meier' }
    expect(setAttendance(legacy, 'Meier', 'scene', LATER)).toBe(legacy)
    expect(setAttendance({ ...legacy, leftAt: NOW }, 'Meier', 'scene', LATER)?.intervals)
      .toEqual([{ from: ALARM, to: NOW }, { from: LATER }])
  })

  it('does not open a return before the recorded departure', () => {
    const left = setAttendance(first, 'Meier', 'left', LATER)
    expect(setAttendance(left, 'Meier', 'scene', NOW)).toBe(left)
  })

  it('rejects a correction across a previous departure and gives the next selectable minute', () => {
    const end = '2026-07-08T14:00:31.000Z'
    const p1 = { ...first, intervals: [{ from: ALARM, to: end }, { from: LATER }] }
    expect(returnTimeConflict(p1, 1, NOW)).toBe(Date.parse(NOW) + 60_000)
    const ws = { attendance: { p1 } }
    expect(applyAction(ws, { kind: 'setTimes', personId: 'p1', index: 1, from: NOW }, LATER)).toEqual(ws)
  })

  it('accepts a missing arrival on a legacy present entry before checking out', () => {
    const e: AttendanceEntry = { status: 'present', displayNameSnapshot: 'Meier' }
    const ws = applyAction({ attendance: { p1: e } }, { kind: 'setTimes', personId: 'p1', from: ALARM }, NOW)
    const p1 = (ws.attendance as Record<string, AttendanceEntry>).p1
    expect(setAttendance(p1, 'Meier', 'left', NOW)?.intervals).toEqual([{ from: ALARM, to: NOW }])
  })

  it('Entfernen removes the entry', () => {
    expect(setAttendance(first, 'Meier', 'remove', NOW)).toBeUndefined()
  })
})

describe('applyAction', () => {
  it('touches only capture domains — foreign workspace keys pass through untouched', () => {
    const ws = { entities: [{ id: 'e1' }], drawings: [{ id: 'd1' }], attendance: {} }
    const next = applyAction(ws, { kind: 'setAttendance', personId: 'p1', name: 'Meier', target: 'station', expected: undefined }, NOW)
    expect(next.entities).toEqual([{ id: 'e1' }])
    expect(next.drawings).toEqual([{ id: 'd1' }])
    expect((next.attendance as Record<string, AttendanceEntry>).p1.status).toBe('present')
  })

  // ⚠️ 04.09.: without a stamp, an entry from the Bogen is indistinguishable from one the
  // Kommandoposten wrote — and a divergence row then cannot name its two sides.
  it('⚠️ stamps every attendance entry it changed as «vom Erfassungsbogen»', () => {
    const ws = { attendance: {} }
    const next = applyAction(ws, { kind: 'setAttendance', personId: 'p1', name: 'Meier', target: 'scene', expected: undefined }, NOW)
    expect((next.attendance as Record<string, AttendanceEntry>).p1.source).toBe('capture')
  })

  it('…and leaves an entry this action never touched alone — the stamp says who WROTE it', () => {
    const kp: AttendanceEntry = { status: 'present', displayNameSnapshot: 'Keller', source: 'kp' }
    const ws = { attendance: { p1: {}, p2: kp } as unknown as Record<string, AttendanceEntry> }
    const next = applyAction(ws, { kind: 'setAttendanceNote', personId: 'p1', note: 'Fahrer TLF' }, NOW)
    expect((next.attendance as Record<string, AttendanceEntry>).p2).toBe(kp)
  })

  it('setMeta patches reportMeta fields, preserving the rest', () => {
    const ws = { reportMeta: { summary: 'BMA' } }
    const next = applyAction(ws, { kind: 'setMeta', patch: { endedAt: NOW, kontaktperson: 'Frau Muster' } }, NOW)
    expect(next.reportMeta).toEqual({ summary: 'BMA', endedAt: NOW, kontaktperson: 'Frau Muster' })
  })

  it('setZeit edits one row of the list it is applied to, so another device\'s rows stand', () => {
    // the page loaded before the phone typed the TLF's Vor-Ort; saveAction re-reads, then applies
    const fresh = { reportMeta: { fahrzeuge: [{ id: 'tlf', vorOrt: NOW }], gruppen: [{ id: 'g1', alarmedAt: NOW }] } }
    let next = applyAction(fresh, { kind: 'setZeit', grid: 'fahrzeuge', id: 'dlk', iso: NOW }, NOW)
    next = applyAction(next, { kind: 'setZeit', grid: 'gruppen', id: 'g1', iso: null }, NOW)
    expect(next.reportMeta).toEqual({ fahrzeuge: [{ id: 'tlf', vorOrt: NOW }, { id: 'dlk', ausgerueckt: NOW, manual: true }] })
  })

  it.each<[string, CaptureAction, string | undefined]>([
    ['a corrected Angabe', { kind: 'setMeta', patch: { einsatzleiter: 'Meier Anna' } }, undefined],
    ['a corrected time', { kind: 'setZeit', grid: 'fahrzeuge', id: 'tlf', iso: NOW }, undefined],
    ['«Material: keine», which the paper does not print', { kind: 'setMeta', patch: { mittelConfirmedNone: true } }, NOW],
  ])('«Rapport erstellt» after %s', (_, action, reportMadeAt) => {
    const ws = { reportMeta: { einsatzleiter: 'Muster Anna', reportMadeAt: NOW } }
    expect(applyAction(ws, action, NOW).reportMeta).toHaveProperty('einsatzleiter')
    expect((applyAction(ws, action, NOW).reportMeta as ReportMeta).reportMadeAt).toBe(reportMadeAt)
  })

  it('a time correction that did not arrive names its times, so somebody can add them by hand', async () => {
    const [ALARM, LATER] = ['2026-09-20T16:45:00Z', '2026-09-20T18:00:00Z']
    const ws = { attendance: { p1: { status: 'present', checkedInAt: ALARM, displayNameSnapshot: 'Muster Urs' } } } as unknown as Workspace
    const [line] = await unsentLines(ws, { kind: 'setTimes', personId: 'p1', from: ALARM, to: LATER })
    expect(line).toContain('Muster Urs')
    expect(line).toContain(`von ${formatDateTime(ALARM)} bis ${formatDateTime(LATER)}`)
  })

  it('unsentLines names the vehicle the material came from', async () => {
    expect((await unsentLines({}, { kind: 'setMittel', label: 'Lüfter', unit: 'Stk', sourceId: 'tlf', sourceLabel: 'TLF', menge: 2 }))[0]).toMatch(/Lüfter.*\(TLF\)$/)
  })

  it('setTimes refines an existing entry and never creates one', () => {
    const ws = { attendance: { p1: { status: 'left', checkedInAt: NOW, leftAt: NOW, displayNameSnapshot: 'Meier' } } }
    const next = applyAction(ws, { kind: 'setTimes', personId: 'p1', to: '2026-07-08T15:30:00Z' }, NOW)
    const att = next.attendance as Record<string, AttendanceEntry>
    expect(att.p1.leftAt).toBe('2026-07-08T15:30:00Z')
    expect(att.p1.checkedInAt).toBe(NOW)
    const noop = applyAction({}, { kind: 'setTimes', personId: 'ghost', to: NOW }, NOW)
    expect(noop.attendance).toBeUndefined()
  })

  // a legacy entry (no `intervals`) must be correctable in place — the projection is written
  // back as a block, so the poster keeps working on data from before blocks existed
  it('setTimes upgrades a legacy pair into a block without moving the times', () => {
    const ws = { attendance: { p1: { status: 'left', checkedInAt: NOW, leftAt: NOW, displayNameSnapshot: 'Meier' } } }
    const next = applyAction(ws, { kind: 'setTimes', personId: 'p1', to: '2026-07-08T15:30:00Z' }, NOW)
    const att = next.attendance as Record<string, AttendanceEntry>
    expect(att.p1.intervals).toEqual([{ from: NOW, to: '2026-07-08T15:30:00Z' }])
  })

  it('setMittel appends a running total, no-ops on unchanged, keeps history', () => {
    let ws = applyAction(null, { kind: 'setMittel', label: 'Ölbinder', unit: 'Sack', menge: 2, by: 'Meier' }, NOW)
    expect((ws.mittel as unknown[]).length).toBe(1)
    // unchanged total → no new event
    const same = applyAction(ws, { kind: 'setMittel', label: 'Ölbinder', unit: 'Sack', menge: 2, by: 'Meier' }, '2026-07-08T14:05:00Z')
    expect((same.mittel as unknown[]).length).toBe(1)
    ws = applyAction(ws, { kind: 'setMittel', label: 'Ölbinder', unit: 'Sack', menge: 3, by: 'Huber' }, '2026-07-08T14:10:00Z')
    expect((ws.mittel as unknown[]).length).toBe(2)
  })

  it('setMittel with a source edits the SOURCED line, never the unsourced one (± stepper)', () => {
    // a KP-tablet line with a source and a capture line without one coexist per material
    let ws = applyAction(null, { kind: 'setMittel', materialId: 'luefter', label: 'Lüfter', unit: 'Stk', sourceId: 'tlf', sourceLabel: 'TLF', menge: 2, by: 'KP' }, NOW)
    ws = applyAction(ws, { kind: 'setMittel', materialId: 'luefter', label: 'Lüfter', unit: 'Stk', menge: 1, by: 'Meier' }, '2026-07-08T14:05:00Z')
    // stepping the sourced line down must key off material+unit+source
    ws = applyAction(ws, { kind: 'setMittel', materialId: 'luefter', label: 'Lüfter', unit: 'Stk', sourceId: 'tlf', sourceLabel: 'TLF', menge: 1, by: 'Meier' }, '2026-07-08T14:10:00Z')
    const entries = ws.mittel as { sourceId?: string; menge: number; at: string }[]
    expect(entries.length).toBe(3)
    const sourced = entries.filter((e) => e.sourceId === 'tlf').sort((a, b) => a.at.localeCompare(b.at))
    const latestSourced = sourced[sourced.length - 1]
    const unsourced = entries.find((e) => !e.sourceId)
    expect(latestSourced?.menge).toBe(1)
    expect(unsourced?.menge).toBe(1)
  })

  it('restoreAttendance puts a removed entry back verbatim, incl. its times', () => {
    const entry: AttendanceEntry = { status: 'left', checkedInAt: NOW, leftAt: '2026-07-08T15:00:00Z', displayNameSnapshot: 'Meier' }
    const ws = { attendance: { p1: entry }, entities: [{ id: 'e1' }] }
    const removed = applyAction(ws, { kind: 'setAttendance', personId: 'p1', name: 'Meier', target: 'remove', expected: entry }, NOW)
    expect((removed.attendance as Record<string, AttendanceEntry>).p1).toBeUndefined()
    const restored = applyAction(removed, { kind: 'restoreAttendance', personId: 'p1', entry, expected: undefined, opId: 'op' }, '2026-07-08T16:00:00Z')
    expect((restored.attendance as Record<string, AttendanceEntry>).p1).toEqual(entry)
    expect(restored.entities).toEqual([{ id: 'e1' }])
  })

  it('restoreAttendance without an entry undoes a first tick — and only that person', () => {
    const other: AttendanceEntry = { status: 'present', displayNameSnapshot: 'Keller', intervals: [{ from: NOW }] }
    const ticked = applyAction({ attendance: { p2: other } }, { kind: 'setAttendance', personId: 'p1', name: 'Meier', target: 'station', expected: undefined }, NOW)
    const p1 = (ticked.attendance as Record<string, AttendanceEntry>).p1
    const undone = applyAction(ticked, { kind: 'restoreAttendance', personId: 'p1', entry: undefined, expected: p1, opId: 'op' }, NOW)
    expect(undone.attendance).toEqual({ p2: other })
  })
})

describe('autoOpenTarget', () => {
  const now = Date.parse('2026-07-11T08:00:00Z')
  const inc = (id: string, startedAgoH: number) =>
    ({ id, started_at: new Date(now - startedAgoH * 3_600_000).toISOString() }) as unknown as import('./incidents').IncidentMeta

  it('a single listed incident opens directly, whatever its age', () => {
    expect(autoOpenTarget([inc('a', 72)], now)?.id).toBe('a')
  })
  it('one fresh incident above stale backlog rows still auto-opens', () => {
    expect(autoOpenTarget([inc('fresh', 1), inc('old1', 40), inc('old2', 90)], now)?.id).toBe('fresh')
  })
  it('two fresh incidents → ambiguous, show the picker', () => {
    expect(autoOpenTarget([inc('a', 1), inc('b', 2), inc('old', 40)], now)).toBeNull()
  })
  it('only stale backlog (nothing fresh, several rows) → show the picker', () => {
    expect(autoOpenTarget([inc('old1', 40), inc('old2', 90)], now)).toBeNull()
  })
  it('empty list → nothing to open', () => {
    expect(autoOpenTarget([], now)).toBeNull()
  })

  // Astra hunt kp-front-10: a relief crew scans 13 h into an Einsatz; a one-hour-old Übung is open
  const running = (id: string, ago: number, more = {}) => ({ ...inc(id, ago), status: 'in_arbeit', is_archived: false, ...more })
  it('the one running Einsatz opens, however long it runs, above a fresh closed row', () => {
    expect(autoOpenTarget([{ ...inc('closed', 1), status: 'abgeschlossen' }, running('long', 13)], now)?.id).toBe('long')
  })
  it('two running (a long Einsatz and a fresh Übung) → ask', () => {
    expect(autoOpenTarget([running('drill', 1, { is_exercise: true }), running('long', 13)], now)).toBeNull()
  })
})

// Rapport-Beilagen from the poster: the photo bytes go through the capture media route, this
// only records the row. The reducer has to be idempotent — `saveAction` re-applies the action
// after a 409, and a Beilage added twice would print twice.
describe('applyAction · Beilagen', () => {
  const NOW = '2026-08-06T20:00:00.000Z'

  it('records a Beilage without touching the rest of the blob', () => {
    const ws = { attendance: { p1: {} }, entities: [{ id: 'e1' }] } as unknown as Workspace
    const out = applyAction(ws, { kind: 'addAttachment', id: 'a1', url: '/api/media/1', caption: 'Ausweis' }, NOW)
    expect(out.attachments).toEqual([{ id: 'a1', url: '/api/media/1', caption: 'Ausweis', at: NOW }])
    expect((out as Record<string, unknown>).entities).toEqual([{ id: 'e1' }]) // tactical keys pass through
    expect((out as Record<string, unknown>).attendance).toEqual({ p1: {} })
  })

  it('is idempotent — a retried save (409 → re-read → re-apply) adds it once', () => {
    const first = applyAction(null, { kind: 'addAttachment', id: 'a1', url: '/api/media/1' }, NOW)
    const again = applyAction(first, { kind: 'addAttachment', id: 'a1', url: '/api/media/1' }, NOW)
    expect(again.attachments).toHaveLength(1)
  })

  it('re-adding with a caption edits the row rather than duplicating it', () => {
    const first = applyAction(null, { kind: 'addAttachment', id: 'a1', url: '/api/media/1' }, NOW)
    const named = applyAction(first, { kind: 'addAttachment', id: 'a1', url: '/api/media/1', caption: 'Ausweis Lenker' }, NOW)
    // …and the photo's own save, sent again after a lost answer, leaves it alone
    expect(applyAction(named, { kind: 'addAttachment', id: 'a1', url: '/api/media/1', arrived: true }, NOW)).toEqual(named)
    expect(named.attachments).toEqual([{ id: 'a1', url: '/api/media/1', caption: 'Ausweis Lenker', at: NOW }])
  })

  it('removes one by id and leaves the others', () => {
    let ws = applyAction(null, { kind: 'addAttachment', id: 'a1', url: '/api/media/1' }, NOW)
    ws = applyAction(ws, { kind: 'addAttachment', id: 'a2', url: '/api/media/2' }, NOW)
    const out = applyAction(ws, { kind: 'removeAttachment', id: 'a1' }, NOW)
    expect((out.attachments as { id: string }[]).map((a) => a.id)).toEqual(['a2'])
  })
})

// Picking somebody as Einsatzleiter / for the Rückmeldung also ticks them present — the same
// rule the Trupp form follows in the app. The pickers are free-text, so what a NAME resolves to
// is the whole question.
describe('attendanceForPickedName', () => {
  const ALARM = '2026-08-07T09:00:00.000Z'
  const roster: CapturePerson[] = [
    { id: 'p1', display_name: 'Meier Anna' },
    { id: 'p2', display_name: 'Studer Beat' },
  ]

  it('ticks a picked roster member present, «von» = Alarmzeit', () => {
    const [action, ...rest] = attendanceForPickedName('Meier Anna', roster, {}, { vonIso: ALARM })
    expect(action).toEqual({ kind: 'setAttendance', personId: 'p1', name: 'Meier Anna', target: 'station', expected: undefined, vonIso: ALARM })
    expect(rest).toEqual([])
  })

  it('matches trimmed and case-insensitively — a Combo hands back whatever was typed', () => {
    expect(attendanceForPickedName('  meier anna ', roster, {})).toHaveLength(1)
  })

  it('does nothing for a name nobody on the roster carries', () => {
    // the guest case: Nachbarwehr, Polizei, Zivilist — no match is the CORRECT outcome here.
    // What the Anwesenheit's search row makes of it (a Gast) is attendanceForTypedName's call.
    expect(attendanceForPickedName('Wachtmeister Keller', roster, {})).toEqual([])
    expect(attendanceForPickedName('Meier', roster, {})).toEqual([]) // partial ≠ a person
    expect(attendanceForPickedName('', roster, {})).toEqual([])
  })

  it('does nothing when two members share the display name', () => {
    // which of the two was meant is not knowable here, and ticking the wrong one is worse
    const twins: CapturePerson[] = [{ id: 'p1', display_name: 'Meier Anna' }, { id: 'p9', display_name: 'Meier Anna' }]
    expect(attendanceForPickedName('Meier Anna', twins, {})).toEqual([])
  })

  it('never ticks somebody who is already present — their Ort stays as it is', () => {
    const att: Record<string, AttendanceEntry> = {
      p1: { status: 'present', displayNameSnapshot: 'Meier Anna', intervals: [{ from: ALARM }] },
    }
    expect(attendanceForPickedName('Meier Anna', roster, att)).toEqual([])
  })

  it('leaves «gegangen» alone — a recorded departure was a decision', () => {
    const att: Record<string, AttendanceEntry> = {
      p1: {
        status: 'left', displayNameSnapshot: 'Meier Anna',
        intervals: [{ from: ALARM, to: '2026-08-07T10:00:00.000Z' }],
      },
    }
    expect(attendanceForPickedName('Meier Anna', roster, att, { note: 'Einsatzleiter' })).toEqual([])
  })

  it('writes the Einsatzleiter remark alongside the tick', () => {
    const actions = attendanceForPickedName('Studer Beat', roster, {}, { vonIso: ALARM, note: 'Einsatzleiter' })
    expect(actions.map((a) => a.kind)).toEqual(['setAttendance', 'setAttendanceNote'])
    expect(actions[1]).toEqual({ kind: 'setAttendanceNote', personId: 'p2', note: 'Einsatzleiter' })
  })

  it('remarks somebody who is already present without touching their presence', () => {
    const att: Record<string, AttendanceEntry> = {
      p1: { status: 'present', displayNameSnapshot: 'Meier Anna', intervals: [{ from: ALARM }] },
    }
    expect(attendanceForPickedName('Meier Anna', roster, att, { note: 'Einsatzleiter' }))
      .toEqual([{ kind: 'setAttendanceNote', personId: 'p1', note: 'Einsatzleiter' }])
  })

  it('never overwrites a hand-written Bemerkung with a derived one', () => {
    const att: Record<string, AttendanceEntry> = {
      p1: { status: 'present', displayNameSnapshot: 'Meier Anna', note: 'Fahrer TLF', intervals: [{ from: ALARM }] },
    }
    expect(attendanceForPickedName('Meier Anna', roster, att, { note: 'Einsatzleiter' })).toEqual([])
  })

  it('ticks presence without a remark where none was asked for (Rückmeldung ELZ)', () => {
    const actions = attendanceForPickedName('Meier Anna', roster, {}, { vonIso: ALARM })
    expect(actions.map((a) => a.kind)).toEqual(['setAttendance'])
  })
})

describe('attendanceForTypedName — die Suchzeile ist die Gast-Tür', () => {
  const ALARM = '2026-08-07T09:00:00.000Z'
  const roster: CapturePerson[] = [
    { id: 'p1', display_name: 'Meier Anna' },
    { id: 'p2', display_name: 'Studer Beat' },
  ]
  const typed = (name: string, att: Record<string, AttendanceEntry> = {}) =>
    attendanceForTypedName(name, roster, att, { id: 'g1', vonIso: ALARM })

  it('records a name the Mannschaft cannot answer as a Gast — once', () => {
    expect(typed('Wm. Keller')).toEqual([{ kind: 'addGuest', id: 'g1', name: 'Wm. Keller', vonIso: ALARM }])
  })

  it('⚠️ resolves a roster name instead of minting a twin under the same name', () => {
    expect(typed('  meier anna ')).toEqual([
      { kind: 'setAttendance', personId: 'p1', name: 'Meier Anna', target: 'station', expected: undefined, vonIso: ALARM },
    ])
  })

  it('…and stays silent for somebody already recorded, rather than filing them twice', () => {
    const att: Record<string, AttendanceEntry> = {
      p1: { status: 'present', displayNameSnapshot: 'Meier Anna', intervals: [{ from: ALARM }] },
      g0: { status: 'present', displayNameSnapshot: 'Wm. Keller', intervals: [{ from: ALARM }] },
    }
    expect(typed('Meier Anna', att)).toEqual([])
    expect(typed('wm. keller', att)).toEqual([]) // the Gast is already standing on the list
  })

  it('does nothing on an ambiguous name — a third person under it is nobody\'s intent', () => {
    const twins: CapturePerson[] = [{ id: 'p1', display_name: 'Meier Anna' }, { id: 'p9', display_name: 'Meier Anna' }]
    expect(attendanceForTypedName('Meier Anna', twins, {}, { id: 'g1' })).toEqual([])
  })

  it('does nothing on an empty query', () => {
    expect(typed('   ')).toEqual([])
  })
})

describe('applyAction · Gast', () => {
  const NOW = '2026-08-07T09:41:00.000Z'
  const ALARM = '2026-08-07T09:00:00.000Z'
  const guest = { kind: 'addGuest' as const, id: 'g1', name: 'Wm. Keller', vonIso: ALARM }

  it('files a Gast as an attendance entry with no roster row, «von» = Alarmzeit', () => {
    const out = applyAction({ attendance: {} }, guest, NOW)
    const att = out.attendance as Record<string, AttendanceEntry>
    expect(att.g1).toMatchObject({
      status: 'present', displayNameSnapshot: 'Wm. Keller', checkedInAt: ALARM,
      // the poster hangs in the Magazin, exactly as the tick assumes; the next tap says «vor Ort»
      ort: 'station', source: 'capture',
    })
  })

  it('is idempotent — a retried save (409 → re-read → re-apply) adds the Gast once', () => {
    const once = applyAction({ attendance: {} }, guest, NOW)
    const twice = applyAction(once, guest, NOW)
    expect(Object.keys(twice.attendance as Record<string, AttendanceEntry>)).toEqual(['g1'])
  })

  it('leaves the rest of the Anwesenheit alone', () => {
    const ws = { attendance: { p1: { status: 'present', displayNameSnapshot: 'Meier Anna', intervals: [{ from: ALARM }] } } } as unknown as Workspace
    const att = applyAction(ws, guest, NOW).attendance as Record<string, AttendanceEntry>
    expect(att.p1.intervals).toEqual([{ from: ALARM }])
    expect(att.g1).toBeTruthy()
  })

  it('writes the same Verlaufszeile the tablet writes for a Gast', () => {
    const [row] = captureJournalRows(guest, NOW)
    expect(row?.text).toBe(fillTemplate(appConfig.copy.anwesenheit.logGuestAdded, { name: 'Wm. Keller' }))
    expect(row?.icon).toBe('user')
  })
})

describe('applyAction · Bemerkung', () => {
  const NOW = '2026-08-07T09:41:00.000Z'

  it('writes the remark and leaves the presence blocks untouched', () => {
    const ws = { attendance: { p1: { status: 'present', displayNameSnapshot: 'Meier Anna', intervals: [{ from: NOW }] } } } as unknown as Workspace
    const out = applyAction(ws, { kind: 'setAttendanceNote', personId: 'p1', note: 'Einsatzleiter' }, NOW)
    const att = out.attendance as Record<string, AttendanceEntry>
    expect(att.p1.note).toBe('Einsatzleiter')
    expect(att.p1.intervals).toEqual([{ from: NOW }])
  })

  it('never creates an entry — a Bemerkung only annotates one', () => {
    const out = applyAction({}, { kind: 'setAttendanceNote', personId: 'ghost', note: 'Einsatzleiter' }, NOW)
    expect(out.attendance).toBeUndefined()
  })
})

describe('captureJournalRows — the poster writes to the Verlauf too', () => {
  const NOW = '2026-08-07T09:41:00.000Z'
  /** the one row an action writes (`setMeta` gets the tablet's diff from an empty Rapport) */
  const captureJournalRow = (a: CaptureAction, now: string, ctx: Parameters<typeof captureJournalRows>[2] = {}) =>
    captureJournalRows(a, now, a.kind === 'setMeta' ? { ...ctx, metaLines: changedReportMetaLines({}, a.patch) } : ctx)[0] ?? null

  it('names what the attendance button actually did, with the real Ort, about that person', () => {
    const ALARM = '2026-08-07T09:00:00.000Z'
    const a = (target: AttendanceTarget): CaptureAction =>
      ({ kind: 'setAttendance', personId: 'p1', name: 'Meier Anna', target, expected: undefined })
    const station = setAttendance(undefined, 'Meier Anna', 'station', NOW, ALARM)!
    const scene = setAttendance(station, 'Meier Anna', 'scene', NOW)!
    const left = setAttendance(scene, 'Meier Anna', 'left', NOW)!
    const back = setAttendance(left, 'Meier Anna', 'station', NOW)!
    const texts = (act: CaptureAction, before?: AttendanceEntry, after?: AttendanceEntry) =>
      captureJournalRows(act, NOW, { before, after }).map((r) => r.text)

    expect(texts(a('station'), undefined, station)).toEqual(['Meier Anna im Magazin (QR)'])
    expect(texts(a('scene'), station, scene)).toEqual(['Meier Anna vor Ort (QR)'])
    expect(texts(a('left'), scene, left)).toEqual(['Meier Anna gegangen (QR)'])
    expect(texts(a('station'), left, back)).toEqual(['Meier Anna wieder anwesend (QR)', 'Meier Anna im Magazin (QR)'])
    expect(texts(a('remove'), left, undefined)).toEqual(['Meier Anna aus der Anwesenheit entfernt (QR)'])
    // a repeated button changed nothing and says nothing
    expect(texts(a('scene'), scene, scene)).toEqual([])
    const [row] = captureJournalRows(a('scene'), NOW, { before: station, after: scene })
    expect(row.subjectId).toBe('p1')
    expect(row.kind).toBeUndefined()
  })

  it('marks the row as coming from the QR surface', () => {
    // a row in a legal record has to say who wrote it; the poster has no signed-in person
    const row = captureJournalRow({ kind: 'addAttachment', id: 'a', url: '/api/media/x' }, NOW)
    expect(row?.text).toContain('QR')
  })

  it('says WHICH Rapportangaben changed, not just that some did', () => {
    const row = captureJournalRow({ kind: 'setMeta', patch: { einsatzleiter: 'X', endedAt: 'Y' } }, NOW)
    expect(row?.text).toContain('Einsatzleiter')
    expect(row?.text).toContain('Einsatzende')
  })

  // sweep C.3: the poster kept its own German label map – a French station's row read «Einsatzleiter»
  it('names the field in the deployment\'s language, from the one copy map', async () => {
    const { applyLocale } = await import('../config/copy')
    await applyLocale('fr-CH')
    try {
      const row = captureJournalRow({ kind: 'setMeta', patch: { einsatzleiter: 'X' } }, NOW)
      expect(row?.text).toContain(appConfig.copy.report.metaFieldLabels.einsatzleiter)
      expect(row?.text).not.toContain('Einsatzleiter')
    } finally {
      await applyLocale('de-CH')
    }
  })

  it('stays silent for the Erfasser bookkeeping field', () => {
    // who tapped the poster is about the capture, not about the Einsatz
    expect(captureJournalRow({ kind: 'setMeta', patch: { erfasser: 'Meier' } }, NOW)).toBeNull()
  })

  it('carries the material and the amount', () => {
    const row = captureJournalRow(
      { kind: 'setMittel', label: 'Ölbindemittel', unit: 'Sack', menge: 3 }, NOW,
    )
    expect(row?.text).toContain('Ölbindemittel')
    expect(row?.text).toContain('3')
    // …and no author: the poster has none to name (see CaptureAction · setMittel)
    expect(row?.text).toContain('(QR)')
  })

  it('gives same-millisecond rows distinct ids', () => {
    // the server skips a duplicate id idempotently — two rows sharing one would lose the second
    const a = captureJournalRow({ kind: 'addAttachment', id: 'x', url: '/u' }, NOW)
    const b = captureJournalRow({ kind: 'addAttachment', id: 'y', url: '/u' }, NOW)
    expect(a?.id).not.toBe(b?.id)
  })

  it('logs a Bemerkung by name, in the same words the tablet uses', () => {
    const row = captureJournalRow(
      { kind: 'setAttendanceNote', personId: 'p1', note: 'Einsatzleiter' }, NOW, { name: 'Meier Anna' },
    )
    expect(row?.text).toContain('Meier Anna')
    expect(row?.text).toContain('Einsatzleiter')
  })

  it('resolves a person id to a name where it has one', () => {
    const row = captureJournalRow({ kind: 'setTimes', personId: 'p1', from: NOW }, NOW, { name: 'Meier Anna' })
    expect(row?.text).toContain('Meier Anna')
    expect(row?.text).not.toContain('p1')
  })
})

// The whole poster save against a fake /api/capture: what goes into the workspace and the Verlauf.
describe('saveAction', () => {
  const SKEW_MS = 7 * 60_000 // this phone runs 7 min fast
  let blob: Workspace
  let putBodies: Workspace[]
  let journal: { at?: string; text: string }[]
  let savedOp: string | null

  /** runs once before the next PUT answers 409 — a concurrent device's save winning the race */
  let racer: (() => void) | null
  beforeEach(() => {
    resetServerClock()
    putBodies = []
    journal = []
    savedOp = null
    racer = null
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
        status, headers: { 'X-Server-Time': new Date(Date.now() - SKEW_MS).toISOString() },
      })
      const body = init?.body ? JSON.parse(init.body as string) : undefined
      if (url.endsWith('/journal')) { journal.push(...body.entries); return json({ latest_seq: journal.length }) }
      if (init?.method === 'PUT' && racer) { racer(); racer = null; return json({ detail: 'conflict' }, 409) }
      const op = new Headers(init?.headers).get('X-Capture-Op')
      if (init?.method === 'PUT') {
        putBodies.push(body.workspace)
        savedOp = op
        blob = body.workspace
        return json({ workspace: blob, workspace_rev: 2 })
      }
      const receipt = op && (op === savedOp ? 'current' : savedOp ? 'superseded' : 'missing')
      return json({ workspace: blob, workspace_rev: 1, receipt })
    }))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    resetServerClock()
  })

  it('stamps «now» on the server\'s clock, not the phone\'s', async () => {
    blob = {} as Workspace
    await saveAction('tok', 'i1', { kind: 'setMittel', label: 'Ölbindemittel', unit: 'Sack', menge: 3 })
    const serverNow = Date.now() - SKEW_MS
    const at = Date.parse((putBodies[0].mittel as { at: string }[])[0].at)
    expect(Math.abs(at - serverNow)).toBeLessThan(5_000)
    await vi.waitFor(() => expect(journal).toHaveLength(1))
    expect(journal[0].at).toBe(new Date(at).toISOString())
  })

  it('keeps a handwritten note that arrived while a derived role remark retried', async () => {
    const p1 = { status: 'present', checkedInAt: NOW, displayNameSnapshot: 'Bach Lea' }
    blob = { attendance: { p1 } }
    racer = () => { blob = { attendance: { p1: { ...p1, note: 'Fahrer TLF' } } } }
    const saved = await saveAction('tok', 'i1', { kind: 'setAttendanceNote', personId: 'p1', note: 'Einsatzleiter' })
    expect(saved.workspace.attendance).toMatchObject({ p1: { note: 'Fahrer TLF' } })
    expect(saved.undo).toBeUndefined()
    expect(journal).toEqual([])
  })

  it('writes a Partnerorganisation tick in the tablet\'s words, marked (QR)', async () => {
    blob = { reportMeta: { einsatzleiter: 'Widmer Céline' } } as unknown as Workspace
    await saveAction('tok', 'i1', { kind: 'setMeta', patch: { partnerContacts: [{ org: 'Polizei' }] } })
    await vi.waitFor(() => expect(journal).toHaveLength(1))
    const [tablet] = changedReportMetaLines({}, { partnerContacts: [{ org: 'Polizei' }] }).statements
    expect(journal[0].text).toBe(`${tablet} (QR)`)
    expect(journal[0].text).toBe('Partnerorganisation Polizei ergänzt (QR)')
  })

  it('writes no row when the save changed nothing', async () => {
    // the tablet removed this person while somebody edited their times on the poster
    blob = { attendance: {} } as unknown as Workspace
    await saveAction('tok', 'i1', { kind: 'setTimes', personId: 'gone', from: '2026-08-07T09:00:00.000Z' })
    await new Promise((r) => setTimeout(r, 0))
    expect(journal).toEqual([])
  })

  it('writes no row when a stale page removes a photo that is already gone', async () => {
    blob = {} as Workspace
    await saveAction('tok', 'i1', { kind: 'removeAttachment', id: 'a1' })
    await new Promise((r) => setTimeout(r, 0))
    expect(journal).toEqual([])
  })

  it('writes no row and keeps the author when a time is confirmed as it stood', async () => {
    const from = '2026-08-07T09:00:00.000Z'
    blob = { attendance: { p1: { status: 'present', displayNameSnapshot: 'Meier Anna', checkedInAt: from, intervals: [{ from }], source: 'kp' } } } as unknown as Workspace
    await saveAction('tok', 'i1', { kind: 'setTimes', personId: 'p1', from })
    await new Promise((r) => setTimeout(r, 0))
    expect(journal).toEqual([])
    expect((putBodies[0].attendance as Record<string, AttendanceEntry>).p1.source).toBe('kp')
  })

  const ALARM = '2026-08-07T09:00:00.000Z'
  const present: AttendanceEntry = { status: 'present', displayNameSnapshot: 'Meier Anna', checkedInAt: ALARM, intervals: [{ from: ALARM }], ort: 'station' }
  const vorOrt = { kind: 'setAttendance', personId: 'p1', name: 'Meier Anna', target: 'scene', expected: present } as const

  it('a button pressed against the entry it showed moves the person and logs it', async () => {
    blob = { attendance: { p1: present } } as unknown as Workspace
    const out = await saveAction('tok', 'i1', vorOrt)
    expect(out.stale).toBeUndefined()
    expect((out.workspace.attendance as Record<string, AttendanceEntry>).p1.ort).toBe('scene')
    await vi.waitFor(() => expect(journal).toHaveLength(1))
  })

  it('⚠️ stale: somebody changed the person meanwhile — fresh blob back, no PUT, no row', async () => {
    const left = { ...present, status: 'left', leftAt: NOW, intervals: [{ from: ALARM, to: NOW }] } as AttendanceEntry
    blob = { attendance: { p1: left } } as unknown as Workspace
    const out = await saveAction('tok', 'i1', vorOrt)
    expect(out).toEqual({ workspace: blob, rev: 1, stale: true })
    await new Promise((r) => setTimeout(r, 0))
    expect(putBodies).toEqual([])
    expect(journal).toEqual([])
  })

  it('…also when the change lands between the read and the PUT (409 re-read)', async () => {
    blob = { attendance: { p1: present } } as unknown as Workspace
    racer = () => { blob = { attendance: {} } as unknown as Workspace } // the tablet removed them
    const out = await saveAction('tok', 'i1', vorOrt)
    expect(out.stale).toBe(true)
    expect(out.workspace).toEqual({ attendance: {} })
    expect(putBodies).toEqual([])
  })

  it('a retry of the same tap after it landed cannot move anybody again', async () => {
    blob = { attendance: { p1: present } } as unknown as Workspace
    const abmelden = { kind: 'setAttendance', personId: 'p1', name: 'Meier Anna', target: 'left', expected: present } as const
    await saveAction('tok', 'i1', abmelden)
    // the answer was lost and the same tap is sent again: the departure already landed, so the
    // entry no longer matches and nothing is closed or stamped a second time
    expect((await saveAction('tok', 'i1', abmelden)).stale).toBe(true)
    expect(putBodies).toHaveLength(1)
  })

  it('an undo of a first tick refuses once the entry has moved on', async () => {
    blob = { attendance: {} } as unknown as Workspace
    const tick = await saveAction('tok', 'i1', { kind: 'setAttendance', personId: 'p1', name: 'Meier Anna', target: 'station', expected: undefined, vonIso: ALARM })
    const p1 = (tick.workspace.attendance as Record<string, AttendanceEntry>).p1
    blob = { attendance: { p1: { ...p1, ort: 'scene' } } } as unknown as Workspace // the tablet moved them
    if (!tick.undo) throw new Error('missing undo')
    const undo = await saveAction('tok', 'i1', tick.undo)
    expect(undo.stale).toBe(true)
  })

  it('rejects undo after a 409 when a second poster has recreated the same entry', async () => {
    blob = {}
    const tick = await saveAction('tok', 'i1', { kind: 'setAttendance', personId: 'p1', name: 'Meier Anna', target: 'station', expected: undefined, vonIso: ALARM })
    if (!tick.undo) throw new Error('missing undo')
    racer = () => { savedOp = 'replacement' }
    expect((await saveAction('tok', 'i1', tick.undo)).stale).toBe(true)
    expect(blob).toEqual(tick.workspace)
    expect(putBodies).toHaveLength(1)
  })

  const pick = { roster: [{ id: 'p1', display_name: 'Meier Anna' }], vonIso: ALARM }
  it('a 409 cannot turn an ELZ name change into a new arrival after a tablet removal', async () => {
    blob = { attendance: { p1: present } }
    racer = () => { blob = { attendance: {} } }
    const out = await saveAction('tok', 'i1', { kind: 'setMeta', pick, patch: { rueckmeldungElz: { name: 'Meier Anna' } } })
    expect(out.stale).toBe(true)
    expect(putBodies).toEqual([])
    expect(journal).toEqual([])
  })

  it('saves and undoes the role, arrival and remark in one write each', async () => {
    blob = { reportMeta: { einsatzleiter: 'Huber Franz' } }
    const role = await saveAction('tok', 'i1', { kind: 'setMeta', pick, patch: { einsatzleiter: 'Meier Anna' } })
    expect(putBodies).toHaveLength(1)
    expect(blob.attendance).toMatchObject({ p1: { note: 'Einsatzleiter', checkedInAt: ALARM, ort: 'station' } })
    expect(blob.reportMeta).toMatchObject({ einsatzleiter: 'Meier Anna' })
    if (!role.undo) throw new Error('missing undo')
    blob = { ...blob, reportMeta: { einsatzleiter: 'Meier Anna', summary: 'Keller leer' } }
    await saveAction('tok', 'i1', role.undo)
    expect(putBodies).toHaveLength(2)
    expect(blob.attendance).toEqual({})
    expect(blob.reportMeta).toMatchObject({ einsatzleiter: 'Huber Franz', summary: 'Keller leer' })
    await vi.waitFor(() => expect(journal).toHaveLength(5))
    expect(journal.map((row) => row.text).join(' ')).toContain('Huber Franz')
  })

  it('undoing a caller restores the original ELZ time, and a later role edit wins', async () => {
    const original = { rueckmeldungElz: { at: ALARM } }
    blob = { reportMeta: original }
    const role = await saveAction('tok', 'i1', { kind: 'setMeta', pick, patch: { rueckmeldungElz: { name: 'Meier Anna' } } })
    expect(blob.reportMeta).toEqual({ rueckmeldungElz: { name: 'Meier Anna', at: ALARM } })
    if (!role.undo) throw new Error('missing undo')
    const selected = blob
    blob = { ...blob, reportMeta: { rueckmeldungElz: { name: 'Meier Anna', at: NOW } } }
    expect((await saveAction('tok', 'i1', role.undo)).stale).toBe(true)
    blob = selected
    await saveAction('tok', 'i1', role.undo)
    expect(blob.reportMeta).toEqual(original)
    expect(blob.attendance).toEqual({})
  })

  it('keeps a check-in when another role now depends on it', async () => {
    blob = {}
    const selected = await saveAction('tok', 'i1', { kind: 'setMeta', pick, patch: { einsatzleiter: 'Meier Anna' } })
    if (!selected.undo) throw new Error('missing undo')
    blob = { ...blob, reportMeta: { einsatzleiter: 'Meier Anna', rueckmeldungElz: { name: 'Meier Anna' } } }
    expect((await saveAction('tok', 'i1', selected.undo)).stale).toBe(true)
    expect(putBodies).toHaveLength(1)
  })
})

describe('isStaleAction', () => {
  const e: AttendanceEntry = { status: 'present', displayNameSnapshot: 'Meier Anna', checkedInAt: NOW, intervals: [{ from: NOW }] }
  const ws = { attendance: { p1: e } } as unknown as Workspace

  it('setTimes is checked only when it carries an expected entry', () => {
    expect(isStaleAction(ws, { kind: 'setTimes', personId: 'p1', from: NOW })).toBe(false)
    expect(isStaleAction(ws, { kind: 'setTimes', personId: 'p1', from: NOW, expected: e })).toBe(false)
    expect(isStaleAction(ws, { kind: 'setTimes', personId: 'p1', from: NOW, expected: { ...e, note: 'x' } })).toBe(true)
  })

  it('reads key order as no change — the server hands entries back JSONB-sorted', () => {
    const sorted = Object.fromEntries(Object.entries(e).sort(([a], [b]) => a.localeCompare(b))) as unknown as AttendanceEntry
    expect(isStaleAction(ws, { kind: 'setAttendance', personId: 'p1', name: 'Meier Anna', target: 'left', expected: sorted })).toBe(false)
  })
})
