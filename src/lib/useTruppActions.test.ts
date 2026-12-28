import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dispatch, SetStateAction } from 'react'
import { useTruppActions, truppEditChanges, handOrder, nextTruppOrder, LAGE_TARGET } from './useTruppActions'
import type { BoardDoc, Drawing, Entity, LineAttachment, Trupp, TruppFields } from '../types'
import { appConfig } from '../config/appConfig'
import { anyTruppInField, estimatePressure, isAtemschutzTrupp, truppNeverDeployed } from './atemschutz'
import { fillTemplate, formatTime } from './format'
import type { Doc } from './workspace'
import { objectsFromLegacy } from './tacticalObjects'
import { createUndoTimeline } from './undoTimeline'
import { foreignContactAgo, resetOwnContacts } from './contactEcho'
import { repeatRuns } from './verlauf'

// Capture the confirm-with-undo toasts, so the undo the operator would tap can be tapped here.
// `vi.hoisted` because vi.mock's factory is hoisted above the imports and would otherwise read
// the array in its temporal dead zone.
// …and the confirms (the Leitung/Symbol takeover, the «einrücken?» ask), so a test can answer
// them the way the operator would. `answer` is what the next dialog resolves to.
const ui = vi.hoisted(() => ({
  toasts: [] as { text: string; undo?: () => void }[],
  confirms: [] as { title?: string; message: string }[],
  answer: false,
}))
vi.mock('./ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('./ui')>(),
  toast: (text: string, opts?: { action?: { onClick: () => void } }) => {
    ui.toasts.push({ text, undo: opts?.action?.onClick })
    return 0
  },
  undoToast: (text: string, onUndo: () => void) => {
    ui.toasts.push({ text, undo: onUndo })
    return 0
  },
  confirmDialog: (opts: { title?: string; message: string }) => {
    ui.confirms.push(opts)
    return Promise.resolve(ui.answer)
  },
}))

// ⚠️ This device's own contacts are module state (lib/contactEcho · recentOwnContact): a Kontakt on
// «T1» in one test would read as the same tap again in the next
beforeEach(resetOwnContacts)

// useTruppActions has no React hooks inside — it's a closure factory over injected setters,
// so the one-place invariant (map XOR plan) is testable without renderHook.

/** `harness`, plus the global ↶ timeline the undoable actions push to (see `remember`). */
const timed = (t: Trupp, log?: (icon: string, text: string) => void) => {
  const timeline = createUndoTimeline()
  const h = harness(t, undefined, log)
  // eslint-disable-next-line react-hooks/rules-of-hooks -- plain closure factory, no hooks inside
  const actions = useTruppActions({ ...h.deps, undoTimeline: timeline, liveTrupps: () => h.state.trupps })
  return { actions, state: h.state, timeline }
}

const baseTrupp = (over: Partial<Trupp>): Trupp => ({
  id: 'T1', name: 'Keller Anna', entryPressureBar: 300, entryTime: '2026-07-06T10:00:00Z',
  lastContactTime: '2026-07-06T10:00:00Z', status: 'aktiv', ...over,
})

function harness(
  trupp: Trupp,
  seed?: { board?: BoardDoc; entities?: Entity[]; drawings?: Drawing[]; trupps?: Trupp[] },
  /** capture the Verlauf lines this action writes (icon, text) */
  log: (icon: string, text: string) => void = () => {},
  /** …and, where a test is about idempotency, the ROW ID the action chose (see logTruppAlarm) —
   *  plus the SUBJECT the row names, which is what lets the Verlauf tell a repeat from a second
   *  real cycle (lib/verlauf · repeatRuns) */
  rows?: { text: string; id?: string; subjectId?: string }[],
) {
  const state = {
    trupps: [trupp, ...(seed?.trupps ?? [])],
    board: seed?.board ?? {},
    doc: { entities: seed?.entities ?? [], drawings: seed?.drawings ?? [] } as Doc,
  }
  const apply = <T,>(cur: T, a: SetStateAction<T>): T => (typeof a === 'function' ? (a as (p: T) => T)(cur) : a)
  const deps: Parameters<typeof useTruppActions>[0] = {
    trupps: state.trupps,
    // the live Lage drawings the hose link reads (which numbers are taken, where a line lives)
    drawings: state.doc.drawings,
    // the live Lage entities the colour picker reads (see teamColors.ts)
    entities: state.doc.entities,
    objects: objectsFromLegacy(state.doc.entities, state.doc.drawings, state.board),
    setTrupps: ((a) => { state.trupps = apply(state.trupps, a) }) as Dispatch<SetStateAction<Trupp[]>>,
    board: state.board,
    setBoard: ((a) => { state.board = apply(state.board, a) }) as Dispatch<SetStateAction<BoardDoc>>,
    setDocRaw: ((a) => { state.doc = apply(state.doc, a) }) as Dispatch<SetStateAction<Doc>>,
    building: null,
    log: (icon: string, text: string, _k?: unknown, _a?: unknown, _e?: unknown, opts?: { rowId?: string; subjectId?: string }) => {
      rows?.push({ text, id: opts?.rowId, subjectId: opts?.subjectId })
      log(icon, text)
    },
    logPlan: () => {}, emit: () => {},
    setMode: () => {}, setActivePlanId: () => {}, setPanel: () => {}, setPlanFocus: () => {},
    mapCenter: () => [7.53, 47.41],
    focusMapEntity: () => {},
    focusMapDrawing: () => {},
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks -- plain closure factory, no hooks inside
  const actions = useTruppActions(deps)
  return { actions, state, deps }
}

describe('useTruppActions placement (one place per Trupp)', () => {
  it('placeTruppOnMap creates a linked team marker at the map centre', () => {
    const { actions, state } = harness(baseTrupp({}))
    actions.placeTruppOnMap('T1')
    const marker = state.doc.entities[0]
    expect(marker.kind).toBe('team')
    expect(marker.truppId).toBe('T1')
    expect(marker.coord).toEqual([7.53, 47.41])
    expect(marker.trail).toEqual([])
    expect(state.trupps[0].entityId).toBe(marker.id)
    expect(state.trupps[0].annoId).toBeUndefined()
  })

  it('placing on the map drops an existing plan chip', () => {
    const chip = { id: 'a1', kind: 'resource' as const, x: 0.5, y: 0.5, floor: 0, text: 'Keller A.' }
    const { actions, state } = harness(
      baseTrupp({ annoId: 'a1', planId: 'p1' }),
      { board: { p1: [chip] } },
    )
    actions.placeTruppOnMap('T1')
    expect(state.board.p1).toEqual([])
    expect(state.trupps[0].annoId).toBeUndefined()
    expect(state.trupps[0].planId).toBeUndefined()
    expect(state.trupps[0].entityId).toBeDefined()
  })

  it('placing on a plan drops an existing map marker', () => {
    const marker: Entity = { id: 'e1', kind: 'team', layer: 'einheiten', coord: [7.5, 47.4], truppId: 'T1', label: 'Keller A.' }
    const { actions, state } = harness(
      baseTrupp({ entityId: 'e1' }),
      { entities: [marker] },
    )
    actions.placeTruppOnPlan('T1', 'p1')
    expect(state.doc.entities).toEqual([])
    expect(state.trupps[0].entityId).toBeUndefined()
    expect(state.trupps[0].annoId).toBeDefined()
    expect(state.trupps[0].planId).toBe('p1')
  })

  // ⚠️ The placement goes; the RECORD stays, stamped. A crew that was under PA and then taken off
  // the Tafel is still part of what happened, and the Atemschutz page of the Rapport prints it
  // (types · Trupp.removedAt). Everything live filters on that stamp at the source.
  it('deleteTrupp removes whichever placement exists, and stamps the Trupp instead of erasing it', () => {
    const marker: Entity = { id: 'e1', kind: 'team', layer: 'einheiten', coord: [7.5, 47.4], truppId: 'T1' }
    const { actions, state } = harness(baseTrupp({ entityId: 'e1' }), { entities: [marker] })
    actions.deleteTrupp('T1')
    expect(state.trupps).toHaveLength(1)
    expect(state.trupps[0].removedAt).toBeTruthy()
    expect(state.doc.entities).toEqual([])
  })

  it('restoreTrupp (undo) re-adds the record but strips the removed placement refs', () => {
    const marker: Entity = { id: 'e1', kind: 'team', layer: 'einheiten', coord: [7.5, 47.4], truppId: 'T1' }
    const snapshot = baseTrupp({ entityId: 'e1', readings: [{ t: '2026-07-06T10:00:00Z', bar: 300, kind: 'entry' }] })
    const { actions, state } = harness(snapshot, { entities: [marker] })
    actions.deleteTrupp('T1')
    actions.restoreTrupp(snapshot)
    expect(state.trupps).toHaveLength(1)
    expect(state.trupps[0].removedAt).toBeUndefined()
    expect(state.trupps[0].readings).toEqual(snapshot.readings)
    expect(state.trupps[0].entityId).toBeUndefined()
    expect(state.trupps[0].annoId).toBeUndefined()
    expect(state.trupps[0].planId).toBeUndefined()
    // the marker stays gone — the restored Trupp is re-placed manually
    expect(state.doc.entities).toEqual([])
  })

  it('restoreTrupp is a no-op when the id already exists (double tap on Rückgängig)', () => {
    const t = baseTrupp({})
    const { actions, state } = harness(t)
    actions.restoreTrupp(t)
    expect(state.trupps).toHaveLength(1)
  })

  it('editTrupp keeps the map marker label in sync with the leader name', () => {
    const marker: Entity = { id: 'e1', kind: 'team', layer: 'einheiten', coord: [7.5, 47.4], truppId: 'T1', label: 'Keller A.' }
    const { actions, state } = harness(baseTrupp({ entityId: 'e1' }), { entities: [marker] })
    actions.editTrupp('T1', { name: 'Beat Muster', pressure: 300 })
    expect(state.doc.entities[0].label).toBe('Beat Muster')
  })

  // A 200 typed for 300 at der Anmeldung used to be uncorrectable: the edit form hid the field,
  // and everything downstream (Verbrauch, «tiefster Druck» on the Rapport) is measured against it.
  it('editTrupp corrects the Eingangsdruck — entry reading and lowestBar move with it', () => {
    const t = baseTrupp({
      entryPressureBar: 200,
      lowestBar: 200,
      readings: [
        { t: '2026-07-06T10:00:00Z', bar: 200, kind: 'entry' },
        { t: '2026-07-06T10:12:00Z', bar: 250, kind: 'pressure' },
      ],
    })
    const { actions, state } = harness(t)
    actions.editTrupp('T1', { name: 'Keller Anna', pressure: 300 })
    expect(state.trupps[0].entryPressureBar).toBe(300)
    // the entry ROW is the same statement written twice — a Verlauf still saying 200 would
    // contradict the card it sits next to
    expect(state.trupps[0].readings?.[0].bar).toBe(300)
    expect(state.trupps[0].readings?.[1].bar).toBe(250) // a real later reading is never rewritten
    // …and the lowest is re-derived, so a corrected entry can't leave a value nobody measured
    expect(state.trupps[0].lowestBar).toBe(250)
  })

  it('correcting the Eingangsdruck is not a Funkkontakt — the safety clock stays where it was', () => {
    const { actions, state } = harness(baseTrupp({ entryPressureBar: 200, lastContactTime: '2026-07-06T10:00:00Z' }))
    actions.editTrupp('T1', { name: 'Keller Anna', pressure: 300 })
    expect(state.trupps[0].lastContactTime).toBe('2026-07-06T10:00:00Z')
  })

  it('exports the Lage placement-target id the picker dispatches on', () => {
    expect(LAGE_TARGET).toBe('lage')
  })
})

/* ── A Druck in the first minutes IS the Eingangsdruck (14.09., field observation) ────────────
 * The Trupp goes in on the default 300 because nobody asked the crew; a minute later the real
 * gauge is recorded through the card's Druck. Measured against 300 that is a 20-bar drop per
 * minute and the Schätzung runs the cylinder empty in a quarter of an hour. Inside the window
 * (lib/atemschutz · EARLY_PRESSURE_CORRECTION_MS) and before any other reading, the Druck takes
 * the same correction path the form's Druck field does. */
describe('recordPressure in the first minutes after the Eintritt', () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
  const fresh = (over: Partial<Trupp> = {}): Trupp => {
    const entry = ago(60_000)
    return baseTrupp({ entryTime: entry, lastContactTime: entry, entryPressureBar: 300, lowestBar: 300,
      readings: [{ t: entry, bar: 300, kind: 'entry' }], ...over })
  }

  it('replaces the Eingangsdruck at +1 min with no prior reading — no measurement, rate stays the assumption', () => {
    const lines: string[] = []
    const { actions, state } = harness(fresh(), undefined, (_i, text) => lines.push(text))
    actions.recordPressure('T1', 280)
    const t = state.trupps[0]
    expect(t.entryPressureBar).toBe(280)
    // no `pressure` row — but a `contact` one: the radio call happened (staging 25.09.2026)
    expect(t.readings?.map((r) => r.kind)).toEqual(['entry', 'contact'])
    expect(t.readings?.[0]).toMatchObject({ bar: 280, measured: true })
    expect(t.lastPressureBar).toBeUndefined()
    expect(t.lowestBar).toBe(280)
    // …and it IS a Funkkontakt: the sheet says «zählt als Kontakt», so the safety clock resets
    expect(t.lastContactTime).not.toBe(t.entryTime)
    // the Schätzung then has ONE sample and falls back to the assumption — never a 'history' rate
    expect(estimatePressure(t, Date.now(), 7, 50)).toMatchObject({ source: 'assumption', sampleCount: 1 })
    expect(lines).toEqual([fillTemplate(appConfig.copy.atemschutz.logFirstPressure, { name: 'Keller Anna', bar: 280, from: 300 })])
  })

  it('never replaces an Eingangsdruck set on purpose — a measured 250 stays, the 280 is a reading', () => {
    const entry = ago(60_000)
    const { actions, state } = harness(fresh({ entryPressureBar: 250, lowestBar: 250,
      readings: [{ t: entry, bar: 250, kind: 'registered', measured: true }, { t: entry, bar: 250, kind: 'entry' }] }))
    actions.recordPressure('T1', 280)
    const t = state.trupps[0]
    expect(t.entryPressureBar).toBe(250)
    expect(t.readings?.[t.readings.length - 1]).toMatchObject({ kind: 'pressure', bar: 280 })
  })

  // owner pick UX journeys B2·18 (25.11.2026): the board asks for a low value, and «Als
  // Druckmeldung» records it against the Eingangsdruck instead of replacing it
  it('records an early value the operator called a Druckmeldung as a reading — the Eingangsdruck stays', () => {
    const { actions, state } = harness(fresh())
    actions.recordPressure('T1', 180, { as: 'reading' })
    const t = state.trupps[0]
    expect(t.entryPressureBar).toBe(300)
    expect(t.lastPressureBar).toBe(180)
    expect(t.readings?.map((r) => r.kind)).toEqual(['entry', 'pressure'])
    expect(t.lastContactTime).not.toBe(t.entryTime)
  })

  it('a second Druck in the window is an ordinary reading — the first already set the baseline', () => {
    const { actions, state } = harness(fresh())
    actions.recordPressure('T1', 280)
    // the next render's actions see the corrected Trupp
    const h2 = harness(state.trupps[0])
    h2.actions.recordPressure('T1', 270)
    expect(h2.state.trupps[0].entryPressureBar).toBe(280)
    expect(h2.state.trupps[0].readings?.[h2.state.trupps[0].readings!.length - 1]).toMatchObject({ kind: 'pressure', bar: 270 })
  })

  it('records an ordinary Druckmeldung at +5 min', () => {
    const entry = ago(5 * 60_000)
    const { actions, state } = harness(fresh({ entryTime: entry, lastContactTime: entry, readings: [{ t: entry, bar: 300, kind: 'entry' }] }))
    actions.recordPressure('T1', 280)
    const t = state.trupps[0]
    expect(t.entryPressureBar).toBe(300)
    expect(t.lastPressureBar).toBe(280)
    expect(t.readings?.map((r) => r.kind)).toEqual(['entry', 'pressure'])
    expect(t.lastContactTime).not.toBe(entry)
  })

  it('records an ordinary Druckmeldung at +1 min once another reading exists', () => {
    const t0 = fresh()
    const first = { t: ago(30_000), bar: 290, kind: 'pressure' as const }
    const { actions, state } = harness({ ...t0, lastPressureBar: 290, lastPressureTime: first.t, readings: [...(t0.readings ?? []), first] })
    actions.recordPressure('T1', 280)
    const t = state.trupps[0]
    expect(t.entryPressureBar).toBe(300)
    expect(t.readings?.map((r) => r.kind)).toEqual(['entry', 'pressure', 'pressure'])
    expect(t.lastPressureBar).toBe(280)
  })

  it('never turns a reading at the Alarmdruck into a correction — the crossing is the emergency', () => {
    const { actions, state } = harness(fresh())
    actions.recordPressure('T1', 90)
    const t = state.trupps[0]
    expect(t.entryPressureBar).toBe(300)
    expect(t.readings?.[t.readings.length - 1]).toMatchObject({ kind: 'alarm', bar: 90 })
  })

  it('is undone as one step, like the form’s correction', () => {
    const { actions, state, timeline } = timed(fresh())
    actions.recordPressure('T1', 280)
    expect(state.trupps[0].entryPressureBar).toBe(280)
    timeline.undo()
    expect(state.trupps[0].entryPressureBar).toBe(300)
    expect(state.trupps[0].readings?.[0].bar).toBe(300)
  })
})

/* ── Ausrüstung (14.09., data model) ─────────────────────────────────────────────────────────── */
describe('setTruppEquipment', () => {
  it('writes the ids, logs the labels in the housekeeping row, and is undoable', () => {
    const lines: string[] = []
    const { actions, state, timeline } = timed(baseTrupp({ no: 2 }), (_i, text) => lines.push(text))
    actions.setTruppEquipment('T1', ['wbk', 'retthaube', 'wbk'])
    // de-duplicated, and printed in the station list's order (Retthaube before WBK)
    expect(state.trupps[0].equipment).toEqual(['wbk', 'retthaube'])
    expect(lines).toEqual([fillTemplate(appConfig.copy.atemschutz.logEditFields, {
      name: '2 (Keller Anna)', changes: fillTemplate(appConfig.copy.atemschutz.changeEquipment, { list: 'Retthaube, WBK' }),
    })])
    timeline.undo()
    expect(state.trupps[0].equipment).toBeUndefined()
  })

  it('an undo takes the edit back and KEEPS the crew-filing marker stamped since (a machine fact, crewFiling)', () => {
    const { actions, state, timeline } = timed(baseTrupp({ no: 2, crewFiled: ['p1'] }))
    actions.setTruppEquipment('T1', ['wbk'])
    // an editor device's observer stamps a second key in between (IncidentWorkspace · crew filing)
    state.trupps = state.trupps.map((t) => ({ ...t, crewFiled: ['p1', 'p2'] }))
    timeline.undo()
    expect(state.trupps[0].equipment).toBeUndefined()
    expect(state.trupps[0].crewFiled).toEqual(['p1', 'p2'])
  })

  it('says «keine» when the last item is taken off, and writes nothing when nothing changed', () => {
    const lines: string[] = []
    const { actions, state } = harness(baseTrupp({ equipment: ['wbk'] }), undefined, (_i, text) => lines.push(text))
    actions.setTruppEquipment('T1', ['wbk'])
    expect(lines).toEqual([])
    actions.setTruppEquipment('T1', [])
    expect(state.trupps[0].equipment).toBeUndefined()
    expect(lines).toEqual([fillTemplate(appConfig.copy.atemschutz.logEditFields, {
      name: 'Keller Anna', changes: appConfig.copy.atemschutz.changeEquipmentNone,
    })])
  })
})

/* ── «In diesen Trupp verschieben» (11.09., user report) ────────────────────────────────────
 * The double-assignment warning named the obstacle and left the operator to throw the form away,
 * find the other card, edit it and start over. This is that round trip as one tap — and the
 * safety rule around it: never out of a crew that is still out there. */
describe('transferOutOfTrupp — the warning’s own way out', () => {
  const standby = (over: Partial<Trupp> = {}): Trupp => baseTrupp({
    status: 'angemeldet', entryTime: '', lastContactTime: '',
    name: 'Keller Anna', members: ['Frei Nina', 'Amrein Patrick'],
    leaderPersonId: 'p1', memberPersonIds: ['p2', 'p3'], ...over,
  })

  it('takes the AdF out and writes ONE row that says where they went', () => {
    const rows: { text: string; subjectId?: string }[] = []
    const { actions, state } = harness(standby(), undefined, undefined, rows)
    expect(actions.transferOutOfTrupp('T1', ['p2'], 'Müller Hans')).toBe(true)
    expect(state.trupps[0]).toMatchObject({
      name: 'Keller Anna', members: ['Amrein Patrick'], leaderPersonId: 'p1', memberPersonIds: ['p3'],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].text).toBe(fillTemplate(appConfig.copy.atemschutz.logMovedOut,
      { name: 'Keller Anna', person: 'Frei Nina', to: 'Müller Hans' }))
    // the row is ABOUT that Trupp, which is what files it under «Atemschutz» and lets the crew
    // enumeration in it print its Gruppenführer (lib/report · journalRows · truppIds)
    expect(rows[0].subjectId).toBe('T1')
  })

  // the Trupp's name IS its Gruppenführer, so handing the leader over renames it — and the marker
  // that carries that name has to follow, exactly as an ordinary edit does
  it('promotes the next member when the Gruppenführer leaves, marker label included', () => {
    const marker: Entity = { id: 'e1', kind: 'team', layer: 'einheiten', coord: [7.5, 47.4], truppId: 'T1', label: 'Keller A.' }
    const { actions, state } = harness(standby({ entityId: 'e1' }), { entities: [marker] })
    expect(actions.transferOutOfTrupp('T1', ['p1'], 'Müller Hans')).toBe(true)
    expect(state.trupps[0]).toMatchObject({ name: 'Frei Nina', members: ['Amrein Patrick'], leaderPersonId: 'p2' })
    expect(state.doc.entities[0].label).toBe('Frei Nina')
  })

  /* ⚠️ Its Kontaktuhr is running and the Atemschutzüberwachung is watching exactly these people.
   * The form hides the action in that state; this pins that the ACTION refuses it too — a guard
   * that lives only in the view is one a second call site walks past. */
  it('refuses to move anybody out of a Trupp that is deployed — nothing written, no row', () => {
    const rows: { text: string }[] = []
    const { actions, state } = harness(standby({ status: 'aktiv', entryTime: '2026-07-06T10:00:00Z' }), undefined, undefined, rows)
    expect(actions.transferOutOfTrupp('T1', ['p2'], 'Müller Hans')).toBe(false)
    expect(state.trupps[0].members).toEqual(['Frei Nina', 'Amrein Patrick'])
    expect(rows).toHaveLength(0)
  })

  /* The tag scan can bring two of one crew (components/TagScan · «Verschieben und übernehmen»).
   * Two single calls in one tick each started from the ORIGINAL crew, and the second put the first
   * person back (Sol review 19.11.2026): one call, each removal on what the one before left. */
  it('takes two of one crew out in ONE move – one row, one undo step', () => {
    const lines: string[] = []
    const { actions, state, timeline } = timed(standby(), (_icon, text) => lines.push(text))
    expect(actions.transferOutOfTrupp('T1', ['p2', 'p3'], 'Müller Hans')).toBe(true)
    expect(state.trupps[0]).toMatchObject({ name: 'Keller Anna', members: [], leaderPersonId: 'p1', memberPersonIds: [] })
    expect(lines).toEqual([fillTemplate(appConfig.copy.atemschutz.logMovedOut,
      { name: 'Keller Anna', person: 'Frei Nina, Amrein Patrick', to: 'Müller Hans' })])
    timeline.undo()
    expect(state.trupps[0]).toMatchObject({ members: ['Frei Nina', 'Amrein Patrick'], memberPersonIds: ['p2', 'p3'] })
  })

  it('refuses to rewrite a Trupp that is abgemeldet (raus) – it holds nobody any more', () => {
    const { actions, state } = timed(standby({ status: 'raus', exitTime: '2026-07-06T10:40:00Z' }))
    expect(actions.transferOutOfTrupp('T1', ['p2'], 'Müller Hans')).toBe(false)
    expect(state.trupps[0].members).toEqual(['Frei Nina', 'Amrein Patrick'])
  })

  it('refuses a batch that would empty the crew – nothing written', () => {
    const { actions, state } = timed(standby())
    expect(actions.transferOutOfTrupp('T1', ['p1', 'p2', 'p3'], 'Müller Hans')).toBe(false)
    expect(state.trupps[0].members).toEqual(['Frei Nina', 'Amrein Patrick'])
  })

  it('refuses to empty a Trupp — that is a deletion, and it has its own button', () => {
    const { actions, state } = harness(standby({ members: [], memberPersonIds: [] }))
    expect(actions.transferOutOfTrupp('T1', ['p1'], 'Müller Hans')).toBe(false)
    expect(state.trupps[0].name).toBe('Keller Anna')
  })

  // …and the crew fields ONLY: the other Trupp's clocks and its Druckprotokoll are untouched,
  // which is the invariant that lets this be a one-tap action at all
  // (a Trupp that was inside and stands by again keeps the rows of its run, reactivateTrupp ·
  // standby; one still `raus` holds nobody and is never rewritten, lib/atemschutz · truppGroupTransfer)
  it('never touches the other Trupp’s clocks or readings', () => {
    const t = standby({ entryPressureBar: 290, lowestBar: 290, readings: [
      { t: '2026-07-06T10:00:00Z', bar: 300, kind: 'entry' }, { t: '2026-07-06T10:40:00Z', bar: 120, kind: 'exit' },
      { t: '2026-07-06T10:50:00Z', bar: 290, kind: 'registered' }] })
    const { actions, state } = harness(t)
    expect(actions.transferOutOfTrupp('T1', ['p2'])).toBe(true)
    expect(state.trupps[0]).toMatchObject({ status: 'angemeldet', entryTime: '', lastContactTime: '', entryPressureBar: 290, lowestBar: 290 })
    // the measured log is untouched; the ONE row added is the crew as it now stands (12.09.),
    // which is what the Rapport reads «14:40 Frei Nina → Trupp 2» off
    expect(state.trupps[0].readings).toEqual([
      ...t.readings!,
      { t: expect.any(String), bar: 290, kind: 'crew', crew: { name: 'Keller Anna', members: ['Amrein Patrick'] } },
    ])
  })

  /* …and «in Trupp Frei Nina gewechselt» on the row about Frei Nina is not an answer: that is the
   * case where the transferred person IS the new Trupp's Gruppenführer, so the destination half
   * of the sentence would repeat the name it already carries. */
  it('drops the destination when it is nameless — or is the person being moved', () => {
    const rows: { text: string }[] = []
    const plain = fillTemplate(appConfig.copy.atemschutz.logMovedOutPlain,
      { name: 'Keller Anna', person: 'Frei Nina' })
    const a = harness(standby(), undefined, undefined, rows)
    a.actions.transferOutOfTrupp('T1', ['p2'])
    const b = harness(standby(), undefined, undefined, rows)
    b.actions.transferOutOfTrupp('T1', ['p2'], 'Frei Nina')
    expect(rows.map((r) => r.text)).toEqual([plain, plain])
  })
})

/* ── A Trupp that is OUT stays correctable (09.09., Feldentscheid) ─────────────────────────────
 * «Bearbeiten» left the ⋯ menu the moment a Trupp reported out — and that is when the mistakes
 * are found: the crew was wrong, an AdF joined and was never entered, the Auftrag has a typo. All
 * of it prints on the Rapport, which is read long after the Austritt. `editTrupp` never carried a
 * status guard; what these pin is that the record and the Verlauf move together on an out Trupp,
 * the way they do on a live one. */
describe('editTrupp on a Trupp that has come out', () => {
  const out = (over: Partial<Trupp> = {}): Trupp => baseTrupp({
    status: 'raus', exitTime: '2026-07-06T10:30:00Z', auftrag: 'loeschen', funkkanal: 5,
    // the Anmeldung was typed 200 for 300 — the mistake this edit exists to fix
    entryPressureBar: 200, lowestBar: 200,
    readings: [
      { t: '2026-07-06T10:00:00Z', bar: 200, kind: 'entry' },
      { t: '2026-07-06T10:20:00Z', bar: 240, kind: 'pressure' },
      { t: '2026-07-06T10:30:00Z', bar: 240, kind: 'exit' },
    ],
    ...over,
  })

  it('writes the correction into the record and names it in the Verlauf', () => {
    const lines: string[] = []
    const { actions, state } = harness(out(), undefined, (_i, text) => lines.push(text))
    actions.editTrupp('T1', {
      name: 'Keller Anna', members: ['Meier Hans'], pressure: 200,
      auftrag: 'retten', ziel: '2OG links', funkkanal: 7,
    })
    const t = state.trupps[0]
    expect(t.members).toEqual(['Meier Hans'])
    expect(t.auftrag).toBe('retten')
    expect(t.funkkanal).toBe(7)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('Meier Hans dazugekommen')
    expect(lines[0]).toContain('Auftrag Retten – 2OG links')
    expect(lines[0]).toContain('Funkkanal 5 → 7')
  })

  /* ⚠️ …the Eingangsdruck included. On an out Trupp this rewrites the entry reading of a run that
   * is over — which is the point: everything the Rapport derives from it (Verbrauch, «tiefster
   * Druck») was computed against a number somebody typed wrong, and the form says so under the
   * field («Korrigiert den erfassten Eingangsdruck»). */
  it('corrects the finished run’s Eingangsdruck, and re-derives what hangs off it', () => {
    const { actions, state } = harness(out())
    actions.editTrupp('T1', { name: 'Keller Anna', pressure: 300, auftrag: 'loeschen', funkkanal: 5 })
    const t = state.trupps[0]
    expect(t.entryPressureBar).toBe(300)
    expect(t.readings?.[0].bar).toBe(300)
    expect(t.readings?.[1].bar).toBe(240) // a reading actually taken is never rewritten
    expect(t.lowestBar).toBe(240)
    expect(t.status).toBe('raus') // …and correcting a record does not put the crew back inside
    expect(t.exitTime).toBe('2026-07-06T10:30:00Z')
  })
})

/* The Art of a Trupp, changed after the fact (04.09.). Until then a Verkehrstrupp that ended up
 * going in under PA had to be deleted and registered again — throwing away the record of a crew
 * that was already working. What matters is not the flag but what it drags along: a safety watch
 * starts or stops, and the log has to be able to say when. */
describe('useTruppActions — hoch- und zurückstufen', () => {
  const plain = (over: Partial<Trupp> = {}): Trupp => baseTrupp({
    kind: 'einfach', entryPressureBar: 0, lowestBar: 0,
    readings: [{ t: '2026-07-06T10:00:00Z', bar: 0, kind: 'entry' }],
    ...over,
  })

  it('starts the Überwachung NOW, not at the Eintritt', () => {
    const { actions, state } = harness(plain({ lastContactTime: '' }))
    const before = Date.now()
    actions.editTrupp('T1', { name: 'Keller Anna', pressure: 300, kind: 'atemschutz' })

    const t = state.trupps[0]
    expect(t.kind).toBe('atemschutz')
    // ⚠️ the contact clock is stamped at the change. Counted from the Eintritt, a crew that has
    // been inside for forty minutes would be überfällig in the same second — with the tone going
    // off over a Trupp nobody had failed to reach.
    expect(Date.parse(t.lastContactTime)).toBeGreaterThanOrEqual(before)
    // …and the Einsatzzeit is NOT restarted: putting a mask on does not re-send the crew
    expect(t.entryTime).toBe('2026-07-06T10:00:00Z')
  })

  it('logs the Eingangsdruck as its own row instead of rewriting the Eintritt', () => {
    const { actions, state } = harness(plain())
    actions.editTrupp('T1', { name: 'Keller Anna', pressure: 300, kind: 'atemschutz' })

    const readings = state.trupps[0].readings ?? []
    expect(readings).toHaveLength(2)
    // the Eintritt stays exactly as it was recorded — the Trupp did NOT go in under PA
    expect(readings[0]).toMatchObject({ kind: 'entry', bar: 0 })
    expect(readings[1]).toMatchObject({ kind: 'paOn', bar: 300 })
    // …and everything the card measures against is the new cylinder
    expect(state.trupps[0].entryPressureBar).toBe(300)
    expect(state.trupps[0].lowestBar).toBe(300)
  })

  it('keeps the whole Atemschutz record when a Trupp is stood down to a work squad', () => {
    const t = baseTrupp({
      lastPressureBar: 180, lowestBar: 180,
      readings: [
        { t: '2026-07-06T10:00:00Z', bar: 300, kind: 'entry' },
        { t: '2026-07-06T10:20:00Z', bar: 180, kind: 'pressure' },
      ],
    })
    const { actions, state } = harness(t)
    actions.editTrupp('T1', { name: 'Keller Anna', pressure: 300, kind: 'einfach' })

    const now = state.trupps[0]
    expect(now.kind).toBe('einfach')
    // the Atemschutz-Einsatz happened and the sheet still prints it — only the watching stops
    expect(now.entryPressureBar).toBe(300)
    expect(now.lowestBar).toBe(180)
    expect(now.readings?.slice(0, 2)).toEqual(t.readings)
    expect(now.readings?.[2]).toMatchObject({ kind: 'paOff', bar: 180 })
  })

  it('leaves a Trupp alone when the Art did not actually change', () => {
    const { actions, state } = harness(baseTrupp({ readings: [{ t: '2026-07-06T10:00:00Z', bar: 300, kind: 'entry' }] }))
    actions.editTrupp('T1', { name: 'Keller Anna', pressure: 300, kind: 'atemschutz' })
    expect(state.trupps[0].readings).toHaveLength(1) // no paOn row for a Trupp that already was one
  })
})

// A Rückzug is ordered by the EL / Truppüberwacher or reported by the Trupp, and a Fortsetzen
// means the Trupp was reached and sent back in. Both are radio contacts, so both must reset the
// contact clock — otherwise the card keeps showing «überfällig» for a Trupp somebody just spoke to.
/* ⚠️ «Rückzug» and «Einsatz fortgesetzt» stood under each other and read as a contradiction
 * (04.09., Feldtest Manuel). The second row takes the first back in so many words now, and the
 * reading kind says the same thing («Rückzug abgebrochen») instead of claiming a «Wiedereinstieg»
 * nobody made — the Trupp was never out. */
describe('useTruppActions — calling off a Rückzug', () => {
  it('writes ONE row that takes the Rückzug back and says what holds instead', () => {
    const lines: string[] = []
    const { actions, state } = harness(
      baseTrupp({ status: 'rueckzug', readings: [{ t: '2026-07-06T10:00:00Z', bar: 300, kind: 'rueckzug' }] }),
      undefined, (_i, text) => lines.push(text),
    )
    actions.setTruppStatus('T1', 'aktiv')
    expect(lines).toEqual(['Trupp Keller Anna: Rückzug abgebrochen – Einsatz fortgesetzt'])
    // the reading keeps its own kind, and the Art column now reads the same words
    expect(state.trupps[0].readings?.[1]).toMatchObject({ kind: 'resume' })
    expect(appConfig.copy.atemschutz.readingKind.resume).toBe('Rückzug abgebrochen')
  })
})

describe('useTruppActions — Rückzug / Fortsetzen count as a Funkkontakt', () => {
  const stale = { lastContactTime: '2026-07-06T10:00:00Z', readings: [{ t: '2026-07-06T10:00:00Z', bar: 300, kind: 'entry' as const }] }

  // …and it is written down AS a Rückzug (11.08.). Filed as a plain «Kontakt» it printed on the
  // Atemschutz-Journal as an ordinary radio check — the one row a reconstruction looks for,
  // indistinguishable from the twenty around it.
  it('Rückzug resets the contact clock and appends a Rückzug reading', () => {
    const lines: string[] = []
    const { actions, state } = harness(
      baseTrupp({ status: 'aktiv', lastPressureBar: 140, ...stale }), undefined, (_i, text) => lines.push(text),
    )
    actions.setTruppStatus('T1', 'rueckzug')
    // ⚠️ the row DOCUMENTS what happens instead of asserting a contact nobody confirmed (04.09.,
    // Feldtest Manuel). The clock reset below is unchanged — that is the point: same behaviour,
    // honest sentence.
    expect(lines).toEqual(['Trupp Keller Anna meldet Rückzug – Kontaktuhr zurückgesetzt'])
    const t = state.trupps[0]
    expect(t.status).toBe('rueckzug')
    expect(t.lastContactTime).not.toBe(stale.lastContactTime)
    expect(t.readings).toHaveLength(2)
    expect(t.readings?.[t.readings.length - 1]).toMatchObject({ kind: 'rueckzug', bar: 140 }) // carries the last known Druck
  })

  it('Fortsetzen out of a Rückzug resets the same clock, and says what it was', () => {
    const { actions, state } = harness(baseTrupp({ status: 'rueckzug', ...stale }))
    actions.setTruppStatus('T1', 'aktiv')
    const t = state.trupps[0]
    expect(t.status).toBe('aktiv')
    expect(t.lastContactTime).not.toBe(stale.lastContactTime)
    // ⚠️ 'resume', not 'contact' (19.08.): it is a Kontakt for the clock, but the crew going back
    // IN is the other half of the Rückzug and must not print as one of twenty radio checks.
    expect(t.readings?.[t.readings.length - 1]).toMatchObject({ kind: 'resume', bar: 300 }) // no reading yet → entry pressure
  })

  it('keeps the entry path intact: the FIRST «Eingerückt» still stamps entryTime and an entry reading', () => {
    const { actions, state } = harness(baseTrupp({ status: 'angemeldet', entryTime: '', lastContactTime: '', readings: [] }))
    actions.setTruppStatus('T1', 'aktiv')
    const t = state.trupps[0]
    expect(t.entryTime).toBeTruthy()
    expect(t.lastContactTime).toBe(t.entryTime)
    expect(t.readings).toEqual([{ t: t.entryTime, bar: 300, kind: 'entry', pa: true }])
  })

  it('re-deploy as Reserve keeps the Trupp out of the field: no entryTime, no running clock', () => {
    const out = baseTrupp({ status: 'raus', exitTime: '2026-07-06T10:30:00Z', lastPressureBar: 40, lowestBar: 40 })
    const { actions, state } = harness(out)
    actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 300 }, true)
    const t = state.trupps[0]
    expect(t.status).toBe('angemeldet')
    expect(t.entryTime).toBe('')
    expect(t.lastContactTime).toBe('')
    expect(t.exitTime).toBeUndefined()
    // the fresh cylinder was READ — that reading opens the log, so a Reserve that is never
    // sent in still prints a Druckverlauf instead of «Kein Druckverlauf erfasst»
    expect(t.readings).toEqual([{ t: expect.any(String), bar: 300, kind: 'registered' }, { t: expect.any(String), bar: 300, kind: 'crew', crew: { name: 'Keller Anna', members: [] } }])
    expect(t.entryPressureBar).toBe(300)
    expect(t.lowestBar).toBe(300) // the old 40 bar must not follow the new bottle
    // and the standby Trupp is genuinely off the contact clock
    expect(anyTruppInField(state.trupps)).toBe(false)
  })

  it('re-deploy without standby still goes straight into the field (unchanged path)', () => {
    const out = baseTrupp({ status: 'raus', exitTime: '2026-07-06T10:30:00Z' })
    const { actions, state } = harness(out)
    actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 300 })
    const t = state.trupps[0]
    expect(t.status).toBe('aktiv')
    expect(t.entryTime).toBeTruthy()
    expect(t.lastContactTime).toBe(t.entryTime)
    expect(t.readings).toEqual([{ t: t.entryTime, bar: 300, kind: 'entry', pa: true }, { t: expect.any(String), bar: 300, kind: 'crew', crew: { name: 'Keller Anna', members: [] } }])
  })

  it('a Trupp put on standby starts its clock only on the later «Eingerückt»', () => {
    const out = baseTrupp({ status: 'raus', exitTime: '2026-07-06T10:30:00Z' })
    const { actions, state } = harness(out)
    actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 300 }, true)
    actions.setTruppStatus('T1', 'aktiv')
    const t = state.trupps[0]
    expect(t.status).toBe('aktiv')
    expect(t.entryTime).toBeTruthy()
    // the standby reading stays: the log is append-only, and the two rows are two real
    // moments — the cylinder read at the Tafel, then the crew going under PA
    expect(t.readings).toEqual([
      { t: expect.any(String), bar: 300, kind: 'registered' },
      { t: expect.any(String), bar: 300, kind: 'crew', crew: { name: 'Keller Anna', members: [] } },
      { t: t.entryTime, bar: 300, kind: 'entry', pa: true },
    ])
  })

  it('«Raus» ends monitoring, records the Austritt, and does NOT fake a contact', () => {
    const { actions, state } = harness(baseTrupp({ status: 'rueckzug', ...stale }))
    actions.setTruppStatus('T1', 'raus')
    const t = state.trupps[0]
    expect(t.exitTime).toBeTruthy()
    expect(t.lastContactTime).toBe(stale.lastContactTime) // clock untouched — the Trupp is out
    // …and the log SAYS the crew came out, instead of just stopping (19.08.): the printed
    // Atemschutz page is read as a chronology, and the Austritt used to live only in its header
    expect(t.readings?.[t.readings.length - 1]).toMatchObject({ kind: 'exit' })
  })

  // The Sicherungstrupp that stood ready and was stood down. It is closed like any other Trupp,
  // so it must leave the same three traces: a stamp, a line in the Verlauf, and its own state —
  // and NOT be recorded as having come out of a building it never entered.
  it('standing a registered Trupp down stamps a time and logs it as «nicht eingesetzt»', () => {
    const lines: string[] = []
    const { actions, state } = harness(
      baseTrupp({ status: 'angemeldet', entryTime: '', lastContactTime: '' }),
      undefined,
      (_icon, text) => lines.push(text),
    )
    actions.setTruppStatus('T1', 'raus')
    const t = state.trupps[0]
    expect(t.status).toBe('raus')
    expect(t.exitTime).toBeTruthy()   // the timestamp the card + the Rapport print
    expect(t.entryTime).toBe('')      // …and it never went under PA
    expect(truppNeverDeployed(t)).toBe(true)
    expect(lines).toEqual([`Trupp ${t.name} nicht eingesetzt`])
  })

  it('a Trupp that DID go in is logged as «Austritt», not «nicht eingesetzt»', () => {
    const lines: string[] = []
    const { actions, state } = harness(baseTrupp({ status: 'aktiv' }), undefined, (_i, text) => lines.push(text))
    actions.setTruppStatus('T1', 'raus')
    expect(truppNeverDeployed(state.trupps[0])).toBe(false)
    expect(lines).toEqual([`Trupp ${state.trupps[0].name}: Austritt`])
  })
})

/* ── What the crew rows SAY (04.09., Feldtest) ────────────────────────────────────────────────
 * Off one afternoon's screenshots: «Trupp Brunner Thomas (AS) / Müller Hans (AS) / Schmid Peter
 * (AS) angemeldet – Eingangsdruck 0 bar» — a measurement nobody took, on a Trupp with no
 * cylinder. Who LEADS the crew is the other half of that finding and is NOT fixed here: the
 * Gruppenführer wears «AS-GF» as his Funktion, which the Verlauf prints behind his name by
 * itself (lib/roleAssignment · truppRoleNote). These rows stay plain names. */
describe('the Anmeldung/Eintritt rows — the crew, and no invented Druck', () => {
  const crew = { name: 'Brunner Thomas', members: ['Müller Hans', 'Schmid Peter'] }
  const fresh = (over: Partial<Trupp>): Trupp => baseTrupp({
    ...crew, status: 'angemeldet', entryTime: '', lastContactTime: '', readings: [], ...over,
  })
  const lined = (t: Trupp) => {
    const lines: string[] = []
    return { lines, ...harness(t, undefined, (_i, text) => lines.push(text)) }
  }

  it('leaves the Eingangsdruck out for a Trupp OHNE Atemschutz — there is no cylinder to read', () => {
    const { actions, lines } = lined(fresh({ kind: 'einfach', entryPressureBar: 0 }))
    actions.createTrupp(fresh({ kind: 'einfach', entryPressureBar: 0 }))
    // …and SAYS it went without one, because `logRegisterPlain` does not (09.09.)
    expect(lines[0]).toBe('Trupp 1 (Brunner Thomas / Müller Hans / Schmid Peter) angemeldet – ohne Atemschutz')
    expect(lines[0]).not.toContain('bar')
  })

  it('…and for an Atemschutz-Trupp whose gauge was not read: 0 bar is never an Eingangsdruck', () => {
    const { actions, lines } = lined(fresh({ entryPressureBar: 0 }))
    actions.createTrupp(fresh({ entryPressureBar: 0 }))
    expect(lines[0]).not.toContain('bar')
  })

  it('keeps the Eingangsdruck where one was actually measured', () => {
    const { actions, lines } = lined(fresh({ entryPressureBar: 300 }))
    actions.createTrupp(fresh({ entryPressureBar: 300 }))
    expect(lines[0]).toBe('Trupp 1 (Brunner Thomas / Müller Hans / Schmid Peter) angemeldet – Eingangsdruck 300 bar')
  })

  // ⚠️ No role word anywhere in these strings (reverted 04.09., same day): every one of them
  // would arrive a second time behind the same name, because the Verlauf renders each person's
  // Funktion on their first mention in the row.
  it('names the crew the same way on the Eintritt and on every row after it', () => {
    const { actions, lines } = lined(fresh({ entryPressureBar: 300 }))
    actions.setTruppStatus('T1', 'aktiv')
    expect(lines[0]).toBe('Trupp Brunner Thomas / Müller Hans / Schmid Peter: Eintritt')
    actions.recordContact('T1')
    expect(lines[1]).toBe('Trupp Brunner Thomas / Müller Hans / Schmid Peter: Kontakt bestätigt')
  })

  it('invents nobody on a one-man Trupp', () => {
    const solo = fresh({ name: 'Brunner Thomas', members: undefined, entryPressureBar: 300 })
    const { actions, lines } = lined(solo)
    actions.createTrupp(solo)
    expect(lines[0]).toBe('Trupp 1 (Brunner Thomas) angemeldet – Eingangsdruck 300 bar')
  })

  /* ── …and WHAT the Trupp was registered for (09.09., Feldentscheid) ──────────────────────────
   * The Anmeldung is one of the three rows that ESTABLISH a deployment, and it named only the
   * crew and the cylinder — so the Verlauf could not be read back into an Einsatz without the
   * Tafel beside it. Auftrag, Ziel, Leitung and Kanal ride along; the lean lifecycle rows do not
   * (see the Eintritt/Kontakt test above, which is unchanged). */
  it('names the deployment the Anmeldung opens — Auftrag, Ziel, Ltg. and Kanal', () => {
    const full = fresh({
      name: 'Amstad Manuel', members: ['Meier Alessandro'], entryPressureBar: 300,
      auftrag: 'loeschen', ziel: 'Dach via Schiebeleiter', lineNo: 1, funkkanal: 11,
    })
    const { actions, lines } = lined(full)
    actions.createTrupp(full)
    expect(lines[0]).toBe(
      'Trupp 1 (Amstad Manuel / Meier Alessandro) angemeldet – Eingangsdruck 300 bar'
      + ' – Löschen – Dach via Schiebeleiter · Ltg. 1 · Kanal 11',
    )
  })

  it('…and stays the short row when there is nothing extra to say — nothing is invented', () => {
    const bare = fresh({ name: 'Brunner Thomas', members: undefined, entryPressureBar: 300 })
    const { actions, lines } = lined(bare)
    actions.createTrupp(bare)
    expect(lines[0]).toBe('Trupp 1 (Brunner Thomas) angemeldet – Eingangsdruck 300 bar')
    expect(lines[0]).not.toContain('Ltg.')
    expect(lines[0]).not.toContain('Kanal')
  })
})

/* ── One tap, one record (04.09., Feldtest) ───────────────────────────────────────────────────
 * The same afternoon's Verlauf carried «Austritt 2×» and «erneuter Eintritt … 2×». Every one of
 * these buttons sits under a finger that has just been told nothing happened — the board
 * re-sorts, the phone is a beat behind, a second tablet shows the same card — so the tap came
 * twice. Each test acts, then re-harnesses on the Trupp AS IT NOW STANDS, which is exactly what
 * the second tap acts on after the re-render (the actions capture `trupps` per render). */
describe('useTruppActions — a second tap on a state the Trupp already holds records nothing', () => {
  beforeEach(() => { ui.toasts.length = 0 })
  const again = (t: Trupp, lines: string[]) => harness(t, undefined, (_i, text) => lines.push(text))

  it('«Raus melden» twice writes ONE Austritt and keeps the exit stamp it recorded', () => {
    const lines: string[] = []
    const first = again(baseTrupp({ status: 'aktiv' }), lines)
    first.actions.setTruppStatus('T1', 'raus')
    const out = first.state.trupps[0]
    const second = again(out, lines)
    second.actions.setTruppStatus('T1', 'raus')
    expect(lines).toEqual([`Trupp ${out.name}: Austritt`])
    expect(second.state.trupps[0].exitTime).toBe(out.exitTime)
    expect(second.state.trupps[0].readings?.filter((r) => r.kind === 'exit')).toHaveLength(1)
    // no confirm toasts on the board at all since 09.09. — the ↶ pair is the way back
    expect(ui.toasts).toHaveLength(0)
  })

  it('«Einrücken» twice does not turn the second tap into a «Einsatz fortgesetzt»', () => {
    const lines: string[] = []
    const first = again(baseTrupp({ status: 'angemeldet', entryTime: '', lastContactTime: '', readings: [] }), lines)
    first.actions.setTruppStatus('T1', 'aktiv')
    const inField = first.state.trupps[0]
    const second = again(inField, lines)
    second.actions.setTruppStatus('T1', 'aktiv')
    expect(lines).toEqual([`Trupp ${inField.name}: Eintritt`])
    expect(second.state.trupps[0].entryTime).toBe(inField.entryTime)
    expect(second.state.trupps[0].readings?.map((r) => r.kind)).toEqual(['entry'])
  })

  it('«Wieder einrücken» twice does not restart the deployment it has just started', () => {
    const lines: string[] = []
    const first = again(baseTrupp({ status: 'raus', exitTime: '2026-07-06T10:30:00Z', lowestBar: 40 }), lines)
    const f: TruppFields = { name: 'Keller Anna', pressure: 300 }
    first.actions.reactivateTrupp('T1', f)
    const back = first.state.trupps[0]
    const second = again(back, lines)
    second.actions.reactivateTrupp('T1', f)
    expect(lines).toEqual([`Trupp ${back.name}: erneuter Eintritt – Eingangsdruck 300 bar`])
    expect(second.state.trupps[0].entryTime).toBe(back.entryTime)
    expect(second.state.trupps[0].readings).toHaveLength(back.readings?.length ?? 0)
  })
})

/* ── The same tap twice inside ONE frame (04.09., Manuel's Rapport) ───────────────────────────
 * The state guards above read the Trupp as the render sees it — and two taps that land in the
 * same frame BOTH see the pre-tap Trupp, because React has not re-rendered in between. That is
 * how «erneuter Eintritt 2×» reached Antoine's card at 16:24. These tests use ONE actions object
 * for both calls, which is exactly that situation. */
describe('useTruppActions — two taps in one frame', () => {
  beforeEach(() => { ui.toasts.length = 0 })

  it('«Raus melden» twice writes ONE Austritt and stamps one exit', () => {
    const lines: string[] = []
    const { actions, state } = harness(baseTrupp({ status: 'aktiv' }), undefined, (_i, text) => lines.push(text))
    actions.setTruppStatus('T1', 'raus')
    actions.setTruppStatus('T1', 'raus')
    expect(lines).toEqual([`Trupp ${state.trupps[0].name}: Austritt`])
    expect(state.trupps[0].readings?.filter((r) => r.kind === 'exit')).toHaveLength(1)
    // no confirm toasts on the board at all since 09.09. — the ↶ pair is the way back
    expect(ui.toasts).toHaveLength(0)
  })

  it('«Einrücken» twice does not add a «Einsatz fortgesetzt» behind the Eintritt', () => {
    const lines: string[] = []
    const { actions, state } = harness(
      baseTrupp({ status: 'angemeldet', entryTime: '', lastContactTime: '', readings: [] }),
      undefined, (_i, text) => lines.push(text),
    )
    actions.setTruppStatus('T1', 'aktiv')
    actions.setTruppStatus('T1', 'aktiv')
    expect(lines).toEqual([`Trupp ${state.trupps[0].name}: Eintritt`])
    expect(state.trupps[0].readings?.map((r) => r.kind)).toEqual(['entry'])
  })

  it('«Wieder einrücken» twice re-deploys once', () => {
    const lines: string[] = []
    const { actions, state } = harness(
      baseTrupp({ status: 'raus', exitTime: '2026-07-06T10:30:00Z' }),
      undefined, (_i, text) => lines.push(text),
    )
    const f: TruppFields = { name: 'Keller Anna', pressure: 300 }
    actions.reactivateTrupp('T1', f)
    actions.reactivateTrupp('T1', f)
    expect(lines).toEqual(['Trupp Keller Anna: erneuter Eintritt – Eingangsdruck 300 bar'])
    expect(state.trupps[0].readings?.filter((r) => r.kind === 'entry')).toHaveLength(1)
  })

  /* ⚠️ …and the rows NAME their Trupp, so the Verlauf can tell a repeated line from a second real
   * cycle: «Austritt · Eintritt · Austritt» must stay three rows (lib/verlauf · repeatRuns). */
  it('files every lifecycle row under the Trupp it is about', () => {
    const rows: { text: string; subjectId?: string }[] = []
    const { actions } = harness(baseTrupp({ status: 'aktiv' }), undefined, () => {}, rows)
    actions.recordContact('T1')
    actions.setTruppStatus('T1', 'raus')
    expect(rows.map((r) => r.subjectId)).toEqual(['T1', 'T1'])
  })
})

/* ── «Wieder einrücken» is a full edit, and the record has to say so (04.09., Feldtest:
 * «Funkkanal wird gar nicht protokolliert») ───────────────────────────────────────────────── */
describe('useTruppActions — what changed on the way back in', () => {
  const out = (over: Partial<Trupp> = {}) => baseTrupp({
    status: 'raus', exitTime: '2026-07-06T10:30:00Z', auftrag: 'loeschen', funkkanal: 5, ...over,
  })
  const lined = (t: Trupp) => {
    const lines: string[] = []
    return { lines, ...harness(t, undefined, (_i, text) => lines.push(text)) }
  }

  it('names the new Auftrag and the new Funkkanal beside the re-entry row', () => {
    const { actions, lines } = lined(out())
    actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 300, auftrag: 'retten', ziel: '2OG links', funkkanal: 7 })
    expect(lines).toEqual([
      // the row that OPENS the deployment carries it: Auftrag, Ziel, Kanal (09.09.) …
      'Trupp Keller Anna: erneuter Eintritt – Eingangsdruck 300 bar – Retten – 2OG links · Kanal 7',
      // … and the changes row still says what MOVED, which the state clause cannot
      'Trupp Keller Anna: Auftrag Retten – 2OG links, Funkkanal 5 → 7',
    ])
  })

  /* ── ⚠️ The crew is COMPOSED, not changed (04.09., Manuel's Rapport) ────────────────────────
   * His sheet read «Trupp Bachmann Reto / Pfister Markus / Einstein Albert bereitgestellt» and
   * directly under it «Amrein Patrick, Lüthi Sandra aus dem Trupp genommen, Pfister Markus,
   * Einstein Albert dazugekommen» — naming two people the journal had never shown in that Trupp.
   * They were the crew of the deployment that had ENDED, and «Wieder einrücken» does not change a
   * crew: it says who goes in this time, which the standby/re-entry row above already names in
   * full. Everything else the form can change is still reported. */
  it('never reports the last deployment’s crew as having been taken out of this one', () => {
    const { actions, lines } = lined(out({
      name: 'Bachmann Reto', members: ['Amrein Patrick', 'Lüthi Sandra'], auftrag: 'loeschen', funkkanal: 5,
    }))
    actions.reactivateTrupp('T1', {
      name: 'Bachmann Reto', members: ['Pfister Markus', 'Einstein Albert'],
      pressure: 300, auftrag: 'loeschen', funkkanal: 5,
    }, true)
    expect(lines).toEqual([
      'Trupp Bachmann Reto / Pfister Markus / Einstein Albert bereitgestellt – noch kein Eintritt – Löschen · Kanal 5',
    ])
    expect(lines.join(' ')).not.toContain('Amrein Patrick')
    expect(lines.join(' ')).not.toContain('genommen')
  })

  it('…and still reports what the re-deploy form DID change beside the crew', () => {
    const { actions, lines } = lined(out({
      name: 'Bachmann Reto', members: ['Amrein Patrick'], auftrag: 'loeschen', funkkanal: 5,
    }))
    actions.reactivateTrupp('T1', {
      name: 'Bachmann Reto', members: ['Pfister Markus'], pressure: 300, auftrag: 'retten', funkkanal: 7,
    })
    expect(lines).toEqual([
      'Trupp Bachmann Reto / Pfister Markus: erneuter Eintritt – Eingangsdruck 300 bar – Retten · Kanal 7',
      'Trupp Bachmann Reto / Pfister Markus: Auftrag Retten, Funkkanal 5 → 7',
    ])
  })

  it('says nothing extra when the Trupp goes back in unchanged — the fresh bottle is not a correction', () => {
    const { actions, lines } = lined(out({ entryPressureBar: 60 }))
    actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 300, auftrag: 'loeschen', funkkanal: 5 })
    expect(lines).toEqual(['Trupp Keller Anna: erneuter Eintritt – Eingangsdruck 300 bar – Löschen · Kanal 5'])
  })

  it('leaves the Eingangsdruck out of the re-entry row for a Trupp ohne Atemschutz', () => {
    const { actions, lines } = lined(out({ kind: 'einfach', entryPressureBar: 0 }))
    actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 0, auftrag: 'loeschen', funkkanal: 5, kind: 'einfach' })
    // ⚠️ «ohne Atemschutz» exactly ONCE: `logReenterNoAs` says it, so the clause does not
    expect(lines).toEqual(['Trupp Keller Anna: erneuter Eintritt – ohne Atemschutz – Löschen · Kanal 5'])
  })

  /* ── The ART is answered afresh for each deployment (04.09., Feldtest: «Bei Wieder einrücken
   * (AS) habe ich keine Auswahl ob mit oder ohne AS») ─────────────────────────────────────────
   * The crew that fought the fire under PA goes back in to clear up without it, and the
   * Verkehrstrupp that has finished puts masks on for the cellar. */
  it('sends a Trupp back in WITHOUT Atemschutz: no watch, no invented Druck, and the row says so', () => {
    const { actions, lines, state } = lined(out({ entryPressureBar: 300, lowestBar: 60, lastPressureBar: 60 }))
    actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 0, auftrag: 'loeschen', funkkanal: 5, kind: 'einfach' })
    const t = state.trupps[0]
    expect(t.kind).toBe('einfach')
    expect(isAtemschutzTrupp(t)).toBe(false)
    // nothing is being watched any more — the same gate every alarm surface reads
    expect(anyTruppInField([t])).toBe(false)
    // the Eintritt of THIS deployment still lands in the log: the printed Detailprotokoll reads
    // its spans off these rows, so a plain re-deployment must not go missing from the sheet
    expect(t.readings?.[t.readings.length - 2]).toMatchObject({ kind: 'entry', bar: 0 })
    expect(t.readings?.[t.readings.length - 1]).toMatchObject({ kind: 'crew' })
    // …and no paOff: the Atemschutz-Einsatz ended at its Austritt, not now
    expect(t.readings?.some((r) => r.kind === 'paOff')).toBe(false)
    expect(lines).toEqual([
      // ⚠️ the Eintritt SAYS it went in without masks (04.09., Manuel) …
      'Trupp Keller Anna: erneuter Eintritt – ohne Atemschutz – Löschen · Kanal 5',
      // … and the Art CHANGING rides in the changes row — same wording as the ⋯ «Bearbeiten»
      // path, and first in the list, because it is the entry that turns a safety watch off
      'Trupp Keller Anna: nicht mehr unter Atemschutz',
    ])
  })

  it('sends a plain Trupp back in UNDER Atemschutz, on the fresh cylinder it was given', () => {
    const { actions, lines, state } = lined(out({ kind: 'einfach', entryPressureBar: 0, lowestBar: 0 }))
    actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 300, auftrag: 'loeschen', funkkanal: 5, kind: 'atemschutz' })
    const t = state.trupps[0]
    expect(isAtemschutzTrupp(t)).toBe(true)
    expect(t.entryPressureBar).toBe(300)
    expect(t.lowestBar).toBe(300)
    expect(anyTruppInField([t])).toBe(true) // the contact clock runs again
    expect(t.readings?.some((r) => r.kind === 'paOn')).toBe(false)
    expect(lines).toEqual([
      'Trupp Keller Anna: erneuter Eintritt – Eingangsdruck 300 bar – Löschen · Kanal 5',
      'Trupp Keller Anna: jetzt unter Atemschutz',
    ])
  })

  it('says nothing about the Art when the Trupp goes back in as what it was', () => {
    const { actions, lines } = lined(out({ entryPressureBar: 300 }))
    actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 300, auftrag: 'loeschen', funkkanal: 5, kind: 'atemschutz' })
    expect(lines).toEqual(['Trupp Keller Anna: erneuter Eintritt – Eingangsdruck 300 bar – Löschen · Kanal 5'])
    // …and the card is not stamped with a decision nobody made (types · TruppKind: absent = PA)
    expect('kind' in (lined(out({ entryPressureBar: 300 })).state.trupps[0] as object)).toBe(false)
  })
})

// ⚠️ 03.09.: the Rapport carried seven «Überfällig» lines and not one ending, and Fabich's 06:50
// alarm twice — once per open tablet. Both halves are pinned here.
describe('the Atemschutz-Alarm rows — what ended it, and once for the whole Einsatz', () => {
  /** the harness with the row's id + text, which is what these two fixes are about */
  const rowHarness = (trupp: Trupp, rows: { text: string; id?: string }[]) => harness(trupp, undefined, () => {}, rows)

  it('names the whole crew and mints the row under the Trupp + Turnus, not the device clock', () => {
    const rows: { text: string; id?: string }[] = []
    const { actions } = rowHarness(baseTrupp({ name: 'Fabich Mischa', members: ['Dürring Jan'] }), rows)
    actions.logTruppAlarm('T1', 'ueberfaellig', '2026-07-06T10:00:00Z')
    actions.logTruppAlarm('T1', 'ueberfaellig', '2026-07-06T10:00:00Z') // a second device, same turnus
    expect(rows[0].text).toBe('Atemschutz-Alarm: Trupp Fabich Mischa / Dürring Jan – Überfällig')
    expect(rows[0].id).toBe('azal-T1-2026-07-06T10:00:00Z')
    expect(rows[1].id).toBe(rows[0].id) // …so the server keeps exactly one of them
  })

  it('an alarm that ran from «Wieder öffnen» on is ended by the Austritt', () => {
    const rows: { text: string; id?: string }[] = []
    const restart = '2026-07-06T10:20:00Z'
    const { actions } = rowHarness(baseTrupp({ name: 'Fabich Mischa', lastContactTime: restart, contactRestartedAt: restart, contactBeforeRestart: '2026-07-06T10:00:00Z',
      status: 'raus', exitTime: '2026-07-06T10:30:00Z', readings: [{ t: '2026-07-06T10:30:00Z', bar: 200, kind: 'exit' }] }), rows)
    actions.logTruppAlarmCleared('T1', restart)
    expect(rows.map((r) => r.text)).toEqual(['Atemschutz-Alarm beendet: Trupp Fabich Mischa – Austritt'])
  })

  it('an alarm that runs again after its end says so, under rows of its own', () => {
    const rows: { text: string; id?: string }[] = []
    const { actions } = rowHarness(baseTrupp({ name: 'Fabich Mischa' }), rows)
    actions.logTruppAlarm('T1', 'ueberfaellig', '2026-07-06T10:00:00Z', false, 2)
    actions.logTruppAlarmCleared('T1', '2026-07-06T10:00:00Z', undefined, false, undefined, 2)
    expect(rows[0].text).toBe('Atemschutz-Alarm läuft wieder: Trupp Fabich Mischa – Überfällig')
    expect(rows.map((r) => r.id)).toEqual(['azal-T1-2026-07-06T10:00:00Z~2', 'azcl-T1-2026-07-06T10:00:00Z~2'])
  })

  // ⚠️ 23.09.2026 (post-mortem D5): the ROWS were single, the audit events beside them were not —
  // three tablets on one login, three `atemschutz.alarm` events. The emit now names the row it
  // belongs to, so every device derives the same client_id (lib/eventScope · observedEventId).
  it('keys the audit events on the same identity as the rows, with nothing device-local in them', () => {
    const emitted: [string, Record<string, unknown> | undefined, { observed?: string } | undefined][] = []
    const devices = [0, 1, 2].map(() => {
      const h = harness(baseTrupp({ name: 'Fabich Mischa' }))
      return useTruppActions({ ...h.deps, emit: (op, payload, opts) => { emitted.push([op, payload, opts]) } })
    })
    for (const d of devices) {
      d.logTruppAlarm('T1', 'ueberfaellig', '2026-07-06T10:00:00Z')
      d.logTruppAlarmCleared('T1', '2026-07-06T10:00:00Z')
    }
    const alarms = emitted.filter(([op]) => op === 'atemschutz.alarm')
    const cleared = emitted.filter(([op]) => op === 'atemschutz.alarm.cleared')
    expect(alarms).toHaveLength(3)
    expect(new Set(alarms.map((e) => JSON.stringify(e))).size).toBe(1)
    expect(alarms[0]).toEqual(['atemschutz.alarm', { id: 'T1', status: 'ueberfaellig' }, { observed: 'azal-T1-2026-07-06T10:00:00Z' }])
    expect(new Set(cleared.map((e) => JSON.stringify(e))).size).toBe(1)
    expect(cleared[0][2]).toEqual({ observed: 'azcl-T1-2026-07-06T10:00:00Z' })
  })

  it('reads what ENDED the alarm off the Trupp’s own log, never guesses it', () => {
    const cases: [Trupp['readings'], string][] = [
      [[{ t: 'x', bar: 200, kind: 'contact' }], 'Funkkontakt'],
      [[{ t: 'x', bar: 200, kind: 'pressure' }], 'Druckmeldung'],
      [[{ t: 'x', bar: 200, kind: 'rueckzug' }], 'Rückzug'],
      [[{ t: 'x', bar: 200, kind: 'exit' }], 'Austritt'],
      [undefined, 'Kontakt wiederhergestellt'], // nothing to read — the alarm ended all the same
    ]
    for (const [readings, reason] of cases) {
      const rows: { text: string; id?: string }[] = []
      const { actions } = rowHarness(baseTrupp({ name: 'Fabich Mischa', readings }), rows)
      actions.logTruppAlarmCleared('T1', '2026-07-06T10:00:00Z')
      expect(rows[0].text).toBe(`Atemschutz-Alarm beendet: Trupp Fabich Mischa – ${reason}`)
      expect(rows[0].id).toBe('azcl-T1-2026-07-06T10:00:00Z')
    }
  })

  // a longer Funkkontakt-Intervall ended it (atemschutzAlarmLedger · endedBySetting): nobody reached
  // the crew, so the row names the setting — for the plain alarm and for the Notfall line alike
  it('names the SETTING when a setting ended the alarm, not a report that never came', () => {
    const rows: { text: string; id?: string }[] = []
    const { actions } = rowHarness(baseTrupp({ name: 'Fabich Mischa', readings: [{ t: '2026-07-06T10:00:00Z', bar: 300, kind: 'entry' }] }), rows)
    actions.logTruppAlarmCleared('T1', '2026-07-06T10:00:00Z', undefined, false, 'setting')
    actions.logTruppAlarmCleared('T1', '2026-07-06T10:00:00Z', undefined, true, 'setting')
    expect(rows.map((r) => r.text)).toEqual([
      'Atemschutz-Alarm beendet: Trupp Fabich Mischa – Einstellung geändert',
      'Atemschutz-Alarm (Notfall) beendet: Trupp Fabich Mischa – Einstellung geändert',
    ])
  })

  // hunt 11.12.2026, kp-front-2: a report made before the alarm and delivered after it ended the
  // alarm (atemschutzAlarmLedger · lateReport) — the row names THAT report at its own time
  it('names the report on time and its time when it reached the device late', () => {
    const rows: { text: string; id?: string }[] = []
    const { actions } = rowHarness(baseTrupp({ name: 'Fabich Mischa', readings: [
      { t: '2026-07-06T10:00:00Z', bar: 300, kind: 'entry' },
      { t: '2026-07-06T10:04:00Z', bar: 280, kind: 'contact' },
    ] }), rows)
    actions.logTruppAlarmCleared('T1', '2026-07-06T10:00:00Z', undefined, false, { t: '2026-07-06T10:04:00Z', bar: 280, kind: 'contact' })
    expect(rows.map((r) => r.text)).toEqual([
      `Atemschutz-Alarm beendet: Trupp Fabich Mischa – Funkkontakt um ${formatTime(new Date('2026-07-06T10:04:00Z'))} Uhr, verspätet übermittelt`,
    ])
    expect(rows[0].id).toBe('azcl-T1-2026-07-06T10:00:00Z')
  })

  // D5
  it('names the REOPEN when «Wieder öffnen» restarted the clock — no Funkkontakt that never happened', () => {
    const rows: { text: string; id?: string }[] = []
    const reopenAt = '2026-07-06T11:00:00Z'
    const { actions } = rowHarness(baseTrupp({
      name: 'Fabich Mischa', readings: [{ t: 'x', bar: 200, kind: 'contact' }],
      lastContactTime: reopenAt, contactRestartedAt: reopenAt,
    }), rows)
    actions.logTruppAlarmCleared('T1', '2026-07-06T10:00:00Z')
    expect(rows[0].text).toBe('Atemschutz-Alarm beendet: Trupp Fabich Mischa – Kontaktuhr neu gestartet (wieder geöffnet)')
    // …and a real Kontakt given since the restart is a Funkkontakt again
    const later: { text: string; id?: string }[] = []
    const { actions: a2 } = rowHarness(baseTrupp({
      name: 'Fabich Mischa', readings: [{ t: 'x', bar: 200, kind: 'contact' }],
      lastContactTime: '2026-07-06T11:05:00Z', contactRestartedAt: reopenAt,
    }), later)
    a2.logTruppAlarmCleared('T1', '2026-07-06T11:00:00Z')
    expect(later[0].text).toBe('Atemschutz-Alarm beendet: Trupp Fabich Mischa – Funkkontakt')
  })

  // N4
  it('writes the restart-ended row ONLY for an alarm still running at the reopen', () => {
    const reopenAt = '2026-07-06T11:00:00Z'
    const alarmOpenedOn = '2026-07-06T10:00:00Z' // the contact the alarm ran from (its turnus)
    // running at the reopen: the restart replaced exactly that contact → the restart ends it
    const running: { text: string; id?: string }[] = []
    rowHarness(baseTrupp({
      name: 'Fabich Mischa', lastContactTime: reopenAt, contactRestartedAt: reopenAt, contactBeforeRestart: alarmOpenedOn,
    }), running).actions.logTruppAlarmCleared('T1', alarmOpenedOn)
    expect(running.map((r) => r.text)).toEqual(['Atemschutz-Alarm beendet: Trupp Fabich Mischa – Kontaktuhr neu gestartet (wieder geöffnet)'])
    // a late Kontakt (10:39, delivered from an offline phone) had already ended it: its own row is
    // the record — nothing is written at the reopen, and nothing blames the restart
    const ended: { text: string; id?: string }[] = []
    rowHarness(baseTrupp({
      name: 'Fabich Mischa', lastContactTime: reopenAt, contactRestartedAt: reopenAt, contactBeforeRestart: '2026-07-06T10:39:00Z',
    }), ended).actions.logTruppAlarmCleared('T1', alarmOpenedOn)
    expect(ended).toEqual([])
  })

  // the deadline that passed UNDER a Notfall is an alarm of its own (atemschutzAlarmLedger):
  // its own ids, so it never dedupes against the rows above — and its end reads past the Notfall's
  // own readings, since «Raus» under a Notfall writes `exit` and then `notfallEnde` (Sol, 05.12.2026)
  it('the Notfall line: own row and event ids, own words, its end named by what ended it', () => {
    const turnus = '2026-07-06T10:00:00Z'
    const rows: { text: string; id?: string }[] = []
    const emitted: { observed?: string }[] = []
    const h = harness(baseTrupp({ name: 'Fabich Mischa', notfallAt: '2026-07-06T10:03:00Z', readings: [] }), undefined, () => {}, rows)
    const actions = useTruppActions({ ...h.deps, emit: (_op, _p, opts) => { emitted.push(opts ?? {}) }, liveTrupps: () => h.state.trupps })
    actions.logTruppAlarm('T1', 'ueberfaellig', turnus, true)
    actions.setTruppStatus('T1', 'raus')
    actions.logTruppAlarmCleared('T1', turnus, h.state.trupps[0], true)
    const alarm = rows.filter((r) => r.id?.startsWith('az'))
    expect(alarm).toEqual([
      { text: 'Atemschutz-Alarm (Notfall): Trupp Fabich Mischa – Überfällig', id: `azal-T1-${turnus}-nf`, subjectId: 'T1' },
      { text: 'Atemschutz-Alarm (Notfall) beendet: Trupp Fabich Mischa – Austritt', id: `azcl-T1-${turnus}-nf`, subjectId: 'T1' },
    ])
    expect(emitted.filter((o) => o.observed)).toEqual([{ observed: `azal-T1-${turnus}-nf` }, { observed: `azcl-T1-${turnus}-nf` }])
    // …and a reading AT the Alarmdruck is the Druckmeldung that ended it
    const ended: { text: string; id?: string }[] = []
    const p = harness(baseTrupp({ name: 'Fabich Mischa', notfallAt: '2026-07-06T10:03:00Z', lastPressureBar: 200, readings: [] }), undefined, () => {}, ended)
    const pa = useTruppActions({ ...p.deps, liveTrupps: () => p.state.trupps })
    pa.recordPressure('T1', appConfig.atemschutz.alarmBar)
    pa.logTruppAlarmCleared('T1', turnus, p.state.trupps[0], true)
    expect(ended[ended.length - 1]?.text).toBe('Atemschutz-Alarm (Notfall) beendet: Trupp Fabich Mischa – Druckmeldung')
    // …and a Funkkontakt and a later Druckmeldung synced in together: the FIRST one ended it
    const both: { text: string; id?: string }[] = []
    rowHarness(baseTrupp({ name: 'Fabich Mischa', readings: [
      { t: turnus, bar: 280, kind: 'contact' },
      { t: '2026-07-06T10:07:00Z', bar: 250, kind: 'contact' },
      { t: '2026-07-06T10:08:00Z', bar: 240, kind: 'pressure' },
    ] }), both).actions.logTruppAlarmCleared('T1', turnus, undefined, true)
    expect(both[0].text).toBe('Atemschutz-Alarm (Notfall) beendet: Trupp Fabich Mischa – Funkkontakt')
    // …also when the contact stamp is a legacy empty one: the clock counted from the entry
    const legacy: { text: string; id?: string }[] = []
    rowHarness(baseTrupp({ name: 'Fabich Mischa', lastContactTime: '', readings: [
      { t: '2026-07-06T10:07:00Z', bar: 250, kind: 'contact' },
      { t: '2026-07-06T10:08:00Z', bar: 240, kind: 'pressure' },
    ] }), legacy).actions.logTruppAlarmCleared('T1', '', undefined, true)
    expect(legacy[0].text).toBe('Atemschutz-Alarm (Notfall) beendet: Trupp Fabich Mischa – Funkkontakt')
  })

  // …and one Funkkontakt can end the plain alarm and the Notfall line at once: two rows about the
  // same Trupp in the same second, which the Verlauf must not fold into one «2×» (verlauf · repeatRuns)
  it('the plain alarm end and the Notfall line end stay two rows in the Verlauf', () => {
    const rows: { text: string; id?: string; subjectId?: string }[] = []
    const { actions } = harness(baseTrupp({ name: 'Fabich Mischa', readings: [{ t: '2026-07-06T10:20:00Z', bar: 250, kind: 'contact' }] }), undefined, () => {}, rows)
    actions.logTruppAlarmCleared('T1', '2026-07-06T10:00:00Z')
    actions.logTruppAlarmCleared('T1', '2026-07-06T10:08:00Z', undefined, true)
    const at = '2026-07-06T10:20:01Z'
    const events = rows.map((r) => ({ id: r.id ?? '', t: '10:20', at, icon: 'radio', text: r.text, kind: 'team' as const, subjectId: r.subjectId }))
    expect(repeatRuns(events).hidden.size).toBe(0)
  })
})

/* The three lifecycle taps that touch the SAFETY CLOCK — «Eingerückt» starts it, «Rückzug» and
 * «Fortsetzen» reset it. A mis-tap on the wrong card therefore silences that Trupp's alarm and
 * writes a false line into an append-only record, so each one is undoable. The Verlauf line
 * stays either way (append-only); the undo restores the Trupp — via the GLOBAL ↶ timeline
 * since 09.09.: the board's own confirm toasts are gone (they popped over the very board being
 * watched), so the timeline is the ONE door and these tests step it directly. */
describe('useTruppActions — every status transition is undoable', () => {
  const stale = { lastContactTime: '2026-07-06T10:00:00Z', readings: [{ t: '2026-07-06T10:00:00Z', bar: 300, kind: 'entry' as const }] }
  const timed = (t: Trupp) => {
    const timeline = createUndoTimeline()
    const h = harness(t)
    // eslint-disable-next-line react-hooks/rules-of-hooks -- plain closure factory, no hooks inside
    const actions = useTruppActions({ ...h.deps, undoTimeline: timeline, liveTrupps: () => h.state.trupps })
    return { actions, state: h.state, timeline }
  }
  const undoLast = (timeline: ReturnType<typeof createUndoTimeline>) => {
    expect(timeline.peekUndo()).toBeTruthy()
    timeline.undo()
  }

  it('Rückzug: the undo brings back the status AND the contact clock it reset', () => {
    const before = baseTrupp({ status: 'aktiv', lastPressureBar: 140, ...stale })
    const { actions, state, timeline } = timed(before)
    actions.setTruppStatus('T1', 'rueckzug')
    expect(state.trupps[0].lastContactTime).not.toBe(stale.lastContactTime)
    undoLast(timeline)
    expect(state.trupps[0]).toEqual(before)
  })

  it('Fortsetzen: same clock, same way back', () => {
    const before = baseTrupp({ status: 'rueckzug', ...stale })
    const { actions, state, timeline } = timed(before)
    actions.setTruppStatus('T1', 'aktiv')
    const readings = state.trupps[0].readings ?? []
    expect(readings[readings.length - 1]).toMatchObject({ kind: 'resume' })
    undoLast(timeline)
    expect(state.trupps[0]).toEqual(before)
  })

  it('Eingerückt: the undo un-stamps entryTime, so the clock is not left running on a crew that never went in', () => {
    const before = baseTrupp({ status: 'angemeldet', entryTime: '', lastContactTime: '', readings: [] })
    const { actions, state, timeline } = timed(before)
    actions.setTruppStatus('T1', 'aktiv')
    expect(state.trupps[0].entryTime).toBeTruthy()
    undoLast(timeline)
    expect(state.trupps[0]).toEqual(before)
  })

  it('Raus keeps its own undo (unchanged)', () => {
    const before = baseTrupp({ status: 'aktiv', ...stale })
    const { actions, state, timeline } = timed(before)
    actions.setTruppStatus('T1', 'raus')
    expect(state.trupps[0].exitTime).toBeTruthy()
    undoLast(timeline)
    expect(state.trupps[0]).toEqual(before)
  })
})

describe('useTruppActions hose link (one action, two collections)', () => {
  const hose = (over: Partial<Drawing> = {}): Drawing =>
    ({ id: 'd1', kind: 'line', coords: [[7.5, 47.4], [7.51, 47.41]], ...over })

  it('writes the anchor on BOTH sides and stamps the Trupp’s number on the hose', () => {
    const { actions, state } = harness(baseTrupp({ lineNo: 1 }), { drawings: [hose()] })
    actions.linkTruppLine('T1', 'd1')
    expect(state.doc.drawings[0].truppId).toBe('T1')
    expect(state.doc.drawings[0].lineNo).toBe(1)
    expect(state.trupps[0].lineId).toBe('d1')
    expect(state.trupps[0].lineNo).toBe(1)
  })

  it('takes the number from the drawing when the Trupp has none', () => {
    const { actions, state } = harness(baseTrupp({}), { drawings: [hose({ lineNo: 4 })] })
    actions.linkTruppLine('T1', 'd1')
    expect(state.trupps[0].lineNo).toBe(4)
    expect(state.doc.drawings[0].lineNo).toBe(4)
  })

  it('moves the link when the Trupp is re-picked — a Trupp is on ONE Leitung', () => {
    const { actions, state } = harness(
      baseTrupp({ lineNo: 1, lineId: 'd1' }),
      { drawings: [hose({ truppId: 'T1', lineNo: 1 }), hose({ id: 'd2', lineNo: 2 })] },
    )
    actions.linkTruppLine('T1', 'd2')
    expect(state.doc.drawings[0].truppId).toBeUndefined() // the old hose lets go
    expect(state.doc.drawings[1].truppId).toBe('T1')
    expect(state.trupps[0].lineId).toBe('d2')
  })

  it('links a hose drawn on a PLAN, inferring the surface from the id', () => {
    const anno = { id: 'p-line', kind: 'draw' as const, pts: [[0.1, 0.1, 0], [0.4, 0.4, 0]] as [number, number, number][], lineNo: 7 }
    const { actions, state } = harness(baseTrupp({}), { board: { gebaeude: [anno] } })
    actions.linkTruppLine('T1', 'p-line')
    expect(state.board.gebaeude[0].truppId).toBe('T1')
    expect(state.trupps[0].lineId).toBe('p-line')
    expect(state.trupps[0].lineNo).toBe(7)
  })

  it('unlink clears BOTH the anchor and the Trupp’s number, and leaves the hose numbered', () => {
    // clearing only the anchor would let the number match re-attach the tag on the next render —
    // «gelöst» would visibly do nothing
    const { actions, state } = harness(
      baseTrupp({ lineNo: 1, lineId: 'd1' }),
      { drawings: [hose({ truppId: 'T1', lineNo: 1 })] },
    )
    actions.unlinkTruppLine('T1')
    expect(state.trupps[0].lineId).toBeUndefined()
    expect(state.trupps[0].lineNo).toBeUndefined()
    expect(state.doc.drawings[0].truppId).toBeUndefined()
    expect(state.doc.drawings[0].lineNo).toBe(1) // the hose is still Leitung 1 in the picture
  })
})

describe('useTruppActions hose link — aiming and missing', () => {
  it('reports false for a tap that did not land on a hose, so the pick stays armed', () => {
    const { actions, state } = harness(baseTrupp({}), {
      drawings: [{ id: 'circle', kind: 'circle', coords: [[7.5, 47.4]], radiusM: 90 }],
    })
    expect(actions.linkTruppLine('T1', 'circle')).toBe(false)
    expect(actions.linkTruppLine('T1', 'nope')).toBe(false)
    expect(state.trupps[0].lineId).toBeUndefined()
  })

  it('unlinkLine releases whoever is on that hose — including a number-only match', () => {
    const { actions, state } = harness(
      baseTrupp({ lineNo: 3 }), // never explicitly picked: matched by number alone
      { drawings: [{ id: 'd1', kind: 'line', coords: [[7.5, 47.4], [7.51, 47.41]], lineNo: 3 }] },
    )
    actions.unlinkLine('d1')
    expect(state.trupps[0].lineNo).toBeUndefined()
  })
})

// Renumbering the DRAWING is the other direction of the link: the Trupp carries a COPY of the
// number (the AS chip prints Trupp.lineNo), so the copy must follow the picture — but only for
// the Trupp actually anchored to this hose, never for one that merely typed the same digit.
describe('useTruppActions — renumbering a hose follows onto the anchored Trupp', () => {
  const hose = (over: Partial<Drawing> = {}): Drawing =>
    ({ id: 'd1', kind: 'line', coords: [[7.5, 47.4], [7.51, 47.41]], ...over })

  it('updates the anchored Trupp’s number (anchor via line.truppId)', () => {
    const { actions, state } = harness(
      baseTrupp({ lineNo: 1, lineId: 'd1' }),
      { drawings: [hose({ truppId: 'T1', lineNo: 1 })] },
    )
    actions.syncLineNoToTrupp('d1', 3)
    expect(state.trupps[0].lineNo).toBe(3)
    expect(state.trupps[0].lineId).toBe('d1') // the anchor survives — same hose, new name
  })

  it('still matches when only the Trupp side of the anchor survived', () => {
    const { actions, state } = harness(
      baseTrupp({ lineNo: 1, lineId: 'd1' }),
      { drawings: [hose({ lineNo: 1 })] }, // line.truppId lost (undo of the link)
    )
    actions.syncLineNoToTrupp('d1', 5)
    expect(state.trupps[0].lineNo).toBe(5)
  })

  it('never touches a Trupp that merely typed the same number (no anchor)', () => {
    const { actions, state } = harness(
      baseTrupp({ lineNo: 1 }), // number-only match, not anchored to d1
      { drawings: [hose({ lineNo: 1 })] },
    )
    actions.syncLineNoToTrupp('d1', 3)
    expect(state.trupps[0].lineNo).toBe(1)
  })

  // ⚠️ a `raus` Trupp SYNCS — its card keeps showing the Leitung chip, and «Ltg 1» beside a
  // hose tagged «Ltg 3» is exactly the lie this helper exists to prevent (19.08.). Only a
  // soft-deleted card is left alone.
  it('follows the renumber on a raus Trupp too — its chip is still showing', () => {
    const { actions, state } = harness(
      baseTrupp({ lineNo: 1, lineId: 'd1', status: 'raus', exitTime: '2026-07-06T10:30:00Z' }),
      { drawings: [hose({ truppId: 'T1', lineNo: 1 })] },
    )
    actions.syncLineNoToTrupp('d1', 3)
    expect(state.trupps[0].lineNo).toBe(3)
  })

  it('leaves a soft-deleted Trupp’s record alone', () => {
    const { actions, state } = harness(
      baseTrupp({ lineNo: 1, lineId: 'd1', removedAt: '2026-07-06T10:30:00Z' }),
      { drawings: [hose({ truppId: 'T1', lineNo: 1 })] },
    )
    actions.syncLineNoToTrupp('d1', 3)
    expect(state.trupps[0].lineNo).toBe(1)
  })

  it('follows a renumber on a PLAN-drawn hose too', () => {
    const anno = { id: 'p-line', kind: 'draw' as const, pts: [[0.1, 0.1, 0], [0.4, 0.4, 0]] as [number, number, number][], lineNo: 7, truppId: 'T1' }
    const { actions, state } = harness(baseTrupp({ lineNo: 7, lineId: 'p-line' }), { board: { gebaeude: [anno] } })
    actions.syncLineNoToTrupp('p-line', 2)
    expect(state.trupps[0].lineNo).toBe(2)
  })

  it('clearing the drawing’s number clears the Trupp’s copy with it', () => {
    const { actions, state } = harness(
      baseTrupp({ lineNo: 1, lineId: 'd1' }),
      { drawings: [hose({ truppId: 'T1', lineNo: 1 })] },
    )
    actions.syncLineNoToTrupp('d1', undefined)
    expect(state.trupps[0].lineNo).toBeUndefined()
  })
})

describe('useTruppActions — the Leitung number IS the link', () => {
  const hose2 = (over: Partial<Drawing> = {}): Drawing =>
    ({ id: 'd1', kind: 'line', coords: [[7.5, 47.4], [7.51, 47.41]], ...over })

  it('clearing the number in the form drops the anchor too', () => {
    // otherwise the tag survives its own number: the Trupp still points at the hose it was
    // picked for, and the operator's «weg damit» does nothing visible
    const { actions, state } = harness(
      baseTrupp({ lineNo: 1, lineId: 'd1' }),
      { drawings: [hose2({ truppId: 'T1', lineNo: 1 })] },
    )
    actions.editTrupp('T1', { name: 'Keller Anna', pressure: 300 }) // no lineNo → cleared
    expect(state.trupps[0].lineNo).toBeUndefined()
    expect(state.trupps[0].lineId).toBeUndefined()
    expect(state.doc.drawings[0].truppId).toBeUndefined()
    expect(state.doc.drawings[0].lineNo).toBe(1) // the hose stays Leitung 1 in the picture
  })

  it('moving to another number drops the old anchor, so the tag follows the number', () => {
    const { actions, state } = harness(
      baseTrupp({ lineNo: 1, lineId: 'd1' }),
      { drawings: [hose2({ truppId: 'T1', lineNo: 1 })] },
    )
    actions.editTrupp('T1', { name: 'Keller Anna', lineNo: 3, pressure: 300 })
    expect(state.trupps[0].lineNo).toBe(3)
    expect(state.trupps[0].lineId).toBeUndefined()
    expect(state.doc.drawings[0].truppId).toBeUndefined()
  })

  it('leaves the anchor alone when the number is unchanged', () => {
    const { actions, state } = harness(
      baseTrupp({ lineNo: 1, lineId: 'd1' }),
      { drawings: [hose2({ truppId: 'T1', lineNo: 1 })] },
    )
    actions.editTrupp('T1', { name: 'Keller Anna', lineNo: 1, pressure: 300 })
    expect(state.trupps[0].lineId).toBe('d1')
    expect(state.doc.drawings[0].truppId).toBe('T1')
  })
})

describe('useTruppActions — one Leitung, one Trupp', () => {
  // ⚠️ reversed 15.09. (one Trupp per Leitung): a hose somebody is still on is REFUSED, not taken
  // over – the holder keeps the number, the newcomer gets nothing and is told why
  it('refuses a Trupp for a hose somebody else is still on – the holder keeps the number', () => {
    const state = {
      trupps: [baseTrupp({ id: 'T1', lineNo: 1 }), baseTrupp({ id: 'T2', name: 'Neu Nina' })],
      board: {} as BoardDoc,
      doc: { entities: [], drawings: [{ id: 'd1', kind: 'line', coords: [[7.5, 47.4], [7.51, 47.41]], lineNo: 1 }] } as Doc,
    }
    const apply = <T,>(cur: T, a: SetStateAction<T>): T => (typeof a === 'function' ? (a as (p: T) => T)(cur) : a)
    // called outside a component on purpose: a plain closure factory, no hooks inside
    const actions = useTruppActions({
      trupps: state.trupps, drawings: state.doc.drawings, entities: state.doc.entities,
      objects: objectsFromLegacy(state.doc.entities, state.doc.drawings, state.board),
      setTrupps: ((a) => { state.trupps = apply(state.trupps, a) }) as Dispatch<SetStateAction<Trupp[]>>,
      board: state.board,
      setBoard: ((a) => { state.board = apply(state.board, a) }) as Dispatch<SetStateAction<BoardDoc>>,
      setDocRaw: ((a) => { state.doc = apply(state.doc, a) }) as Dispatch<SetStateAction<Doc>>,
      building: null, log: () => {}, logPlan: () => {}, emit: () => {},
      setMode: () => {}, setActivePlanId: () => {}, setPanel: () => {}, setPlanFocus: () => {},
      mapCenter: () => [7.53, 47.41], focusMapEntity: () => {}, focusMapDrawing: () => {},
    })
    expect(actions.linkTruppLine('T2', 'd1')).toBe(false)
    expect(state.trupps[1].lineNo).toBeUndefined() // the newcomer is not on it
    expect(state.trupps[0].lineNo).toBe(1)         // the holder kept it
  })
})

// Colour means IDENTITY by default (ten Trupps, ten colours) — but an EL who would rather read the
// Lage by role must be able to say so, per Trupp or per Auftrag for the whole station. A picked
// colour is therefore used verbatim, duplicates included; only the automatic one steps aside.
describe('useTruppActions — Truppfarbe', () => {
  it('places a Trupp in its own picked colour, even if another already wears it', () => {
    const taken: Entity = {
      id: 'e0', kind: 'team', layer: 'operational', coord: [7.5, 47.4], color: '#e8392b', truppId: 'T0',
    } as unknown as Entity
    const { actions, state } = harness(baseTrupp({ color: '#e8392b' }), { entities: [taken] })
    actions.placeTruppOnMap('T1')
    expect(state.doc.entities[1].color).toBe('#e8392b')
  })

  it('falls back to a free palette colour when nobody picked one', () => {
    const { actions, state } = harness(baseTrupp({}))
    actions.placeTruppOnMap('T1')
    expect(state.doc.entities[0].color).toBeTruthy()
  })

  // an already-placed Trupp, the way the surfaces hand it to the actions on a later render
  const placed = (over: Partial<Trupp> = {}) => {
    const marker = { id: 'e1', kind: 'team', layer: 'operational', coord: [7.5, 47.4], color: '#1f6feb', truppId: 'T1' } as unknown as Entity
    return harness(baseTrupp({ entityId: 'e1', ...over }), { entities: [marker] })
  }

  it('editing a Trupp repaints its marker when the colour changed', () => {
    const { actions, state } = placed()
    actions.editTrupp('T1', { name: 'Keller Anna', pressure: 300, color: '#65a30d' })
    expect(state.trupps[0].color).toBe('#65a30d')
    expect(state.doc.entities[0].color).toBe('#65a30d')
  })

  it('truppColors reports what a Trupp actually wears — placed marker first, then its own pick', () => {
    expect(harness(baseTrupp({ color: '#0891b2' })).actions.truppColors()).toEqual({ T1: '#0891b2' })
    // once placed, the marker on screen is the truth (it is what the operator is looking at)
    expect(placed().actions.truppColors()).toEqual({ T1: '#1f6feb' })
  })

  // …and a Trupp that is neither placed nor decided still gets one: the board's colour column
  // had holes in it, which on a board where colour IS identity reads as «dieser hat keine».
  it('gives an unplaced, undecided Trupp its automatic palette slot', () => {
    const { actions } = harness(baseTrupp({}))
    expect(actions.truppColors().T1).toBe(appConfig.drawing.teamColors[0])
  })

  it('keeps the automatic ones apart from each other and from the decided ones', () => {
    const [c0, c1] = appConfig.drawing.teamColors
    const { actions, state } = harness(baseTrupp({}))
    // a second Trupp that has DECIDED on the first palette colour — the automatic one must
    // step aside rather than wear the same colour as its neighbour
    state.trupps.push({ ...baseTrupp({}), id: 'T2', color: c0 })
    const colors = actions.truppColors()
    expect(colors.T2).toBe(c0)
    expect(colors.T1).toBe(c1)
  })
})

describe('moveTrupp (hand-set board order)', () => {
  // the harness seeds one Trupp; a board needs several, so push the rest in first
  const board = (...ts: Trupp[]) => {
    const h = harness(ts[0])
    h.state.trupps = ts
    return h
  }
  const orders = (ts: Trupp[]) => ts.map((t) => [t.id, t.order] as const)

  /** the board as the Atemschutz comparator reads it (lib/useTruppActions · handOrder) */
  const asShown = (ts: Trupp[]) => handOrder(ts.filter((t) => !t.removedAt)).map((e) => e.t.id)

  it('re-keys only the card that moved', () => {
    const { actions, state } = board(
      baseTrupp({ id: 'a', order: 1 }), baseTrupp({ id: 'b', order: 2 }), baseTrupp({ id: 'c', order: 3 }),
    )
    actions.moveTrupp('c', -1)
    // b keeps its number — a concurrent edit on another device merges over nothing this wrote
    expect(orders(state.trupps)).toEqual([['a', 1], ['b', 2], ['c', 1.5]])
    expect(asShown(state.trupps)).toEqual(['a', 'c', 'b'])
  })

  it('does nothing at either end', () => {
    const { actions, state } = board(baseTrupp({ id: 'a', order: 1 }), baseTrupp({ id: 'b', order: 2 }))
    actions.moveTrupp('a', -1)
    actions.moveTrupp('b', 1)
    expect(orders(state.trupps)).toEqual([['a', 1], ['b', 2]])
  })

  it('settles a Trupp that never carried an order from where it currently sits', () => {
    const { actions, state } = board(baseTrupp({ id: 'a' }), baseTrupp({ id: 'b' }))
    actions.moveTrupp('b', -1)
    expect(asShown(state.trupps)).toEqual(['b', 'a'])
  })

  // ⚠️ the old swap took its values from SUBSET indices, so it could hand a card a number another
  // card already carried — and a tie falls back to array order, i.e. the tap did nothing visible
  it('moves a card even on a board whose orders already collide', () => {
    const { actions, state } = board(
      baseTrupp({ id: 'a', order: 0 }), baseTrupp({ id: 'b', order: 0 }), baseTrupp({ id: 'c', order: 0 }),
    )
    actions.moveTrupp('c', -1)
    expect(asShown(state.trupps)[0]).toBe('c')
  })

  /* ⚠️ …and it steps within the card's OWN section (03.09.). The board draws Atemschutz and
   * «Weitere Trupps» apart, so a neighbour in the global key space that lives in the other half
   * is invisible — jumping over it is the same dead button the removedAt filter above exists to
   * prevent. */
  it('steps past the next card of the SAME kind, not over one in the other section', () => {
    const { actions, state } = board(
      baseTrupp({ id: 'pa1', order: 1 }),
      baseTrupp({ id: 'plain', order: 2, kind: 'einfach' }),
      baseTrupp({ id: 'pa2', order: 3 }),
    )
    actions.moveTrupp('pa2', -1)
    // pa2 lands ahead of pa1 — the section it is actually shown in — rather than between the
    // two, where the Atemschutz half would look unchanged
    const pa = (ts: Trupp[]) => handOrder(ts.filter((t) => t.kind !== 'einfach')).map((e) => e.t.id)
    expect(pa(state.trupps)).toEqual(['pa2', 'pa1'])
  })

  // ⚠️ the board keys a Trupp without `order` by its place in the WHOLE visible list and only
  // then splits it into sections; keyed within the section, a got the key b holds on the board
  it('moves a card past its neighbour when the kinds interleave and nobody carries an order', () => {
    const { actions, state } = board(
      baseTrupp({ id: 'a' }), baseTrupp({ id: 'x', kind: 'einfach' }), baseTrupp({ id: 'b' }),
    )
    actions.moveTrupp('a', 1)
    const paShown = (ts: Trupp[]) => handOrder(ts.filter((t) => !t.removedAt))
      .filter((e) => e.t.kind !== 'einfach').map((e) => e.t.id)
    expect(paShown(state.trupps)).toEqual(['b', 'a'])
  })

  // a wall screen draws the crews inside apart from the rest (AtemschutzView · `cards`)
  it.each([
    ['distinct keys', [0, 1, 2, 3, 4]], ['no keys', []], ['partly tied', [0, 1, 1, 1, 2]],
  ] as const)('among a zone: one step in its own zone, the other zone as it was – %s', (_, keys) => {
    const inside = (ts: Trupp[], yes: boolean) => ts.filter((t) => (t.status === 'aktiv') === yes)
    const crews = (['in1', 'out1', 'in2', 'out2', 'in3'] as const)
      .map((id, i) => baseTrupp({ id, order: keys[i], status: id.startsWith('in') ? 'aktiv' : 'raus' }))
    const shown = (ts: Trupp[], yes: boolean) => { const on = asShown(ts); return inside(ts, yes).map((t) => t.id).sort((a, b) => on.indexOf(a) - on.indexOf(b)) }
    const { actions, state } = board(...crews)
    actions.moveTrupp('in1', 1, ['in1', 'in2', 'in3'])
    expect(shown(state.trupps, true)).toEqual(['in2', 'in1', 'in3'])
    expect(shown(state.trupps, false)).toEqual(['out1', 'out2'])
    actions.moveTrupp('out2', -1, ['out1', 'out2'])
    expect(shown(state.trupps, true)).toEqual(['in2', 'in1', 'in3'])
    expect(shown(state.trupps, false)).toEqual(['out2', 'out1'])
    // past the end of its zone: nothing moves, though a card of the other zone lies beyond
    const before = state.trupps
    actions.moveTrupp('in2', -1, ['in1', 'in2', 'in3'])
    expect(state.trupps).toBe(before)
  })
})

describe('hand-set board order (the key AtemschutzView sorts on)', () => {
  const t = (over: Partial<Trupp>) => baseTrupp(over)

  it('reads a stored order, and a Trupp without one by where it sits', () => {
    expect(handOrder([t({ id: 'a' }), t({ id: 'b', order: -1 }), t({ id: 'c' })]).map((e) => e.t.id))
      .toEqual(['b', 'a', 'c'])
  })

  // THE bug: `max(order ?? 0) + 1` is 1 on a board of unordered Trupps, so the new card tied with
  // the SECOND one and landed in position 2 instead of at the far right
  it('puts a new Trupp last on a board that carries no orders at all', () => {
    const legacy = [t({ id: 'a' }), t({ id: 'b' }), t({ id: 'c' })]
    expect(nextTruppOrder(legacy)).toBe(3)
    expect(handOrder([...legacy, t({ id: 'neu', order: nextTruppOrder(legacy) })]).map((e) => e.t.id))
      .toEqual(['a', 'b', 'c', 'neu'])
  })

  it('puts a new Trupp last in a MIX of ordered, unordered and removed Trupps', () => {
    const mixed = [
      t({ id: 'a' }), t({ id: 'weg', removedAt: '2026-09-01T10:00:00Z', order: 7 }),
      t({ id: 'b', order: 2 }), t({ id: 'c' }),
    ]
    const neu = t({ id: 'neu', order: nextTruppOrder(mixed) })
    const shown = handOrder([...mixed, neu].filter((x) => !x.removedAt)).map((e) => e.t.id)
    expect(shown[shown.length - 1]).toBe('neu')
  })

  it('a new Trupp still lands last after the board was hand-arranged', () => {
    const { actions, state } = harness(baseTrupp({ id: 'a' }))
    state.trupps = [baseTrupp({ id: 'a' }), baseTrupp({ id: 'b' }), baseTrupp({ id: 'c' })]
    actions.moveTrupp('c', -1)
    actions.moveTrupp('c', -1)
    actions.createTrupp(baseTrupp({ id: 'neu' }))
    expect(handOrder(state.trupps).map((e) => e.t.id)).toEqual(['c', 'a', 'b', 'neu'])
  })
})

describe('truppEditChanges (what the Verlauf line says)', () => {
  const fields = (over: Partial<TruppFields> = {}): TruppFields => ({
    name: 'Keller Anna', members: ['Meier Hans', 'Frei Nina'], pressure: 300, funkkanal: 11, ...over,
  } as TruppFields)
  const prev = baseTrupp({ name: 'Keller Anna', members: ['Meier Hans', 'Frei Nina'], funkkanal: 11 })

  // ⚠️ FIRST in the line, not somewhere in the middle: it is the only change here that turns a
  // safety watch on or off, and the Verlauf is where somebody reads back what was watched when.
  it('leads with the Art, and says nothing about it when it did not change', () => {
    const az = appConfig.copy.atemschutz
    // ⚠️ …and the Eingangsdruck says NOTHING when the watch ends (04.09., Feldtest Manuel):
    // «Eingangsdruck 300 → 0 bar» read as a measured drop to nothing. The row already says the
    // Atemschutz ended, and everything measured stays in the Druckprotokoll.
    expect(truppEditChanges(prev, fields({ kind: 'einfach', pressure: 0 })))
      .toEqual([az.changeKindPlain])
    // …and going the other way it is a cylinder opened just now, so there is no «from» to name
    expect(truppEditChanges({ ...prev, kind: 'einfach', entryPressureBar: 0 }, fields({ kind: 'atemschutz', pressure: 300 })))
      .toEqual([az.changeKindPa, fillTemplate(az.changePressureSet, { n: '300' })])
    expect(truppEditChanges({ ...prev, kind: 'einfach' }, fields({ kind: 'atemschutz' })))
      .toEqual([az.changeKindPa])
    // an ABSENT kind means Atemschutz, so a plain Trupp edited where the chooser is not shown
    // must not read as a downgrade
    expect(truppEditChanges({ ...prev, kind: 'einfach' }, fields())).toEqual([])
  })

  it('names both numbers when the Eingangsdruck was corrected', () => {
    expect(truppEditChanges(prev, fields({ pressure: 280 })))
      .toEqual([fillTemplate(appConfig.copy.atemschutz.changePressure, { from: '300', to: '280' })])
  })

  // the form's chips ride with the other fields — one row, in setTruppEquipment's words
  it('lists the Ausrüstung as it is now, and says «keine» once the last item is off', () => {
    const az = appConfig.copy.atemschutz
    expect(truppEditChanges({ ...prev, equipment: ['wbk'] }, fields({ equipment: ['retthaube', 'wbk'] })))
      .toEqual([fillTemplate(az.changeEquipment, { list: `${az.equipmentLabels.retthaube}, ${az.equipmentLabels.wbk}` })])
    expect(truppEditChanges({ ...prev, equipment: ['wbk'] }, fields({ equipment: [] }))).toEqual([az.changeEquipmentNone])
    expect(truppEditChanges({ ...prev, equipment: ['wbk'] }, fields({ equipment: ['wbk'] }))).toEqual([])
  })

  /* ⚠️ …and every crew change ends with WHO IS IN IT NOW (04.09., Feldtest Manuel). The row used
   * to state the difference alone, so the crew had to be reassembled in the reader's head out of
   * a registration row further up and two half-sentences here. */
  it('names the AdF who was taken out — the question asked afterwards — and who is left', () => {
    expect(truppEditChanges(prev, fields({ members: ['Meier Hans'] })))
      .toEqual(['Frei Nina aus dem Trupp genommen', 'Neu: Keller Anna / Meier Hans'])
  })

  it('names who joined, and reports a swap as both', () => {
    expect(truppEditChanges(prev, fields({ members: ['Meier Hans', 'Graf Stefan'] })))
      .toEqual([
        'Frei Nina aus dem Trupp genommen', 'Graf Stefan dazugekommen',
        'Neu: Keller Anna / Meier Hans / Graf Stefan',
      ])
  })

  it('names the outgoing AND incoming Gruppenführer', () => {
    expect(truppEditChanges(prev, fields({ name: 'Schmid Peter' })))
      .toEqual(['Gruppenführer Keller Anna → Schmid Peter'])
  })

  // Field report 02.09.: only the role was swapped, and the row read «Gruppenführer A → B, B aus
  // dem Trupp genommen, A dazugekommen» — the record asserting a departure and an arrival that
  // never happened, on the same crew, in one sentence.
  // (…and no «Neu:» either: a pure role swap is the SAME people – the one assertion covers both;
  // its twin test was dropped as a duplicate, tests-quality F8)
  it('reads a pure role swap as ONE statement — nobody left, nobody joined', () => {
    expect(truppEditChanges(prev, fields({ name: 'Meier Hans', members: ['Keller Anna', 'Frei Nina'] })))
      .toEqual(['Gruppenführer Keller Anna → Meier Hans'])
  })

  it('still names a real departure when the leader is handed over at the same time', () => {
    expect(truppEditChanges(prev, fields({ name: 'Meier Hans', members: ['Keller Anna'] })))
      .toEqual([
        'Gruppenführer Keller Anna → Meier Hans', 'Frei Nina aus dem Trupp genommen',
        'Neu: Meier Hans / Keller Anna',
      ])
  })

  // «Auftrag angepasst» named nothing: read back an hour later it could be a new order, a
  // corrected floor or a fixed typo, and that is precisely what the Verlauf is read for.
  it('names the Auftrag the Trupp now has, Ziel included', () => {
    expect(truppEditChanges(prev, fields({ auftrag: 'retten', ziel: '2OG links' })))
      .toEqual(['Auftrag Retten – 2OG links'])
  })

  it('lets the free text stand alone under «anderes» — there the text IS the order', () => {
    expect(truppEditChanges(prev, fields({ auftrag: 'anderes', ziel: 'Tank sichern' })))
      .toEqual(['Auftrag Tank sichern'])
  })

  // ⚠️ …unless dropping the label makes the row IDENTICAL to what stood before: setting the Art
  // to «Anderes» over an already-standing Ziel emitted a second «Auftrag Halten», and the change
  // was unfindable in the Verlauf (Feldtest 08.09., «Art Auftrag an Trupp nicht gefunden»).
  it('names «Anderes» when that flip is the only thing the row would otherwise not show', () => {
    expect(truppEditChanges(baseTrupp({ ...prev, ziel: 'Halten' }), fields({ auftrag: 'anderes', ziel: 'Halten' })))
      .toEqual(['Auftrag Anderes – Halten'])
  })

  it('says an Auftrag was taken away rather than naming an empty one', () => {
    expect(truppEditChanges(baseTrupp({ ...prev, auftrag: 'retten', ziel: '2OG links' }), fields()))
      .toEqual(['Auftrag entfernt'])
  })

  it('distinguishes a new Leitung from a released one', () => {
    expect(truppEditChanges(prev, fields({ lineNo: 3 }))).toEqual(['Leitung 3'])
    expect(truppEditChanges(baseTrupp({ ...prev, lineNo: 3 }), fields())).toEqual(['Leitung gelöst'])
  })

  /* ⚠️ BOTH numbers, like the Eingangsdruck (04.09., Feldtest Manuel: «Trupp Antoine DJ:
   * Funkkanal 12» — set? changed? merely confirmed?). Same voice as the Eingangsdruck, so the
   * app says it one way. */
  it('names the Funkkanal it came from and the one it went to', () => {
    expect(truppEditChanges(prev, fields({ funkkanal: 12 }))).toEqual(['Funkkanal 11 → 12'])
  })

  it('says a FIRST channel was set — there is no «from» to name', () => {
    expect(truppEditChanges(baseTrupp({ ...prev, funkkanal: undefined }), fields({ funkkanal: 12 })))
      .toEqual(['Funkkanal 12 gesetzt'])
  })

  it('…and says so when the channel was taken away rather than printing a dash', () => {
    expect(truppEditChanges(prev, fields({ funkkanal: undefined }))).toEqual(['Funkkanal entfernt'])
  })

  it('says nothing when the form was saved unchanged', () => {
    expect(truppEditChanges(prev, fields({ funkkanal: 11 }))).toEqual([])
  })
})

/* ⚠️ Manuel's Rapport again: «Trupp Brunner Thomas: bearbeitet» at 16:20 — a row that says a
 * change was made and names none. The form writes it whenever it is saved without touching a
 * tracked field, which is exactly when there is nothing to report. */
describe('useTruppActions — an edit that changed nothing says nothing', () => {
  beforeEach(() => { ui.toasts.length = 0 })
  const same: TruppFields = { name: 'Keller Anna', pressure: 300, auftrag: 'loeschen', funkkanal: 5 }

  it('writes no Verlauf row and no toast when the form comes back unchanged', () => {
    const lines: string[] = []
    const { actions } = harness(
      baseTrupp({ auftrag: 'loeschen', funkkanal: 5 }), undefined, (_i, text) => lines.push(text),
    )
    actions.editTrupp('T1', same)
    expect(lines).toEqual([])
    expect(ui.toasts).toEqual([])
  })

  it('…and still names the change when there is one', () => {
    const lines: string[] = []
    const { actions } = harness(
      baseTrupp({ auftrag: 'loeschen', funkkanal: 5 }), undefined, (_i, text) => lines.push(text),
    )
    actions.editTrupp('T1', { ...same, funkkanal: 7 })
    expect(lines).toEqual(['Trupp Keller Anna: Funkkanal 5 → 7'])
  })
})

/* ⚠️ «Atemschutz beendet» at 16:15 and a bare «Eingerückt» right after it (04.09., Manuel): the
 * sheet did not say what had gone in. The ENTRY rows carry the Art now — and only those. */
describe('useTruppActions — an Eintritt says which kind of Trupp went in', () => {
  const waiting = (over: Partial<Trupp>): Trupp =>
    baseTrupp({ status: 'angemeldet', entryTime: '', lastContactTime: '', readings: [], ...over })

  it('says «ohne Atemschutz» on a work squad going in', () => {
    const lines: string[] = []
    const { actions } = harness(waiting({ kind: 'einfach', entryPressureBar: 0 }), undefined, (_i, t) => lines.push(t))
    actions.setTruppStatus('T1', 'aktiv')
    expect(lines).toEqual(['Trupp Keller Anna: Eintritt – ohne Atemschutz'])
  })

  it('leaves an Atemschutz Eintritt as it was — the norm needs no label', () => {
    const lines: string[] = []
    const { actions } = harness(waiting({}), undefined, (_i, t) => lines.push(t))
    actions.setTruppStatus('T1', 'aktiv')
    expect(lines).toEqual(['Trupp Keller Anna: Eintritt'])
  })

  it('says nothing about the Art on the rows that are not an Eintritt', () => {
    const lines: string[] = []
    const { actions } = harness(baseTrupp({ kind: 'einfach', entryPressureBar: 0 }), undefined, (_i, t) => lines.push(t))
    actions.setTruppStatus('T1', 'raus')
    expect(lines).toEqual(['Trupp Keller Anna: Austritt'])
  })
})

describe('useTruppActions — the Eingangsdruck opens the Druckverlauf', () => {
  it('a newly registered Trupp already has its cylinder reading logged', () => {
    const { actions, state } = harness(baseTrupp({}))
    actions.createTrupp({
      id: 'T9', name: 'Sicherungstrupp', entryPressureBar: 300, entryTime: '', lastContactTime: '',
      lowestBar: 300, status: 'angemeldet', readings: [],
    })
    const t = state.trupps.find((x) => x.id === 'T9')!
    expect(t.readings).toEqual([
      { t: expect.any(String), bar: 300, kind: 'registered' },
      // …and who was registered, as the first crew row (12.09.)
      { t: expect.any(String), bar: 300, kind: 'crew', crew: { name: 'Sicherungstrupp', members: [] } },
    ])
  })

  // …and a Trupp without Atemschutz opens no Druckverlauf at all: there is no cylinder, and a
  // «0 bar» row would be a measurement the app invented on a legal record.
  it('a Trupp ohne Atemschutz starts with no MEASURED row — only the crew', () => {
    const { actions, state } = harness(baseTrupp({}))
    actions.createTrupp({
      id: 'T8', kind: 'einfach', name: 'Verkehr', entryPressureBar: 0, entryTime: '',
      lastContactTime: '', lowestBar: 0, status: 'angemeldet', readings: [],
    })
    expect(state.trupps.find((x) => x.id === 'T8')!.readings).toEqual([
      { t: expect.any(String), bar: 0, kind: 'crew', crew: { name: 'Verkehr', members: [] } },
    ])
  })
})

// The two rows the printed Atemschutz-Journal is actually read for: when the Trupp hit its
// Alarmdruck and when it was ordered back. Both used to be indistinguishable on it.
/* ── Trupp N: one counter per Einsatz (12.09., docs/trupp-naming.md §1) ───────────────────── */
describe('useTruppActions — the Trupp number', () => {
  const fresh = (id: string): Trupp => ({
    id, name: 'Neu Nina', entryPressureBar: 300, entryTime: '', lastContactTime: '', lowestBar: 300,
    status: 'angemeldet', readings: [],
  })

  it('numbers a new Trupp past every registered one — removed ones included, a number is never reused', () => {
    const { actions, state } = harness(baseTrupp({ no: 2, removedAt: '2026-07-06T09:00:00Z' }))
    actions.createTrupp(fresh('T9'))
    expect(state.trupps.find((t) => t.id === 'T9')!.no).toBe(3)
  })

  it('…and past every unlinked «Trupp N» chip on the Karte or a plan', () => {
    const { actions, state } = harness(baseTrupp({ no: 1 }), {
      entities: [{ id: 'e1', kind: 'team', layer: 'ops', coord: [7.5, 47.5], label: 'Trupp 4', trail: [] }],
      board: { modul6: [{ id: 'r1', kind: 'resource', x: 0.5, y: 0.5, floor: 0, text: 'Trupp 2', t: '', trail: [] }] },
    })
    actions.createTrupp(fresh('T9'))
    expect(state.trupps.find((t) => t.id === 'T9')!.no).toBe(5)
  })

  it('keeps a number the caller already chose', () => {
    const { actions, state } = harness(baseTrupp({ no: 1 }))
    actions.createTrupp({ ...fresh('T9'), no: 7 })
    expect(state.trupps.find((t) => t.id === 'T9')!.no).toBe(7)
  })

  it('writes the number and the leader on housekeeping rows, the whole crew on safety rows', () => {
    const lines: string[] = []
    const { actions } = harness(baseTrupp({ no: 3, members: ['Frei Nina'], status: 'angemeldet', entryTime: '', lastContactTime: '' }),
      undefined, (_i, text) => lines.push(text))
    actions.editTrupp('T1', { name: 'Keller Anna', pressure: 300, funkkanal: 5 })
    actions.setTruppStatus('T1', 'aktiv')
    expect(lines[0]).toMatch(/^Trupp 3 \(Keller Anna\): /)
    expect(lines[1]).toBe('Trupp 3 (Keller Anna / Frei Nina): Eintritt')
  })
})

/* ── The crew is a row of the log (12.09., docs/trupp-naming.md §3) ─────────────────────────── */
describe('useTruppActions — crew rows', () => {
  it('an edit that changes the crew appends one; an edit that does not, does not', () => {
    const t = baseTrupp({ members: ['Frei Nina'], readings: [{ t: '2026-07-06T10:00:00Z', bar: 300, kind: 'entry' }] })
    const first = harness(t)
    first.actions.editTrupp('T1', { name: 'Keller Anna', members: ['Frei Nina'], pressure: 300, funkkanal: 7 })
    expect(first.state.trupps[0].readings).toHaveLength(1)
    const second = harness(first.state.trupps[0])
    second.actions.editTrupp('T1', { name: 'Frei Nina', members: ['Keller Anna'], pressure: 300 })
    expect(second.state.trupps[0].readings?.slice(-1)[0]).toMatchObject({ kind: 'crew', crew: { name: 'Frei Nina', members: ['Keller Anna'] } })
  })

  it('the timeline’s ↷ re-applies the SAME crew row — stamped once, not per redo', () => {
    const timeline = createUndoTimeline()
    const h = harness(baseTrupp({ members: [], readings: [] }))
    const actions = useTruppActions({ ...h.deps, undoTimeline: timeline, liveTrupps: () => h.state.trupps })
    actions.editTrupp('T1', { name: 'Keller Anna', members: ['Frei Nina'], pressure: 300 })
    const stamped = h.state.trupps[0].readings?.slice(-1)[0]
    expect(stamped).toMatchObject({ kind: 'crew' })
    timeline.undo()
    expect(h.state.trupps[0].readings).toEqual([])
    timeline.redo()
    expect(h.state.trupps[0].readings?.slice(-1)[0]).toEqual(stamped)
  })
})

describe('useTruppActions — the Alarmdruck is a reading of its own kind', () => {
  const alarmBar = appConfig.atemschutz.alarmBar

  it('files the reading that CROSSES the Alarmdruck as «alarm», and logs one row for it', () => {
    const lines: string[] = []
    const { actions, state } = harness(
      baseTrupp({ lastPressureBar: alarmBar + 50, readings: [] }),
      undefined,
      (_i, text) => lines.push(text),
    )
    actions.recordPressure('T1', alarmBar)
    const r = state.trupps[0].readings ?? []
    expect(r[r.length - 1]).toMatchObject({ kind: 'alarm', bar: alarmBar })
    // ⚠️ ONE row, not «Druck 100 bar» followed by «Alarmdruck 100 bar erreicht» in the same minute
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(appConfig.copy.atemschutz.readingKind.alarm)
  })

  it('an ordinary reading above the Alarmdruck stays a plain Druck', () => {
    const { actions, state } = harness(baseTrupp({ lastPressureBar: 300, readings: [] }))
    actions.recordPressure('T1', 250)
    const r = state.trupps[0].readings ?? []
    expect(r[r.length - 1]).toMatchObject({ kind: 'pressure', bar: 250 })
  })

  it('does not repeat itself once the Trupp is already below the Alarmdruck', () => {
    const { actions, state } = harness(baseTrupp({ lastPressureBar: alarmBar - 10, readings: [] }))
    actions.recordPressure('T1', alarmBar - 20)
    const r = state.trupps[0].readings ?? []
    expect(r[r.length - 1]).toMatchObject({ kind: 'pressure' })
  })

  it('uses the separate Rückzug line for a Trupp already on its way out', () => {
    const rueckzugBar = appConfig.atemschutz.alarmBarRueckzug
    const { actions, state } = harness(baseTrupp({
      status: 'rueckzug', lastPressureBar: rueckzugBar + 10, readings: [],
    }))
    actions.recordPressure('T1', rueckzugBar)
    const r = state.trupps[0].readings ?? []
    expect(r[r.length - 1]).toMatchObject({ kind: 'alarm', bar: rueckzugBar })
  })
})

// ⚠️ The Atemschutz page of the Rapport prints `readings`. Re-deploying used to START A NEW LOG,
// so the deployment that had been under PA the longest was the one missing from the safety
// document — the same «replace instead of keep» that Trupp-delete was fixed for.
describe('re-deploying a Trupp keeps the pressure log', () => {
  const deployed = (): Trupp => baseTrupp({
    status: 'raus', exitTime: '2026-07-06T10:40:00Z', lowestBar: 120, entryPressureBar: 300,
    readings: [
      { t: '2026-07-06T10:00:00Z', bar: 300, kind: 'entry' },
      { t: '2026-07-06T10:20:00Z', bar: 180, kind: 'pressure' },
      { t: '2026-07-06T10:40:00Z', bar: 120, kind: 'pressure' },
    ],
  })

  it('appends the fresh cylinder to what was already recorded', () => {
    const { actions, state } = harness(deployed())
    actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 300 })
    const r = state.trupps[0].readings!
    expect(r).toHaveLength(5)
    expect(r.slice(0, 3).map((x) => x.bar)).toEqual([300, 180, 120])
    expect(r[3]).toMatchObject({ bar: 300, kind: 'entry' })
    expect(r[4]).toMatchObject({ kind: 'crew', crew: { name: 'Keller Anna', members: [] } })
    // …while the CARD is about the running deployment again
    expect(state.trupps[0].lowestBar).toBe(300)
    expect(state.trupps[0].exitTime).toBeUndefined()
  })

  // ⚠️ …and the correction path has to follow: index 0 is now the entry of an Einsatz that is over.
  // Two harnesses, because the factory closes over the trupps it was given — one render each,
  // exactly like the app.
  it('corrects the entry pressure of the RUNNING deployment, not the first one', () => {
    const first = harness(deployed())
    first.actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 200 })

    const second = harness(first.state.trupps[0])
    second.actions.editTrupp('T1', { name: 'Keller Anna', pressure: 300 })
    const r = second.state.trupps[0].readings!
    expect(r[0].bar).toBe(300)   // the old deployment's entry, untouched (it happened to be 300)
    expect(r[1].bar).toBe(180)   // …and its readings
    expect(r[3].bar).toBe(300)   // the corrected entry of the current run
    // the lowest is measured over the RUNNING deployment only — 120 bar was another bottle, and
    // the crew row's carried 200 is not a measurement either
    expect(second.state.trupps[0].lowestBar).toBe(300)
  })
})

/* ── A placed symbol and its Trupp find each other in ANY order ────────────────────────────────
 *
 * The mirror of the hose link: a «Trupp 2» dropped on the Lage before anybody was registered can
 * be joined to its Atemschutz-Trupp afterwards, from either end. One symbol belongs to one Trupp,
 * a takeover asks first — and NOTHING in here touches a contact clock. */
describe('useTruppActions — placed symbol ⇄ Trupp', () => {
  const marker = (over: Partial<Entity> & { id: string }): Entity =>
    ({ kind: 'team', layer: 'operational', coord: [7.5, 47.4], ...over } as Entity)

  /** two Trupps on one board — the shape adoption needs (somebody to take a symbol FROM) */
  function pair(a: Trupp, b: Trupp, seed?: { entities?: Entity[]; board?: BoardDoc }) {
    const state = {
      trupps: [a, b],
      board: seed?.board ?? {},
      doc: { entities: seed?.entities ?? [], drawings: [] } as Doc,
    }
    const apply = <T,>(cur: T, x: SetStateAction<T>): T => (typeof x === 'function' ? (x as (p: T) => T)(cur) : x)
    const lines: string[] = []
    // eslint-disable-next-line react-hooks/rules-of-hooks -- plain closure factory, no hooks inside
    const actions = useTruppActions({
      trupps: state.trupps, drawings: state.doc.drawings, entities: state.doc.entities,
      objects: objectsFromLegacy(state.doc.entities, state.doc.drawings, state.board),
      setTrupps: ((x) => { state.trupps = apply(state.trupps, x) }) as Dispatch<SetStateAction<Trupp[]>>,
      board: state.board,
      setBoard: ((x) => { state.board = apply(state.board, x) }) as Dispatch<SetStateAction<BoardDoc>>,
      setDocRaw: ((x) => { state.doc = apply(state.doc, x) }) as Dispatch<SetStateAction<Doc>>,
      building: null, log: (_i, t) => lines.push(t), logPlan: (_i, t) => lines.push(t), emit: () => {},
      setMode: () => {}, setActivePlanId: () => {}, setPanel: () => {}, setPlanFocus: () => {},
      mapCenter: () => [7.53, 47.41], focusMapEntity: () => {}, focusMapDrawing: () => {},
    })
    return { actions, state, lines }
  }

  const anna = baseTrupp({})
  const beat = baseTrupp({ id: 'T2', name: 'Berger Beat' })

  beforeEach(() => { ui.confirms.length = 0; ui.answer = false })

  it('joins a loose marker: the symbol takes the Trupp’s name, the Trupp its place', async () => {
    const { actions, state } = pair(anna, beat, { entities: [marker({ id: 'e1', label: 'Trupp 2', color: '#111111' })] })
    expect(await actions.adoptTruppMarker('T1', 'e1')).toBe(true)
    expect(state.doc.entities[0].truppId).toBe('T1')
    expect(state.doc.entities[0].label).toBe('Keller Anna')
    expect(state.doc.entities[0].color).not.toBe('#111111') // repainted to the Trupp's colour
    expect(state.trupps[0].entityId).toBe('e1')
    expect(ui.confirms).toHaveLength(0) // nobody held it — nothing to ask
  })

  // the dots ARE the Truppverfolgung: adopting patches the marker, it never re-places it
  it('keeps the marker’s recorded trail', async () => {
    const trail = [{ coord: [7.5, 47.4] as [number, number], t: '10:04' }]
    const { actions, state } = pair(anna, beat, { entities: [marker({ id: 'e1', trail })] })
    await actions.adoptTruppMarker('T1', 'e1')
    expect(state.doc.entities[0].trail).toEqual(trail)
  })

  it('joins a plan chip and records the plan it stands on', async () => {
    const chip = { id: 'a1', kind: 'resource' as const, x: 0.4, y: 0.6, floor: 2, text: 'Trupp 2' }
    const { actions, state } = pair(anna, beat, { board: { gebaeude: [chip] } })
    expect(await actions.adoptTruppMarker('T1', 'a1')).toBe(true)
    expect(state.board.gebaeude[0].truppId).toBe('T1')
    expect(state.trupps[0].annoId).toBe('a1')
    expect(state.trupps[0].planId).toBe('gebaeude')
    expect(state.trupps[0].entityId).toBeUndefined()
  })

  // one Trupp, one place — the same rule «Platzieren» follows
  it('drops the Trupp’s previous placement', async () => {
    const chip = { id: 'a1', kind: 'resource' as const, x: 0.5, y: 0.5, floor: 0, text: 'Keller Anna', truppId: 'T1' }
    const { actions, state } = pair(baseTrupp({ annoId: 'a1', planId: 'gebaeude' }), beat, {
      entities: [marker({ id: 'e1', label: 'Trupp 2' })], board: { gebaeude: [chip] },
    })
    await actions.adoptTruppMarker('T1', 'e1')
    expect(state.board.gebaeude).toEqual([])
    expect(state.trupps[0].entityId).toBe('e1')
    expect(state.trupps[0].annoId).toBeUndefined()
  })

  it('asks before taking a symbol off another Trupp — and Abbrechen writes nothing', async () => {
    const held = { ...beat, entityId: 'e1' }
    const { actions, state } = pair(anna, held, { entities: [marker({ id: 'e1', truppId: 'T2', label: 'Berger Beat' })] })
    expect(await actions.adoptTruppMarker('T1', 'e1')).toBe(false)
    expect(ui.confirms).toHaveLength(1)
    expect(ui.confirms[0].message).toContain('Berger Beat')
    expect(ui.confirms[0].message).toContain('Keller Anna')
    expect(state.doc.entities[0].truppId).toBe('T2')
    expect(state.trupps[1].entityId).toBe('e1')
  })

  it('…and on «Übernehmen» the previous Trupp loses the PLACEMENT and nothing else', async () => {
    ui.answer = true
    const held = { ...beat, entityId: 'e1', lastContactTime: '2026-07-06T10:00:00Z', status: 'aktiv' as const }
    const { actions, state } = pair(anna, held, { entities: [marker({ id: 'e1', truppId: 'T2' })] })
    expect(await actions.adoptTruppMarker('T1', 'e1')).toBe(true)
    expect(state.doc.entities[0].truppId).toBe('T1')
    expect(state.trupps[0].entityId).toBe('e1')
    const previous = state.trupps[1]
    expect(previous.entityId).toBeUndefined()
    // ⚠️ the clock doctrine: a takeover of a SYMBOL is not an event in the Atemschutzüberwachung
    expect(previous.status).toBe('aktiv')
    expect(previous.lastContactTime).toBe('2026-07-06T10:00:00Z')
    expect(previous.exitTime).toBeUndefined()
    expect(previous.readings).toEqual(held.readings)
  })

  it('never asks the operator to take a symbol over from itself', async () => {
    const { actions } = pair(baseTrupp({ entityId: 'e1' }), beat, { entities: [marker({ id: 'e1', truppId: 'T1' })] })
    expect(await actions.adoptTruppMarker('T1', 'e1')).toBe(true)
    expect(ui.confirms).toHaveLength(0)
  })

  it('refuses an id that is not a placed Trupp', async () => {
    const { actions } = pair(anna, beat, { entities: [marker({ id: 's1', kind: 'symbol' })] })
    expect(await actions.adoptTruppMarker('T1', 's1')).toBe(false)
    expect(await actions.adoptTruppMarker('T1', 'nope')).toBe(false)
  })

  it('releasing leaves the symbol standing — it just belongs to nobody', () => {
    const { actions, state } = pair(baseTrupp({ entityId: 'e1' }), beat, {
      entities: [marker({ id: 'e1', truppId: 'T1', label: 'Keller Anna' })],
    })
    actions.releaseTruppMarker('e1')
    expect(state.doc.entities).toHaveLength(1)
    expect(state.doc.entities[0].truppId).toBeUndefined()
    expect(state.doc.entities[0].label).toBe('Keller Anna')
    expect(state.trupps[0].entityId).toBeUndefined()
    // …and the clock is untouched here too
    expect(state.trupps[0].status).toBe('aktiv')
    expect(state.trupps[0].lastContactTime).toBe(anna.lastContactTime)
  })
})

/* ── «Der Trupp steht jetzt da – ist er eingerückt?» ────────────────────────────────────────────
 *
 * Placing (or joining) a symbol for a Trupp the board says never went in is the one moment the
 * picture and the record disagree. The ask is the fix; confirming runs the board's own
 * «Einrücken», declining leaves the symbol and nothing else. */
describe('useTruppActions — the check-in ask on placement', () => {
  const standby = () => baseTrupp({ status: 'angemeldet', entryTime: '', lastContactTime: '', readings: [] })

  beforeEach(() => { ui.confirms.length = 0; ui.answer = false })

  it('asks when an angemeldeter Trupp is placed, and «Einrücken» starts the clock', async () => {
    ui.answer = true
    const { actions, state } = harness(standby())
    actions.placeTruppOnMap('T1')
    await Promise.resolve() // the ask is fired-and-forgotten by the placement
    await Promise.resolve()
    expect(ui.confirms).toHaveLength(1)
    expect(ui.confirms[0].message).toContain('Keller Anna')
    expect(state.trupps[0].status).toBe('aktiv')
    expect(state.trupps[0].entryTime).toBeTruthy()
    expect(state.trupps[0].lastContactTime).toBeTruthy()
    // the board's own «Einrücken» — so the entry reading is written the same way
    const readings = state.trupps[0].readings ?? []
    expect(readings[readings.length - 1]).toMatchObject({ kind: 'entry', bar: 300 })
  })

  it('declining places the symbol and nothing else — no clock, no entry row', async () => {
    const { actions, state } = harness(standby())
    actions.placeTruppOnMap('T1')
    await Promise.resolve()
    await Promise.resolve()
    expect(ui.confirms).toHaveLength(1)
    expect(state.doc.entities[0].truppId).toBe('T1') // …the placement itself stands
    expect(state.trupps[0].status).toBe('angemeldet')
    expect(state.trupps[0].entryTime).toBe('')
    expect(state.trupps[0].readings).toEqual([])
  })

  // a crew that is already inside has nothing to confirm, and one that is out would need a fresh
  // cylinder («Wieder einrücken») — neither may be asked on a placement
  it('stays quiet for a Trupp that is in the field or already out', async () => {
    const inField = harness(baseTrupp({ status: 'aktiv' }))
    inField.actions.placeTruppOnMap('T1')
    const out = harness(baseTrupp({ status: 'raus', exitTime: '2026-07-06T11:00:00Z' }))
    out.actions.placeTruppOnMap('T1')
    await Promise.resolve()
    await Promise.resolve()
    expect(ui.confirms).toHaveLength(0)
  })
})

/* ── The Tafel on the ONE global timeline (08.09.2026) ────────────────────────────────────────
 * Every Atemschutz mutation used to be reachable only through its own toast, which expired after
 * six seconds. It is on the header's ↶ now — so these pin the two things that make that safe:
 * the step goes back as ONE unit, and a ↷ never invents a NEWER Funkkontakt. */
describe('useTruppActions — what the global timeline can take back', () => {
  const timed = (trupp: Trupp) => {
    const timeline = createUndoTimeline()
    const rows: { text: string; subjectId?: string }[] = []
    const h = harness(trupp, undefined, () => {}, rows)
    // the same closure factory, now knowing the timeline and how to read the CURRENT board
    // eslint-disable-next-line react-hooks/rules-of-hooks -- plain closure factory, no hooks inside
    const actions = useTruppActions({
      ...(h.deps), undoTimeline: timeline, liveTrupps: () => h.state.trupps,
    })
    return { actions, state: h.state, timeline, rows }
  }

  it('takes a Kontakt back on the card it was booked on, clock and reading together', () => {
    const { actions, state, timeline } = timed(baseTrupp({ lastContactTime: '2026-07-06T10:00:00Z' }))
    actions.recordContact('T1')
    const after = state.trupps[0]
    expect(after.lastContactTime).not.toBe('2026-07-06T10:00:00Z')
    expect(after.readings?.filter((r) => r.kind === 'contact')).toHaveLength(1)

    expect(timeline.peekUndo()?.label).toBe('Trupp Keller Anna: Kontakt bestätigt')
    timeline.undo()
    expect(state.trupps[0].lastContactTime).toBe('2026-07-06T10:00:00Z')
    expect(state.trupps[0].readings ?? []).toEqual([])
  })

  it('re-stamps the ORIGINAL contact time on a redo, never a fresher one', () => {
    // ⚠️ The safety doctrine: an undo may leave a clock showing MORE elapsed time, never less.
    // Re-running the action would stamp «now» and quietly buy the crew back minutes it never had.
    const { actions, state, timeline } = timed(baseTrupp({}))
    actions.recordContact('T1')
    const stamped = state.trupps[0].lastContactTime
    timeline.undo()
    timeline.redo()
    expect(state.trupps[0].lastContactTime).toBe(stamped)
    expect(state.trupps[0].readings?.filter((r) => r.kind === 'contact')).toHaveLength(1)
  })

  it('puts a whole Eintritt back as one unit — status, clock and entry row', () => {
    const { actions, state, timeline } = timed(baseTrupp({ status: 'angemeldet', entryTime: '', lastContactTime: '' }))
    actions.setTruppStatus('T1', 'aktiv')
    expect(state.trupps[0].status).toBe('aktiv')
    expect(state.trupps[0].entryTime).toBeTruthy()

    timeline.undo()
    expect(state.trupps[0].status).toBe('angemeldet')
    expect(state.trupps[0].entryTime).toBe('')
    expect(state.trupps[0].lastContactTime).toBe('')
    expect(state.trupps[0].readings ?? []).toEqual([])
  })

  it('un-stamps removedAt rather than re-creating a deleted Trupp', () => {
    // ⚠️ Löschen is a stamp (17.08.), so its undo is un-stamping. A re-created card would be a
    // second registration of a crew that only ever registered once.
    const { actions, state, timeline } = timed(baseTrupp({}))
    actions.deleteTrupp('T1')
    expect(state.trupps[0].removedAt).toBeTruthy()

    timeline.undo()
    expect(state.trupps).toHaveLength(1)
    expect(state.trupps[0].removedAt).toBeUndefined()
  })

  it('brings a deleted Trupp back WITHOUT its dead placement refs', () => {
    // ⚠️ The delete took the plan chip with it and it cannot be resurrected faithfully, so the
    // card must not come back pointing at an annotation id that is gone — «auf Plan zeigen» would
    // lead nowhere. Same strip `restoreTrupp` does; the Trupp is re-placed via «Platzieren».
    const chip = { id: 'a1', kind: 'resource' as const, x: 0.5, y: 0.5, floor: 0, text: 'Keller A.' }
    const timeline = createUndoTimeline()
    const h = harness(baseTrupp({ annoId: 'a1', planId: 'p1' }), { board: { p1: [chip] } })
    const actions = useTruppActions({ ...h.deps, undoTimeline: timeline, liveTrupps: () => h.state.trupps })
    actions.deleteTrupp('T1')
    expect(h.state.board.p1).toEqual([])

    timeline.undo()
    expect(h.state.trupps[0].removedAt).toBeUndefined()
    expect(h.state.trupps[0].annoId).toBeUndefined()
    expect(h.state.trupps[0].planId).toBeUndefined()
  })

  it('takes an Anmeldung back by stamping it off the board, not by deleting the record', () => {
    const { actions, state, timeline } = timed(baseTrupp({}))
    actions.createTrupp(baseTrupp({ id: 'T2', name: 'Meier Urs' }))
    expect(state.trupps).toHaveLength(2)

    timeline.undo()
    expect(state.trupps).toHaveLength(2)            // still on the Rapport …
    expect(state.trupps[1].removedAt).toBeTruthy()  // … and off the board
  })

  it('writes its own Verlauf row for the step, and never rewrites the one it corrects', () => {
    const { actions, timeline, rows } = timed(baseTrupp({}))
    actions.recordContact('T1')
    expect(rows).toHaveLength(1)
    timeline.undo()
    expect(rows).toHaveLength(2)
    expect(rows[0].text).toBe('Trupp Keller Anna: Kontakt bestätigt')
    expect(rows[1].text).toBe('Trupp Keller Anna: Kontakt bestätigt rückgängig gemacht')
    expect(rows[1].subjectId).toBe('T1')
  })

  it('declines quietly when the card the step points at is gone', () => {
    const { actions, state, timeline } = timed(baseTrupp({}))
    actions.recordContact('T1')
    state.trupps = [] // a merge took it away between the tap and the ↶

    expect(timeline.undo()).toMatchObject({ status: 'lost' })
    expect(state.trupps).toEqual([])
  })

  it('stops offering a delete the toast’s own «Rückgängig» already took back', () => {
    const { actions, timeline } = timed(baseTrupp({}))
    const drop = actions.deleteTrupp('T1')
    expect(timeline.canUndo()).toBe(true)
    drop?.()
    expect(timeline.canUndo()).toBe(false)
  })
})

/**
 * ── Die Leitung verbindet sich am Bild, nicht im Modus ──────────────────────────────────────
 *
 * 15.09.2026: the armed «Leitung wählen» tap mode is gone. A hose end coupled to a Trupp's
 * marker — by whichever of the two was moved onto the other — is what says who works that
 * Leitung, on both surfaces. The geometry of «dropped on the end» is tested in
 * lineAttachments (nearestFreeEndpoint); this is the writing half.
 */
describe('useTruppActions automatic hose ↔ Trupp join', () => {
  const hose = (over: Partial<Drawing> = {}): Drawing =>
    ({ id: 'd1', kind: 'line', coords: [[7.5, 47.4], [7.51, 47.41]], ...over })
  const onObject = (id: string): LineAttachment => ({ target: { kind: 'object', id }, routing: 'trace' })
  const teamMarker = (over: Partial<Entity>): Entity =>
    ({ id: 'e1', kind: 'team', layer: 'operational', coord: [7.5, 47.4], ...over } as Entity)

  beforeEach(() => { ui.confirms.length = 0; ui.answer = false })

  it('joins a Karte hose whose end just snapped onto a bound Trupp marker', () => {
    const { actions, state } = harness(baseTrupp({ lineNo: 2 }), {
      entities: [teamMarker({ truppId: 'T1' })], drawings: [hose()],
    })
    expect(actions.linkLineToAttachedTrupp('d1', onObject('e1'))).toBe(true)
    expect(state.doc.drawings[0].truppId).toBe('T1')
    expect(state.doc.drawings[0].lineNo).toBe(2) // the ordinary link, number and all
    expect(state.trupps[0].lineId).toBe('d1')
  })

  it('does the same on a Plan — one join, whichever surface the hose is drawn on', () => {
    const chip = { id: 'a1', kind: 'resource' as const, x: 0.4, y: 0.6, floor: 0, text: 'Keller Anna', truppId: 'T1' }
    const anno = { id: 'p1', kind: 'draw' as const, pts: [[0.1, 0.1, 0], [0.4, 0.6, 0]] as [number, number, number][] }
    const { actions, state } = harness(baseTrupp({}), { board: { gebaeude: [chip, anno] } })
    expect(actions.linkLineToAttachedTrupp('p1', onObject('a1'))).toBe(true)
    expect(state.board.gebaeude[1].truppId).toBe('T1')
    expect(state.trupps[0].lineId).toBe('p1')
  })

  // «Lösen» parts them again (15.09.) – but only the coupling the link actually stands on
  it('drops the link when the hose end lets go of the Trupp marker it was joined through', () => {
    const { actions, state } = harness(baseTrupp({ lineNo: 2, lineId: 'd1' }), {
      entities: [teamMarker({ truppId: 'T1' })], drawings: [hose({ truppId: 'T1', lineNo: 2 })],
    })
    expect(actions.unlinkLineFromDetachedTrupp('d1', onObject('e1'))).toBe(true)
    expect(state.trupps[0].lineId).toBeUndefined()
    expect(state.doc.drawings[0].truppId).toBeUndefined()
  })

  it('keeps a link when the coupling that ends belonged to somebody else, or to nobody', () => {
    const { actions, state } = harness(baseTrupp({ lineNo: 2, lineId: 'd1' }), {
      entities: [teamMarker({ truppId: 'T1' }), teamMarker({ id: 'e2' })], drawings: [hose({ truppId: 'T1', lineNo: 2 })],
    })
    expect(actions.unlinkLineFromDetachedTrupp('d1', onObject('e2'))).toBe(false)
    expect(actions.unlinkLineFromDetachedTrupp('d1', undefined)).toBe(false)
    expect(state.trupps[0].lineId).toBe('d1')
  })

  // «Kein Trupp» parts the picture too (15.09.): from the line's side the hose lets go of the
  // marker, from the marker's side the Trupp lets go of the hose
  it('uncouples the hose end from the marker when the Trupp is unlinked', () => {
    const { actions, state } = harness(baseTrupp({ lineId: 'd1', lineNo: 2 }), {
      entities: [teamMarker({ truppId: 'T1', coord: [7.51, 47.41] })],
      drawings: [hose({ truppId: 'T1', lineNo: 2, endAttachment: onObject('e1') })],
    })
    actions.unlinkTruppLine('T1')
    expect(state.doc.drawings[0].endAttachment).toBeUndefined()
    expect(state.doc.drawings[0].coords[1]).toEqual([7.51, 47.41])
    expect(state.trupps[0].lineId).toBeUndefined()
  })

  it('«Kein Trupp» on a coupled marker unlinks the Leitung as well', () => {
    const { actions, state } = harness(baseTrupp({ entityId: 'e1', lineId: 'd1', lineNo: 2 }), {
      entities: [teamMarker({ truppId: 'T1', coord: [7.51, 47.41] })],
      drawings: [hose({ truppId: 'T1', lineNo: 2, endAttachment: onObject('e1') })],
    })
    actions.releaseTruppMarker('e1')
    expect(state.trupps[0].lineId).toBeUndefined()
    expect(state.doc.drawings[0].truppId).toBeUndefined()
    expect(state.doc.drawings[0].endAttachment).toBeUndefined()
    expect(state.doc.entities[0].truppId).toBeUndefined()
  })

  // link = marker at the hose end (15.09.): whichever door the link comes through, the Trupp's
  // marker ends up coupled to the hose's END – moved there, or made there
  it('moves an existing marker onto the hose end and couples the end to it', () => {
    const { actions, state } = harness(baseTrupp({}), {
      entities: [teamMarker({ truppId: 'T1', coord: [7.4, 47.3], dockedTo: 'h1' }), { id: 'h1', kind: 'symbol', layer: 'lage', coord: [7.4, 47.3], symbol: 'S' } as Entity],
      drawings: [hose()],
    })
    expect(actions.linkTruppLine('T1', 'd1')).toBe(true)
    const marker = state.doc.entities.find((e) => e.id === 'e1')!
    expect(marker.coord).toEqual([7.51, 47.41])
    expect(marker.dockedTo).toBeUndefined()
    // routed «Direkt» — the default for every attachment nobody chose a routing for (11.10.2026,
    // lib/lineAttachments · DEFAULT_OBJECT_ROUTING); «Spur» is the line editor's explicit choice
    expect(state.doc.drawings[0].endAttachment).toEqual({ target: { kind: 'object', id: 'e1' }, routing: 'direct' })
  })

  it('makes a marker at the hose end for a Trupp that has none on the Karte', () => {
    const { actions, state } = harness(baseTrupp({}), { drawings: [hose()] })
    expect(actions.linkTruppLine('T1', 'd1')).toBe(true)
    const marker = state.doc.entities.find((e) => e.kind === 'team' && e.truppId === 'T1')!
    expect(marker.coord).toEqual([7.51, 47.41])
    expect(state.doc.drawings[0].endAttachment?.target).toEqual({ kind: 'object', id: marker.id })
    expect(state.trupps[0].entityId).toBe(marker.id)
  })

  it('leaves an end that hangs on something else alone – a crew is not put onto a hydrant', () => {
    const { actions, state } = harness(baseTrupp({}), {
      entities: [teamMarker({ truppId: 'T1', coord: [7.4, 47.3] })],
      drawings: [hose({ endAttachment: { target: { kind: 'object', id: 'hyd' }, routing: 'direct' } })],
    })
    expect(actions.linkTruppLine('T1', 'd1')).toBe(true)
    expect(state.doc.entities.find((e) => e.id === 'e1')!.coord).toEqual([7.4, 47.3])
    expect(state.doc.drawings[0].endAttachment?.target.id).toBe('hyd')
  })

  // one Trupp per Leitung (15.09.): a second crew is refused, told why, and nothing is written
  it('refuses a second Trupp on a Leitung that still carries one in the field', () => {
    const other: Trupp = { ...baseTrupp({}), id: 'T2', name: 'Meier Hans', lineId: 'd1', lineNo: 2 }
    const { actions, state } = harness(baseTrupp({}), {
      entities: [teamMarker({ truppId: 'T1' })], drawings: [hose({ truppId: 'T2', lineNo: 2 })], trupps: [other],
    })
    expect(actions.linkTruppLine('T1', 'd1')).toBe(false)
    expect(ui.toasts[ui.toasts.length - 1]?.text).toContain('Meier Hans')
    expect(state.trupps.find((t) => t.id === 'T1')?.lineId).toBeUndefined()
    expect(state.doc.drawings[0].truppId).toBe('T2')
  })

  it('writes nothing when the end docked onto something that is not a Trupp', () => {
    const { actions, state } = harness(baseTrupp({}), {
      // a marker nobody is standing on, and a Fahrzeug
      entities: [teamMarker({}), teamMarker({ id: 'v1', kind: 'vehicle' })], drawings: [hose()],
    })
    expect(actions.linkLineToAttachedTrupp('d1', onObject('e1'))).toBe(false)
    expect(actions.linkLineToAttachedTrupp('d1', onObject('v1'))).toBe(false)
    // …nor for a branch hooked onto another Leitung, nor for an end left free
    expect(actions.linkLineToAttachedTrupp('d1', { target: { kind: 'line', id: 'd2', endpoint: 'end' }, routing: 'direct' })).toBe(false)
    expect(actions.linkLineToAttachedTrupp('d1', undefined)).toBe(false)
    expect(state.doc.drawings[0].truppId).toBeUndefined()
    expect(state.trupps[0].lineId).toBeUndefined()
  })

  // the third door into the same join: the hose was coupled to a marker before anybody stood on
  // it, so there was no Trupp to name — binding the marker is the moment there is one
  it('joins a hose already ending on the marker when that marker is adopted', async () => {
    const { actions, state } = harness(baseTrupp({}), {
      entities: [teamMarker({ label: 'Trupp 2' })],
      drawings: [hose({ endAttachment: onObject('e1') })],
    })
    expect(await actions.adoptTruppMarker('T1', 'e1')).toBe(true)
    expect(state.doc.drawings[0].truppId).toBe('T1')
    expect(state.trupps[0].lineId).toBe('d1')
    expect(state.trupps[0].entityId).toBe('e1')
  })

  it('…and adopting a marker no hose ends on links nothing', async () => {
    const { actions, state } = harness(baseTrupp({}), {
      entities: [teamMarker({ label: 'Trupp 2' })], drawings: [hose()],
    })
    expect(await actions.adoptTruppMarker('T1', 'e1')).toBe(true)
    expect(state.doc.drawings[0].truppId).toBeUndefined()
    expect(state.trupps[0].lineId).toBeUndefined()
  })
})

/* ── The Restdruck at «Raus melden» (24.09.2026, Übung Allschwilerstrasse 100) ─────────────────
 * With nowhere to put it, the Überwacher typed the exit pressure into «Eingangsdruck korrigieren»
 * three times that evening, and the Rapport printed Trupps going in with 60, 170 and 180 bar.
 * The exit now takes it: a MEASURED exit row, the Trupp's pressure state, and the Verlauf says it. */
describe('useTruppActions — Raus with a Restdruck', () => {
  it('records the Restdruck as a measured Austritt and says so in the Verlauf', () => {
    const lines: string[] = []
    const { actions, state } = harness(
      baseTrupp({ status: 'aktiv', lastPressureBar: 240, lowestBar: 240 }), undefined, (_i, text) => lines.push(text),
    )
    actions.setTruppStatus('T1', 'raus', 180)
    const t = state.trupps[0]
    expect(t.status).toBe('raus')
    expect(t.readings?.[t.readings.length - 1]).toMatchObject({ kind: 'exit', bar: 180, measured: true })
    expect(t.lastPressureBar).toBe(180)
    expect(t.lowestBar).toBe(180)
    // the Eingangsdruck is not touched — that was the whole failure
    expect(t.entryPressureBar).toBe(300)
    expect(lines).toEqual(['Trupp Keller Anna: Austritt – Restdruck 180 bar'])
  })

  it('«Ohne Druck raus» writes exactly what it always did', () => {
    const lines: string[] = []
    const { actions, state } = harness(baseTrupp({ status: 'aktiv', lastPressureBar: 240 }), undefined, (_i, text) => lines.push(text))
    actions.setTruppStatus('T1', 'raus')
    const t = state.trupps[0]
    const exit = t.readings?.[t.readings.length - 1]
    expect(exit).toMatchObject({ kind: 'exit', bar: 240 })
    expect(exit && 'measured' in exit).toBe(false)
    expect(lines).toEqual(['Trupp Keller Anna: Austritt'])
  })

  it('ignores a Restdruck on a Trupp that never went in (a stand-down, not an Austritt)', () => {
    const lines: string[] = []
    const { actions, state } = harness(baseTrupp({ status: 'angemeldet', entryTime: '', lastContactTime: '' }), undefined, (_i, text) => lines.push(text))
    actions.setTruppStatus('T1', 'raus', 180)
    const t = state.trupps[0]
    expect(t.lastPressureBar).toBeUndefined()
    expect(lines).toEqual(['Trupp Keller Anna nicht eingesetzt'])
  })
})

// 24.09.2026, D1 ⑦
describe('useTruppActions — the Sicherungstrupp going in says so', () => {
  const standing = (over: Partial<Trupp> = {}): Trupp =>
    baseTrupp({ status: 'angemeldet', entryTime: '', lastContactTime: '', readings: [], auftrag: 'sichern', ...over })

  it('writes «Sicherungstrupp eingesetzt» for the first Eintritt of a Trupp on «Sichern»', () => {
    const lines: string[] = []
    const { actions, state } = harness(standing(), undefined, (_i, t) => lines.push(t))
    actions.setTruppStatus('T1', 'aktiv')
    expect(lines).toEqual(['Trupp Keller Anna: Sicherungstrupp eingesetzt'])
    // the record is an ordinary Eintritt: the clock starts, the log opens the run
    const t = state.trupps[0]
    expect(t.status).toBe('aktiv')
    expect(t.readings?.[t.readings.length - 1]).toMatchObject({ kind: 'entry', bar: 300 })
  })

  it('keeps the plain «Eintritt» for any other Auftrag, and for a work squad on «Sichern»', () => {
    const lines: string[] = []
    harness(standing({ auftrag: 'loeschen' }), undefined, (_i, t) => lines.push(t)).actions.setTruppStatus('T1', 'aktiv')
    harness(standing({ kind: 'einfach', entryPressureBar: 0 }), undefined, (_i, t) => lines.push(t)).actions.setTruppStatus('T1', 'aktiv')
    expect(lines).toEqual(['Trupp Keller Anna: Eintritt', 'Trupp Keller Anna: Eintritt – ohne Atemschutz'])
  })

  it('is undoable like every other Eintritt — ↶ puts the crew back at the Tafel', () => {
    const { actions, state, timeline } = timed(standing())
    actions.setTruppStatus('T1', 'aktiv')
    expect(state.trupps[0].status).toBe('aktiv')
    timeline.undo()
    expect(state.trupps[0]).toMatchObject({ status: 'angemeldet', entryTime: '' })
  })
})

describe('useTruppActions — this device notes its own contacts (lib/contactEcho)', () => {
  beforeEach(resetOwnContacts)
  const lastAt = (t: Trupp) => Date.parse(t.readings![t.readings!.length - 1].t)

  it('a Kontakt, a Druck and a Rückzug written here never read as «anderes Gerät»', () => {
    const a = harness(baseTrupp({ readings: [] }))
    a.actions.recordContact('T1')
    expect(foreignContactAgo(a.state.trupps[0], lastAt(a.state.trupps[0]))).toBeNull()
    const b = harness(baseTrupp({ readings: [] }))
    b.actions.recordPressure('T1', 280)
    expect(foreignContactAgo(b.state.trupps[0], lastAt(b.state.trupps[0]))).toBeNull()
    const c = harness(baseTrupp({ readings: [] }))
    c.actions.setTruppStatus('T1', 'rueckzug')
    expect(foreignContactAgo(c.state.trupps[0], lastAt(c.state.trupps[0]))).toBeNull()
  })

  it('…while the same row arriving from elsewhere does', () => {
    const now = Date.now()
    const other = { id: 'T1', readings: [{ t: new Date(now - 5000).toISOString(), bar: 300, kind: 'contact' as const }] }
    expect(foreignContactAgo(other, now)).toBe(5)
  })
})

describe('useTruppActions — the same Kontakt tapped twice on this device', () => {
  it('writes ONE contact and ONE Verlauf row for a double tap', () => {
    const lines: string[] = []
    const { actions, state } = harness(baseTrupp({ readings: [] }), undefined, (_i, t) => lines.push(t))
    actions.recordContact('T1')
    actions.recordContact('T1')
    expect(state.trupps[0].readings?.filter((r) => r.kind === 'contact')).toHaveLength(1)
    expect(lines).toHaveLength(1)
  })

  it('still takes a Kontakt on ANOTHER Trupp at once', () => {
    const { actions, state } = harness(baseTrupp({ readings: [] }), { trupps: [baseTrupp({ id: 'T2', readings: [] })] })
    actions.recordContact('T1')
    actions.recordContact('T2')
    expect(state.trupps.map((t) => t.readings?.length)).toEqual([1, 1])
  })
})

describe('useTruppActions — an Eingangsdruck set on purpose is logged as measured', () => {
  it('re-entry with a dialled cylinder marks the entry row', () => {
    const out = baseTrupp({ status: 'raus', exitTime: '2026-07-06T10:20:00Z', readings: [{ t: '2026-07-06T10:00:00Z', bar: 300, kind: 'entry' }] })
    const { actions, state } = harness(out)
    actions.reactivateTrupp('T1', { name: 'Keller Anna', pressure: 250, pressureMeasured: true })
    const rows = state.trupps[0].readings!
    expect(rows.find((r) => r.kind === 'entry' && r.bar === 250)).toMatchObject({ measured: true })
  })
})

// staging N4 · owner pick 28 (17.11.2026): a removal and the card's «Nicht eingesetzt» are ↶ steps, no toast
describe('useTruppActions — a removal and «Nicht eingesetzt» come back on ↶, without a toast', () => {
  it('a removal stamps the card; ↶ un-stamps it', () => {
    ui.toasts.length = 0
    const { actions, state, timeline } = timed(baseTrupp({ no: 3, members: ['Graf Eva'] }))
    actions.deleteTrupp('T1')
    expect(state.trupps[0].removedAt).toBeTruthy()
    expect(ui.toasts).toEqual([])
    timeline.undo()
    expect(state.trupps[0].removedAt).toBeUndefined()
  })

  it('«Nicht eingesetzt» writes its own row; ↶ puts the Trupp back as it stood', () => {
    ui.toasts.length = 0
    const lines: string[] = []
    const waiting = baseTrupp({ no: 2, status: 'angemeldet', entryTime: '', lastContactTime: '', readings: [{ t: '2026-07-06T09:50:00Z', bar: 300, kind: 'registered' }] })
    const { actions, state, timeline } = timed(waiting, (_i, t) => lines.push(t))
    actions.setTruppStatus('T1', 'raus')
    expect(state.trupps[0].status).toBe('raus')
    // the row is still «nicht eingesetzt», never «Austritt»
    expect(lines[0]).toBe(fillTemplate(appConfig.copy.atemschutz.logNotDeployed, { name: '2 (Keller Anna)', bar: '' }))
    expect(ui.toasts).toEqual([])
    timeline.undo()
    expect(state.trupps[0].status).toBe('angemeldet')
    expect(state.trupps[0].readings?.some((r) => r.kind === 'exit')).toBe(false)
  })
})

// staging r2, N27
describe('useTruppActions — an edit row names the whole crew', () => {
  it('«Trupp N (Leader / Member): …», like every other row about the people in it', () => {
    const lines: string[] = []
    const { actions } = harness(baseTrupp({ no: 4, members: ['Graf Eva'], auftrag: 'loeschen' }), undefined, (_i, t) => lines.push(t))
    actions.editTrupp('T1', { name: 'Keller Anna', members: ['Graf Eva'], pressure: 300, auftrag: 'retten' })
    expect(lines[0]).toMatch(/^Trupp 4 \(Keller Anna \/ Graf Eva\): /)
  })
})

// F1, 08.10.2026
describe('useTruppActions — the Atemschutznotfall', () => {
  beforeEach(() => { ui.toasts.length = 0 })
  /** A board whose actions are rebuilt on the CURRENT trupps for every step — the way every render
   *  of IncidentWorkspace rebuilds them — with one shared timeline, rows and audit events. */
  const board = (trupps: Trupp[], placeOf?: (t: Trupp) => string | undefined) => {
    const timeline = createUndoTimeline()
    const rows: { icon: string; text: string; subjectId?: string }[] = []
    const events: { op: string; payload?: Record<string, unknown> }[] = []
    const [first, ...rest] = trupps
    const h = harness(first, { trupps: rest })
    const act = () => {
      // eslint-disable-next-line react-hooks/rules-of-hooks -- plain closure factory, no hooks inside
      return useTruppActions({
        ...h.deps, trupps: h.state.trupps, undoTimeline: timeline, liveTrupps: () => h.state.trupps, placeOf,
        log: (icon, text, _k, _a, _e, opts) => { rows.push({ icon, text, subjectId: opts?.subjectId }) },
        emit: (op, payload) => { events.push({ op, payload }) },
      })
    }
    return { act, state: h.state, timeline, rows, events }
  }
  const inside = (over: Partial<Trupp> = {}): Trupp => baseTrupp({
    no: 2, name: 'Keller Anna', members: ['Frei Nina'], auftrag: 'loeschen', ziel: '2. OG links', funkkanal: 11,
    lastPressureBar: 180, lastPressureTime: '2026-07-06T10:12:00Z', lastContactTime: '2026-07-06T10:14:00Z', readings: [], ...over,
  })
  const sitr = (over: Partial<Trupp> = {}): Trupp => baseTrupp({
    id: 'S1', no: 4, name: 'Meier Beat', status: 'angemeldet', entryTime: '', lastContactTime: '', auftrag: 'sichern', readings: [], ...over,
  })

  it('raises the Notfall on a crew inside: the clock, its own log row, ONE Verlauf row with the facts, an audit event', () => {
    const b = board([inside()], () => 'Gebäude · 2. OG')
    b.act().triggerNotfall('T1')
    const t = b.state.trupps[0]
    expect(t.notfallAt).toBeTruthy()
    expect(t.readings?.[t.readings.length - 1]).toMatchObject({ kind: 'notfall', bar: 180, t: t.notfallAt })
    expect(b.rows).toHaveLength(1)
    const time = (iso: string) => new Date(iso).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' })
    expect(b.rows[0]).toMatchObject({ icon: 'warn', subjectId: 'T1' })
    expect(b.rows[0].text).toBe(`Trupp 2 (Keller Anna / Frei Nina): Notfall ausgelöst – Ort Löschen – 2. OG links · Gebäude · 2. OG, `
      + `letzter Kontakt ${time('2026-07-06T10:14:00Z')} Uhr, 180 bar (${time('2026-07-06T10:12:00Z')} Uhr), Kanal 11`)
    expect(b.events).toEqual([{ op: 'atemschutz.notfall', payload: { id: 'T1' } }])
    // no toast (owner pick 28): the ↶ is the way back, the banner what the operator looks at
    expect(ui.toasts).toEqual([])
  })

  it('names the Eingangsdruck when no Druck was ever reported, and leaves out what is not known', () => {
    const b = board([inside({ lastPressureBar: undefined, lastPressureTime: undefined, funkkanal: undefined, auftrag: undefined, ziel: undefined })])
    b.act().triggerNotfall('T1')
    expect(b.rows[0].text).toMatch(/: Notfall ausgelöst – letzter Kontakt \d\d:\d\d Uhr, Eingangsdruck 300 bar$/)
  })

  it('is offered only on an Atemschutz-Trupp that is inside, and never twice', () => {
    for (const t of [inside({ status: 'angemeldet', entryTime: '' }), inside({ status: 'raus', exitTime: '2026-07-06T10:20:00Z' }), inside({ kind: 'einfach' })]) {
      const b = board([t])
      b.act().triggerNotfall('T1')
      expect(b.state.trupps[0].notfallAt).toBeUndefined()
      expect(b.rows).toEqual([])
    }
    const b = board([inside()])
    b.act().triggerNotfall('T1')
    const at = b.state.trupps[0].notfallAt
    b.act().triggerNotfall('T1')
    expect(b.state.trupps[0].notfallAt).toBe(at)
    expect(b.rows).toHaveLength(1)
  })

  it('a mistaken trigger is cheap to undo on ↶ and still recorded — with its counter-row', () => {
    const b = board([inside()])
    b.act().triggerNotfall('T1')
    expect(b.timeline.peekUndo()?.label).toMatch(/^Trupp 2 \(Keller Anna \/ Frei Nina\): Notfall ausgelöst/)
    b.timeline.undo()
    const t = b.state.trupps[0]
    expect(t.notfallAt).toBeUndefined()
    expect(t.readings ?? []).toEqual([])
    expect(b.rows.map((r) => r.text)).toEqual([
      expect.stringMatching(/Notfall ausgelöst/),
      expect.stringMatching(/^Trupp 2 .*Notfall ausgelöst.* rückgängig gemacht$/),
    ])
  })

  it('ends it with its own row and reading; the crew stays where it is, and ↶ brings the ORIGINAL clock back', () => {
    const b = board([inside()])
    b.act().triggerNotfall('T1')
    const at = b.state.trupps[0].notfallAt
    b.act().endNotfall('T1')
    const t = b.state.trupps[0]
    expect(t.notfallAt).toBeUndefined()
    expect(t.status).toBe('aktiv')
    expect(t.readings?.map((r) => r.kind)).toEqual(['notfall', 'notfallEnde'])
    expect(b.rows[b.rows.length - 1]?.text).toMatch(/^Trupp 2 \(Keller Anna \/ Frei Nina\): Notfall beendet – Dauer \d+:\d\d min$/)
    expect(b.events.map((e) => e.op)).toEqual(['atemschutz.notfall', 'atemschutz.notfallEnde'])
    b.timeline.undo()
    expect(b.state.trupps[0].notfallAt).toBe(at)
    expect(b.state.trupps[0].readings?.map((r) => r.kind)).toEqual(['notfall'])
  })

  it('«Raus» ends a running Notfall in the same act: both rows, the end reading, the end event — ONE ↶ restores both', () => {
    for (const exitBar of [undefined, 120]) {
      const b = board([inside()])
      b.act().triggerNotfall('T1')
      const at = b.state.trupps[0].notfallAt
      b.act().setTruppStatus('T1', 'raus', exitBar)
      const t = b.state.trupps[0]
      expect(t.status).toBe('raus')
      expect(t.notfallAt).toBeUndefined()
      expect(t.readings?.map((r) => r.kind)).toEqual(['notfall', 'exit', 'notfallEnde'])
      expect(b.rows.slice(1).map((r) => r.text)).toEqual([
        expect.stringMatching(/^Trupp 2 \(Keller Anna \/ Frei Nina\): (Austritt|.*draussen|.*120 bar)/),
        expect.stringMatching(/^Trupp 2 \(Keller Anna \/ Frei Nina\): Notfall beendet – Dauer \d+:\d\d min – Trupp draussen$/),
      ])
      expect(b.rows[2].subjectId).toBe('T1')
      expect(b.events.map((e) => e.op)).toEqual(['atemschutz.notfall', 'atemschutz.status', 'atemschutz.notfallEnde'])
      // one step on the timeline: back inside AND back in the Notfall, with the ORIGINAL clock
      expect(b.timeline.peekUndo()?.label).not.toMatch(/Notfall beendet/)
      b.timeline.undo()
      expect(b.state.trupps[0]).toMatchObject({ status: 'aktiv', notfallAt: at })
      expect(b.state.trupps[0].exitTime).toBeUndefined()
      expect(b.state.trupps[0].readings?.map((r) => r.kind)).toEqual(['notfall'])
    }
  })

  it('«Raus» on a Trupp with no Notfall writes no Notfall row', () => {
    const b = board([inside()])
    b.act().setTruppStatus('T1', 'raus')
    expect(b.rows.map((r) => r.text).join('\n')).not.toMatch(/Notfall/)
    expect(b.events.map((e) => e.op)).toEqual(['atemschutz.status'])
  })

  it('a Sicherungstrupp sent in during a Notfall says whom it went in for, and how long after', () => {
    const b = board([inside({ notfallAt: new Date(Date.now() - 90_000).toISOString() }), sitr()])
    b.act().setTruppStatus('S1', 'aktiv')
    expect(b.rows.map((r) => r.text)).toEqual([
      expect.stringMatching(/^Trupp 4 \(Meier Beat\): Sicherungstrupp eingesetzt – Notfall Trupp 2 \(Keller Anna \/ Frei Nina\), 1:3\d min nach Auslösung$/),
    ])
    // an ordinary Eintritt underneath: the clock starts, ↶ puts the crew back at the Tafel
    expect(b.state.trupps[1].status).toBe('aktiv')
    b.timeline.undo()
    expect(b.state.trupps[1]).toMatchObject({ status: 'angemeldet', entryTime: '' })
  })

  // «Kein Sicherungstrupp» is a standing Meldeleiste row since 17.11.2026 (FEEDBACK.1):
  // pinned in atemschutz.test · safetyMissing and SafetyMissingMeldung.test, not here
})

// review of #300
describe('useTruppActions — a Trupp in a Notfall stays on the board', () => {
  beforeEach(() => { ui.toasts.length = 0 })
  it('refuses «Entfernen» until «Notfall beendet», and says why', () => {
    const t = baseTrupp({ status: 'raus', exitTime: '2026-07-06T10:20:00Z', notfallAt: '2026-07-06T10:15:00Z' })
    const lines: string[] = []
    const { actions, state } = harness(t, undefined, (_i, x) => lines.push(x))
    actions.deleteTrupp('T1')
    expect(state.trupps[0].removedAt).toBeUndefined()
    expect(lines).toEqual([])
    expect(ui.toasts.map((x) => x.text)).toEqual([appConfig.copy.atemschutz.notfall.removeBlocked])
  })
})
