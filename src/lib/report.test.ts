import { afterEach, describe, expect, it, vi } from 'vitest'
import { allAuftragTypes, appConfig } from '../config/appConfig'
import { applyLocale, getCopy, inGerman, loadRecordCopy } from '../config/copy'
import type { BoardDoc, Drawing, Entity, MittelEntry, PlanDocument, TimelineEvent, Trupp, TruppReading } from '../types'

// The Zeiten grid is built from the deployment's Gruppen/Fahrzeuge, so the rows have to come
// from a config. Oberwil's shape in miniature: two groups (one with a colour), two vehicles.
const deployment = {
  identity: undefined as { demoMode: boolean } | undefined,
  alarms: { groups: [{ id: 'g1', label: 'Gr. 1', color: 'Rot' }, { id: 'tgp', label: 'Gr. 9' }] },
  fleet: { vehicles: [{ id: 'tlf', label: 'TLF' }, { id: 'pio', label: 'Pio' }] },
}
// `attendanceMergeGapMin` is its own accessor, not a field on the config object — the mock
// has to provide it or personalForPdf/hoursRows blow up on an undefined import
vi.mock('./deploymentConfig', () => ({
  getDeploymentConfig: () => deployment,
  attendanceMergeGapMin: () => 15,
  // the shipped Ausrüstung list — what a station without its own list gets
  atemschutzEquipment: () => [{ id: 'retthaube', label: 'Retthaube' }, { id: 'wbk', label: 'WBK' }, { id: 'multiwarn', label: 'Multiwarn' }],
}))
import {
  annotatedPlans,
  changedReportMetaFields,
  changedReportMetaLines, partnersForPdf,
  einsatzleiterFromScene,
  einsatzleiterSuccession,
  EINSATZLEITER_WORDS,
  eventIso,
  normalizeReportMeta,
  hasVisiblePlanAnnotation,
  journalArea,
  journalDisc,
  journalPhotos,
  journalRows,
  withoutAreaPrefix,
  pendenzRows,
  metaExtrasForPdf,
  missingTranscriptCount,
  mittelFormForPdf,
  operationalExtentPoints,
  personalForPdf,
  proofLabel,
  readingBarIsMeasured,
  readingBarShown,
  readingKindLabel,
  spanAwareClock,
  truppAuftragLabel,
  truppCrewHistory,
  truppEquipmentLabels,
  truppRunTimes,
  truppStatusLabel,
  krokiFitMaxZoom,
} from './report'

const plans: PlanDocument[] = [
  { id: 'm1', code: 'Modul 1', title: 'Übersicht', subtitle: '', imageUrl: 'm1.pdf', orientation: 'portrait' },
  { id: 'm2', code: 'Modul 2', title: 'Zugang', subtitle: '', imageUrl: 'm2.pdf', orientation: 'landscape' },
]

describe('personalForPdf (Personal-/Soldblatt rows)', () => {
  const roster = [
    { id: 'p1', name: 'Meier Anna' },
    { id: 'p2', name: 'Müller Hans' },
  ]

  it('keeps roster order, ticks recorded people with their clocks, appends guests + blanks', () => {
    const { personal } = personalForPdf(roster, {
      p1: { status: 'present', displayNameSnapshot: 'Meier Anna', checkedInAt: '2026-06-23T09:05:00' },
      g9: { status: 'left', displayNameSnapshot: 'Gast Vreni', checkedInAt: '2026-06-23T09:00:00', leftAt: '2026-06-23T10:30:00' },
    })
    expect(personal.map((p) => p.name)).toEqual(['Meier Anna', 'Müller Hans', 'Gast Vreni', '', ''])
    expect(personal[0]).toMatchObject({ name: 'Meier Anna', erfasst: true })
    expect(personal[0].times).toEqual([{ von: '09:05', bis: undefined, vonDerived: false, bisDerived: false }])
    expect(personal[1]).toMatchObject({ name: 'Müller Hans', erfasst: false })
    expect(personal[1].times).toEqual([{ von: undefined, bis: undefined, vonDerived: false, bisDerived: false }])
    // …and marked as a guest: on a signed sheet read weeks later by somebody who cannot ask,
    // an unmarked name sitting among our own roster reads as one of ours
    expect(personal[2]).toMatchObject({ name: 'Gast Vreni', erfasst: true, guest: true })
    expect(personal[0].guest).toBeFalsy()
    expect(personal[2].times).toEqual([{ von: '09:00', bis: '10:30', vonDerived: false, bisDerived: false }])
    expect(personal[3].erfasst).toBe(false)
  })

  it('prints the full roster untouched when nothing was recorded (blank form)', () => {
    const { personal } = personalForPdf(roster, {})
    expect(personal).toHaveLength(4) // roster + 2 write-in rows
    expect(personal.every((p) => !p.erfasst)).toBe(true)
  })

  it('gives someone who left and came back one row per block, not an inflated span', () => {
    const { personal } = personalForPdf(roster, {
      p1: {
        status: 'left', displayNameSnapshot: 'Meier Anna',
        checkedInAt: '2026-06-23T09:00:00', leftAt: '2026-06-23T14:00:00',
        intervals: [
          { from: '2026-06-23T09:00:00', to: '2026-06-23T11:00:00' },
          { from: '2026-06-23T13:00:00', to: '2026-06-23T14:00:00' },
        ],
      },
    })
    // one row per PERSON — the two stretches stack in the time column, they do not make two rows
    expect(personal.map((p) => p.name)).toEqual(['Meier Anna', 'Müller Hans', '', ''])
    expect(personal[0]).toMatchObject({ name: 'Meier Anna', erfasst: true })
    expect(personal[0].times?.map((t) => `${t.von}–${t.bis}`)).toEqual(['09:00–11:00', '13:00–14:00'])
  })

  it('fills an open block with the Einsatzende and MARKS it as derived', () => {
    // the printed sheet is what WinFAP reads the hours off, so an open block has to carry a
    // time — but the grey says nobody measured it
    const { personal } = personalForPdf(roster, {
      p1: { status: 'present', displayNameSnapshot: 'Meier Anna', checkedInAt: '2026-06-23T09:05:00' },
    }, { alarmedAt: '2026-06-23T09:00:00', endedAt: '2026-06-23T11:30:00' })
    expect(personal[0].times).toEqual([{ von: '09:05', bis: '11:30', vonDerived: false, bisDerived: true }])
  })

  it('derives BOTH ends for somebody ticked present with no times at all', () => {
    const { personal } = personalForPdf(roster, {
      p1: { status: 'present', displayNameSnapshot: 'Meier Anna' },
    }, { alarmedAt: '2026-06-23T09:00:00', endedAt: '2026-06-23T11:30:00' })
    // a line grey on both ends is one nobody has to check
    expect(personal[0]).toMatchObject({ erfasst: true })
    expect(personal[0].times).toEqual([{ von: '09:00', bis: '11:30', vonDerived: true, bisDerived: true }])
  })

  it('leaves an unrecorded person blank — a derived time must not invent attendance', () => {
    const { personal } = personalForPdf(roster, {}, { alarmedAt: '2026-06-23T09:00:00', endedAt: '2026-06-23T11:30:00' })
    expect(personal[0]).toMatchObject({ erfasst: false })
    expect(personal[0].times).toEqual([{ von: undefined, bis: undefined, vonDerived: false, bisDerived: false }])
  })

  it('carries the DATE once the Einsatz runs past midnight', () => {
    // «08:23 – 09:00» reads as 37 minutes when it was 25 hours
    const { personal } = personalForPdf(roster, {
      p1: { status: 'present', displayNameSnapshot: 'Meier Anna', checkedInAt: '2026-06-23T08:23:00' },
    }, { alarmedAt: '2026-06-23T08:00:00', endedAt: '2026-06-24T09:00:00' })
    expect(personal[0].times?.[0].von).toBe('23.06. 08:23')
    expect(personal[0].times?.[0].bis).toBe('24.06. 09:00')
  })

  // ⚠️ ONE row, two stretches. It used to be one row per BLOCK, so a crew member who left and
  // came back printed their name twice and was counted twice by anyone reading down the roster.
  it('prints a person who came back ONCE, with both stretches', () => {
    const { personal } = personalForPdf(roster, {
      p1: {
        status: 'present', displayNameSnapshot: 'Meier Anna', note: 'Fahrer TLF',
        intervals: [
          { from: '2026-06-23T08:00:00', to: '2026-06-23T09:30:00' },
          { from: '2026-06-23T11:00:00', to: '2026-06-23T12:00:00' },
        ],
      },
    }, { alarmedAt: '2026-06-23T08:00:00', endedAt: '2026-06-23T12:00:00' })
    const mine = personal.filter((r) => r.name === 'Meier Anna')
    expect(mine).toHaveLength(1)
    expect(mine[0].times).toHaveLength(2)
    expect(mine[0].times?.map((t) => `${t.von}–${t.bis}`)).toEqual(['08:00–09:30', '11:00–12:00'])
    // the remark belongs to the PERSON, so it is printed once
    expect(mine[0].note).toBe('Fahrer TLF')
  })

  it('prints two ticks a minute apart as ONE stretch', () => {
    // the 08.08. sheet: «22:11 – 22:58» over «22:59 – 23:20» under one name, which reads as
    // somebody who went home during an Einsatz that never stopped
    const { personal } = personalForPdf(roster, {
      p1: {
        status: 'left', displayNameSnapshot: 'Meier Anna',
        intervals: [
          { from: '2026-08-08T22:11:00', to: '2026-08-08T22:58:00' },
          { from: '2026-08-08T22:59:00', to: '2026-08-08T23:20:00' },
        ],
      },
    }, { alarmedAt: '2026-08-08T22:11:00', endedAt: '2026-08-08T23:20:00' })
    expect(personal[0].times?.map((t) => `${t.von}–${t.bis}`)).toEqual(['22:11–23:20'])
  })

  it('stays on bare clocks for an ordinary one-day Einsatz', () => {
    const { personal } = personalForPdf(roster, {
      p1: { status: 'present', displayNameSnapshot: 'Meier Anna', checkedInAt: '2026-06-23T08:23:00' },
    }, { alarmedAt: '2026-06-23T08:00:00', endedAt: '2026-06-23T11:00:00' })
    expect(personal[0].times?.[0].von).toBe('08:23')
  })
})

describe('report plan selection', () => {
  it('counts only visible board annotations', () => {
    const board: BoardDoc = {
      m1: [{ id: 't1', kind: 'text', x: 0.2, y: 0.2, text: 'EL' }],
      m2: [{ id: 't2', kind: 'text', x: 0.2, y: 0.2, text: '   ' }],
    }
    expect(hasVisiblePlanAnnotation(board, 'm1')).toBe(true)
    expect(hasVisiblePlanAnnotation(board, 'm2')).toBe(false)
    expect(annotatedPlans(plans, board, false).map((p) => p.id)).toEqual(['m1'])
    expect(annotatedPlans(plans, board, true).map((p) => p.id)).toEqual(['m1', 'm2'])
  })

  it('treats symbols/resources/drawings as visible annotations', () => {
    const board: BoardDoc = {
      m1: [{ id: 'r1', kind: 'resource', x: 0.4, y: 0.4, text: 'Trupp 1' }],
      m2: [{ id: 'd1', kind: 'draw', x: 0, y: 0, pts: [[0.1, 0.1], [0.2, 0.2]] }],
    }
    expect(annotatedPlans(plans, board, false).map((p) => p.id)).toEqual(['m1', 'm2'])
  })

  it('treats generic shapes (Rauch/Pfeil/Rechteck) as visible annotations', () => {
    const board: BoardDoc = {
      m1: [{ id: 'sh1', kind: 'shape', shape: 'cloud', x: 0.5, y: 0.5, sizeN: 0.18 }],
    }
    expect(hasVisiblePlanAnnotation(board, 'm1')).toBe(true)
  })
})

describe('report journal rows', () => {
  it('sorts chronologically and filters system noise', () => {
    const events: TimelineEvent[] = [
      { id: 'new', t: '10:00', at: '2026-06-23T08:00:00.000Z', icon: 'type', text: 'Nachkontrolle', kind: 'journal' },
      { id: 'move', t: '09:05', at: '2026-06-23T07:05:00.000Z', icon: 'select', text: 'Lüfter verschoben', kind: 'symbol' },
      { id: 'old', t: '09:00', at: '2026-06-23T07:00:00.000Z', icon: 'flag', text: 'Trupp 1 eingerückt', kind: 'team' },
      { id: 'layer', t: '09:01', at: '2026-06-23T07:01:00.000Z', icon: 'layers', text: 'Layer umgeschaltet', kind: 'layer' },
    ]
    const rows = journalRows(events, plans)
    expect(rows.map((r) => r.id)).toEqual(['old', 'new'])
    expect(rows[0].area).toBe('Trupps')
    expect(rows[1].area).toBe('Info')
  })

  it('prints what somebody wrote with the word «verschoben» in it – only a move row stays off the paper', () => {
    const row = (id: string, icon: string, text: string): TimelineEvent =>
      ({ id, t: '09:00', at: '2026-06-23T07:00:00.000Z', icon, text, kind: 'symbol' })
    const rows = journalRows([
      row('note', 'pen', 'Notiz «Tor verschoben nach Süden»'),
      row('field', 'pen', 'Abschnitt Nord: Auftrag: Tor verschoben'),
      row('move', 'select', 'Lüfter verschoben'),
    ], plans)
    expect(rows.map((r) => r.id)).toEqual(['note', 'field'])
  })

  // staging walk-through 25.09.2026: the paper printed «Symbol «Feuer» gesetzt» and dropped the
  // ↶ row that withdrew it, so the journal described a fire the Kroki beside it did not show.
  // Append-only means BOTH rows print.
  it('prints the ↶ / ↷ rows too — a taken-back act is two rows, on paper as on screen', () => {
    const events: TimelineEvent[] = [
      { id: 'set', t: '09:00', at: '2026-06-23T07:00:00.000Z', icon: 'hex', text: 'Symbol «Feuer» gesetzt', kind: 'symbol' },
      { id: 'undo', t: '09:01', at: '2026-06-23T07:01:00.000Z', icon: 'undo', text: 'Symbol «Feuer» gesetzt rückgängig gemacht', kind: 'history' },
      { id: 'legacy', t: '09:02', at: '2026-06-23T07:02:00.000Z', icon: 'undo', text: appConfig.copy.log.undo, kind: 'history' },
    ]
    expect(journalRows(events, plans).map((r) => r.id)).toEqual(['set', 'undo', 'legacy'])
  })

  // F2(c) of the same walk-through: «Gefahrentafel angedockt» printed twice «with nothing in
  // between». It was two real acts — dock, ↶, dock again — and the ↶ between them was the row the
  // paper dropped; within two minutes the repeat fold even merged the two into ONE «2×» row
  // (lib/verlauf · repeatRuns now ends every run at a ↶/↷). Only one writer produces the dock row
  // (IncidentWorkspace · finishEntityMove, on the device whose hand made the gesture; a merge, a
  // carried placard and ↶/↷ write none), and journal rows merge by id, so another device never
  // adds a second copy.
  it('prints the ↶ between two docks of the same placard, so the second «angedockt» makes sense', () => {
    const row = (id: string, n: number, text: string, kind: TimelineEvent['kind']): TimelineEvent =>
      ({ id, t: `09:0${n}`, at: `2026-06-23T07:0${n}:00.000Z`, icon: kind === 'history' ? 'undo' : 'select', text, kind, ...(kind === 'history' ? {} : { entityId: 'placard' }) })
    const events = [
      row('d1', 1, 'Gefahrentafel angedockt an «TLF»', 'symbol'),
      row('u1', 2, 'Änderung auf der Karte rückgängig gemacht', 'history'),
      row('d2', 3, 'Gefahrentafel angedockt an «TLF»', 'symbol'),
    ]
    expect(journalRows(events, plans).map((r) => r.id)).toEqual(['d1', 'u1', 'd2'])
  })

  // D6 of the final walk-through: a move prints no row, so its ↶ must not print either
  it('prints a ↶ row only WITH the row it counters — a move’s undo stays off paper like the move', () => {
    const events: TimelineEvent[] = [
      { id: 'mv', t: '09:00', at: '2026-06-23T07:00:00.000Z', icon: 'select', text: 'KP Front verschoben', kind: 'symbol' },
      { id: 'mvU', t: '09:01', at: '2026-06-23T07:01:00.000Z', icon: 'undo', text: 'KP Front verschoben rückgängig gemacht', kind: 'history' },
      { id: 'set', t: '09:02', at: '2026-06-23T07:02:00.000Z', icon: 'hex', text: 'Symbol «Feuer» gesetzt', kind: 'symbol' },
      { id: 'setU', t: '09:03', at: '2026-06-23T07:03:00.000Z', icon: 'undo', text: 'Symbol «Feuer» gesetzt rückgängig gemacht', kind: 'history' },
      { id: 'setR', t: '09:04', at: '2026-06-23T07:04:00.000Z', icon: 'redo', text: 'Symbol «Feuer» gesetzt wiederhergestellt', kind: 'history' },
    ]
    expect(journalRows(events, plans).map((r) => r.id)).toEqual(['set', 'setU', 'setR'])
  })

  // one deadline, one alarm line on paper too (lib/verlauf · repeatRuns): the plain row another
  // device wrote before it heard of the Notfall prints as the Notfall one
  it('prints the plain Atemschutz-Alarm and its Notfall twin as ONE line', () => {
    const alarm = (id: string, m: number, text: string): TimelineEvent =>
      ({ id, t: `11:0${m}`, at: `2026-12-05T10:0${m}:00.000Z`, icon: 'warn', text, kind: 'team', subjectId: 'T1' })
    const turnus = '2026-12-05T10:00:00.000Z'
    const events = [
      alarm(`azal-T1-${turnus}`, 6, 'Atemschutz-Alarm: Trupp Fabich – Überfällig'),
      alarm(`azal-T1-${turnus}-nf`, 6, 'Atemschutz-Alarm (Notfall): Trupp Fabich – Überfällig'),
      alarm(`azcl-T1-${turnus}`, 9, 'Atemschutz-Alarm beendet: Trupp Fabich – Funkkontakt'),
      alarm(`azcl-T1-${turnus}-nf`, 9, 'Atemschutz-Alarm (Notfall) beendet: Trupp Fabich – Funkkontakt'),
    ]
    expect(journalRows(events, plans).map((r) => r.id)).toEqual([`azal-T1-${turnus}-nf`, `azcl-T1-${turnus}-nf`])
  })

  it('names the Bereich each row actually came from', () => {
    const at = (n: number) => `2026-08-08T2${n}:00:00.000Z`
    const events: TimelineEvent[] = [
      // the one that started this: a Rapportangaben change used to print under «Kroki»
      { id: 'meta', t: '22:47', at: at(0), icon: 'clipboard', text: 'Rapportangaben: Einsatzleiter: Meier Anna' },
      // «team» is written by four different surfaces — the icon is what separates them
      { id: 'az', t: '22:31', at: at(1), icon: 'radio', text: 'Funkkontakt Trupp 1', kind: 'team' },
      { id: 'anw', t: '22:11', at: at(2), icon: 'people', text: 'Meier Anna anwesend', kind: 'team' },
      { id: 'mit', t: '22:20', at: at(3), icon: 'box', text: 'Ölbinder: 3 Sack', kind: 'team' },
      // the QR poster writes rows with NO kind at all
      { id: 'qr', t: '22:12', at: at(4), icon: 'user', text: 'Huber Sarah anwesend', surface: 'map' },
      { id: 'check', t: '22:15', at: at(5), icon: 'check', text: '☑ Bereitstellung', kind: 'journal' },
      { id: 'lage', t: '22:18', at: at(6), icon: 'hex', text: 'Symbol "Lüfter" gesetzt', kind: 'symbol' },
    ]
    const byId = new Map(journalRows(events, plans, undefined, null, { includeBookkeeping: true })
      .map((r) => [r.id, r.area]))
    expect(byId.get('meta')).toBe('Rapport')
    expect(byId.get('az')).toBe('Trupps')
    expect(byId.get('anw')).toBe('Anwesenheit')
    expect(byId.get('mit')).toBe('Material')
    expect(byId.get('qr')).toBe('Anwesenheit')
    expect(byId.get('check')).toBe('Checkliste')
    expect(byId.get('lage')).toBe('Kroki')
  })

  // ⚠️ The Anwesenheit's undo wrote the Atemschutz-Rückzug's icon, so «Anwesenheit
  // zurückgenommen: Studer Corinne» printed under «Atemschutz». New rows carry 'people'; the
  // ones already in the record are read off the copy template that wrote them.
  it('files an Anwesenheit undo under Anwesenheit, whichever icon it was written with', () => {
    const old: TimelineEvent = {
      id: 'u', t: '22:26', at: '2026-08-17T20:26:01.000Z', icon: 'undo', kind: 'team',
      text: 'Anwesenheit zurückgenommen: Studer Corinne',
    }
    expect(journalRows([old], plans, undefined, null, { includeBookkeeping: true })[0].area).toBe('Anwesenheit')
    const fresh: TimelineEvent = { ...old, id: 'u2', icon: 'people' }
    expect(journalRows([fresh], plans, undefined, null, { includeBookkeeping: true })[0].area).toBe('Anwesenheit')
  })

  // Owner pick 3A, 21.12.2026: the QR poster's attendance and material rows follow the tablet's
  // print rule – off the default Einsatzjournal, in the detailed audit and the Verlauf. The
  // poster is known by the server's `via: 'capture'` stamp, or by its `qr<ms>-` id on rows from
  // before that stamp; never by the wording.
  describe('QR poster bookkeeping (owner pick 3A, 21.12.2026)', () => {
    const at = (m: number) => `2026-12-21T17:${String(m).padStart(2, '0')}:00.000Z`
    const qr = (id: string, m: number, icon: string, text: string, extra: Partial<TimelineEvent> = {}): TimelineEvent =>
      ({ id, t: `18:${String(m).padStart(2, '0')}`, at: at(m), icon, text, surface: 'map', via: 'capture', ...extra })
    // Frei Anna straight to the scene, Bieri Luca stays in the Magazin and leaves at 18:57 –
    // the noisy tap sequence of the round, plus every other routine row the poster writes
    const noise: TimelineEvent[] = [
      qr('qr1', 1, 'user', 'Frei Anna im Magazin'),
      qr('qr2', 2, 'user', 'Frei Anna vor Ort'),
      qr('qr3', 3, 'user', 'Bieri Luca im Magazin'),
      qr('qr4', 4, 'user', 'Frei Anna – Bemerkung: Einsatzleiter'),
      qr('qr5', 5, 'clock', 'Zeiten von Bieri Luca korrigiert (QR)'),
      qr('qr6', 6, 'user', 'Gast Peter als weitere Person erfasst'),
      qr('qr7', 7, 'box', 'Ölbinder: 3 Sack (QR)'),
      qr('qr8', 8, 'user', 'Gast Peter aus der Anwesenheit entfernt (QR)'),
      qr('qr9', 9, 'user', 'Gast Peter wiederhergestellt (QR)'),
      qr('qr10', 57, 'user', 'Bieri Luca gegangen (QR)'),
      // a legacy poster row: written before the server stamped `via`, known by its id alone
      qr('qr1755000000000-3', 10, 'user', 'Huber Sarah anwesend (QR)', { via: undefined }),
    ]
    const kept: TimelineEvent[] = [
      // the poster's role assignment and Rapport facts, and a Beilage under both glyphs
      qr('qrMeta', 11, 'clipboard', 'Rapportangaben geändert (QR): Einsatzleiter Frei Anna'),
      qr('qrPartner', 12, 'clipboard', 'Rapportangaben (QR): Partnerorganisation Polizei ergänzt'),
      qr('qrAttach', 13, 'attach', 'Rapport-Foto hinzugefügt (QR)', { photoUrl: '/api/media/1' }),
      qr('qr1755000000000-4', 14, 'photo', 'Rapport-Foto entfernt (QR)', { via: undefined }),
      // the tablet's and the server's own rows, and a divergence the merge raised
      { id: 'note', t: '18:15', at: at(15), icon: 'type', text: 'Frei Anna anwesend', kind: 'journal' },
      { id: 'sys1', t: '18:16', at: at(16), icon: 'lock', text: 'Rapport abgeschlossen' },
      { id: 'warn', t: '18:17', at: at(17), icon: 'warn', text: 'Funkkontakt Trupp 1 überfällig', kind: 'team' },
      { id: 'c1', t: '18:18', at: at(18), icon: 'warn', text: 'Anwesenheit Frei Anna: bitte prüfen', kind: 'team',
        conflict: { op: 'raised', sig: 'p1:ort', key: 'p1' } },
      // a 'user' / 'clock' row from somewhere else is not the poster's – no id, no stamp, no rule
      { id: 'e1', t: '18:19', at: at(19), icon: 'user', text: 'Bieri Luca im Magazin' },
      { id: 'snooze', t: '18:20', at: at(20), icon: 'clock', text: 'Wiedervorlage Pikett 18:30', reminder: { op: 'snoozed', id: 'r1', dueAt: at(30) } },
    ]
    const events = [...noise, ...kept]

    it('keeps the routine attendance, times, remarks and amounts off the default print', () => {
      const ids = journalRows(events, plans).map((r) => r.id)
      expect(ids.filter((id) => noise.some((e) => e.id === id))).toEqual([])
      expect(ids).toEqual(kept.map((e) => e.id))
    })

    it('prints every one of them in the detailed audit', () => {
      const ids = journalRows(events, plans, undefined, null, { includeBookkeeping: true }).map((r) => r.id)
      expect(ids).toEqual([...noise, ...kept].sort((a, b) => a.at!.localeCompare(b.at!)).map((e) => e.id))
    })

    it('still lists the poster’s Beilage among the Rapport photos', () => {
      expect(journalPhotos(events).map((p) => p.rowId)).toEqual(['qrAttach'])
    })
  })

  it('drops a prefix the Bereich column already says', () => {
    const e: TimelineEvent = {
      id: 'meta', t: '22:47', at: '2026-08-08T20:47:00.000Z', icon: 'clipboard',
      text: 'Rapportangaben: Einsatzleiter: Meier Anna',
    }
    const row = journalRows([e], plans)[0]
    expect(row.area).toBe('Rapport')
    expect(row.text).toBe('Einsatzleiter: Meier Anna')
  })

  // «where did it come from» is the least interesting thing about an Auftrag, and the
  // word was already sitting in the text as a «Auftrag · » prefix. Column and text swapped jobs.
  it('names the entry type in the Bereich column and drops it from the text', () => {
    const e: TimelineEvent = {
      id: 'a', t: '14:12', at: '2026-08-10T12:12:00.000Z', icon: 'type', kind: 'journal',
      text: 'Auftrag · Trupp 2 sichert das Treppenhaus', entryType: 'auftrag',
    }
    const row = journalRows([e], plans)[0]
    expect(row.area).toBe('Auftrag')
    expect(row.text).toBe('Trupp 2 sichert das Treppenhaus')
  })

  // ⚠️ A photo-only entry has NO body, so the composer returns the bare tag and the row's whole
  // text is the word «Sofortmassnahme» — which then printed once here and once in the Bereich
  // column, on the same line. The column keeps the word; the picture is the content.
  it('drops a bare entry-type tag, so the word does not print twice on one row', () => {
    const e: TimelineEvent = {
      id: 'p', t: '14:20', at: '2026-08-10T12:20:00.000Z', icon: 'photo', kind: 'photo',
      text: 'Sofortmassnahme', entryType: 'sofort', photoUrls: ['/api/media/1'],
    }
    const row = journalRows([e], plans)[0]
    expect(row.area).toBe('Sofortmassnahme')
    expect(row.text).toBe('')
  })

  it('prints an ordinary Info row as «Info» — the composer’s own word', () => {
    const e: TimelineEvent = {
      id: 'a', t: '14:12', at: '2026-08-10T12:12:00.000Z', icon: 'type', kind: 'journal',
      text: 'Kellerbrand bestätigt', entryType: 'info',
    }
    expect(journalRows([e], plans)[0].area).toBe('Info')
  })

  /* ⚠️ The crew-row cut is made HERE, off the row's own subject (04.09., Feldtest Manuel): only a
   * row the app filed under a Trupp prints the Gruppenführer alone. A journal row that merely
   * mentions the same people keeps every Funktion, on paper as on screen. */
  it('marks only the Gruppenführer on a row filed under a Trupp', () => {
    const vocab = [
      { name: 'Trupp Meier Anna', kind: 'trupp' as const, role: 'AS-GF' },
      { name: 'Müller Hans', kind: 'person' as const, role: 'AS' },
    ]
    const crewRow: TimelineEvent = {
      id: 'c', t: '14:12', at: '2026-09-04T12:12:00.000Z', icon: 'flag', kind: 'team',
      text: 'Trupp Meier Anna / Müller Hans: Eintritt', subjectId: 'tr1',
    }
    const other: TimelineEvent = { ...crewRow, id: 'o', subjectId: undefined, text: 'Müller Hans meldet Rauch' }
    const opts = { vocab, truppIds: new Set(['tr1']) }
    const rows = new Map(journalRows([crewRow, other], plans, undefined, null, opts).map((r) => [r.id, r]))
    expect(rows.get('c')?.markup).toBe('<b>Trupp Meier Anna</b> (GF) / <b>Müller Hans</b>: Eintritt')
    expect(rows.get('o')?.markup).toBe('<b>Müller Hans</b> (AS) meldet Rauch')
  })

  it('escapes quotes in the printed markup — the escaper also fills href="…" positions', () => {
    // a «"» left raw would end the href attribute and turn the rest of the row into markup;
    // the apostrophe travels as the numeric &#39; every parser takes
    const e: TimelineEvent = {
      id: 'q', t: '10:00', at: '2026-09-06T08:00:00.000Z', icon: 'type', kind: 'journal',
      text: 'Meldung "Wasser halt" an L\'EL, Details: www.vkf.ch/?a=1&b=2',
    }
    expect(journalRows([e], plans)[0].markup).toBe(
      'Meldung &quot;Wasser halt&quot; an L&#39;EL, Details: '
      + '<a href="https://www.vkf.ch/?a=1&amp;b=2"><u>www.vkf.ch/?a=1&amp;b=2</u></a>')
  })

  it('uses fallback date for legacy HH:MM rows', () => {
    // local dates on both sides: the row's «12:34» is a wall-clock time on the Einsatz's own
    // calendar day, so a UTC-midnight fixture failed west of Greenwich (tests-quality F6)
    const e: TimelineEvent = { id: 'a', t: '12:34', icon: 'type', text: 'Alt', kind: 'journal' }
    const day = new Date(2026, 5, 23).toISOString()
    const expected = new Date(2026, 5, 23, 12, 34).toISOString()
    expect(eventIso(e, day)).toBe(expected)
    expect(journalRows([e], plans, day)[0].iso).toBe(expected)
  })

  it('counts missing audio transcripts — sections written in the player count too', () => {
    const events: TimelineEvent[] = [
      { id: 'a', t: '09:00', icon: 'mic', text: 'Audio', kind: 'audio', audioUrl: '/a.wav' },
      { id: 'b', t: '09:01', icon: 'mic', text: 'Audio', kind: 'audio', audioUrl: '/b.wav', transcript: 'Text' },
      { id: 'c', t: '09:02', icon: 'mic', text: 'Audio', kind: 'audio', audioUrl: '/c.wav', transcriptSections: [{ id: 's1', at: 2, text: 'Wasser halt' }] },
    ]
    expect(missingTranscriptCount(events)).toBe(1)
  })

  it('prints transcript sections as offset-prefixed lines, with a joined fallback for old servers', () => {
    const e: TimelineEvent = {
      id: 'memo', t: '18:45', at: '2026-08-19T16:45:00.000Z', icon: 'mic', kind: 'audio',
      text: 'Audionotiz (8s)', audioUrl: '/api/media/m1',
      transcriptSections: [{ id: 's1', at: 1, text: 'Trupp 2 meldet Wasser halt' }, { id: 's2', at: 65, text: 'Rückzug eingeleitet' }],
    }
    const row = journalRows([e], plans)[0]
    expect(row.transcriptLines).toEqual(['0:01  Trupp 2 meldet Wasser halt', '1:05  Rückzug eingeleitet'])
    expect(row.transcript).toBe('Trupp 2 meldet Wasser halt · Rückzug eingeleitet')
  })
})

// ⚠️ The Verlauf's 26px disc is now the whole classification on screen (23.08.), so no glyph may
// mean two Bereiche any more — and the record is APPEND-ONLY, so the glyphs written before that
// have to keep classifying exactly as they did. Both halves are pinned here.
describe('journalArea · one glyph, one Bereich — without breaking the record', () => {
  const at = '2026-08-23T20:00:00.000Z'
  const ev = (over: Partial<TimelineEvent>): TimelineEvent =>
    ({ id: 'x', t: '22:00', at, icon: 'type', text: 'Zeile', ...over })

  it('reads the poster’s Beilage rows under both glyphs — the new one and the one in the record', () => {
    expect(journalArea(ev({ icon: 'attach', text: 'Beilage hinzugefügt' }), plans)).toBe('Rapport')
    expect(journalArea(ev({ icon: 'photo', text: 'Beilage hinzugefügt' }), plans)).toBe('Rapport')
  })

  // the collision the split removes: same glyph, two Bereiche, and on screen nothing else to
  // tell them apart. The composer's photo entry is «Info» and must stay so.
  it('keeps a composer photo entry «Info» — that is why the Beilage got its own glyph', () => {
    expect(journalArea(ev({ icon: 'photo', kind: 'photo', text: 'Foto' }), plans)).toBe('Info')
  })

  // the ↶ glyph is shared (Rückzug, Anwesenheit); the template says where it came from
  it('reads a milestone\'s correction row under «Checkliste», like the ☑ row it answers', () => {
    expect(journalArea(ev({ icon: 'check', kind: 'journal', text: '☑ Standort bestimmen' }), plans)).toBe('Checkliste')
    expect(journalArea(ev({ icon: 'undo', kind: 'journal', text: 'Meilenstein zurückgenommen: Standort bestimmen' }), plans)).toBe('Checkliste')
  })

  it('reads a snooze row as Pendenz under both glyphs, and a Zeiten row as Anwesenheit', () => {
    const snoozed = { op: 'snoozed', id: 'p1', dueAt: at } as const
    expect(journalArea(ev({ icon: 'bell', kind: 'reminder', reminder: snoozed }), plans)).toBe('Pendenz')
    // written before 23.08. — the `reminder` answers long before the icon rules are reached
    expect(journalArea(ev({ icon: 'clock', kind: 'reminder', reminder: snoozed }), plans)).toBe('Pendenz')
    // …and that is what leaves 'clock' free to mean only this, on the poster's Zeiten row
    expect(journalArea(ev({ icon: 'clock', text: 'Zeiten erfasst: Meier Anna' }), plans)).toBe('Anwesenheit')
  })

  // ⚠️ 03.09.: the last two lines of the Rapport read «Kroki Rapport abgeschlossen» and «Kroki
  // Einsatz abgeschlossen» — a Bereich that sends the reader to the map for an act performed in
  // the Rapport. Server rows carry neither `kind` nor `surface`, so they fell through the whole
  // chain; the `sys` id prefix is the one thing every one of them has, in every record already.
  it('⚠️ reads the rows the SERVER wrote about the incident itself as «System», never as Kroki', () => {
    const sys = (icon: string, text: string): TimelineEvent => ({ id: 'sysc401cdb8f94e', t: '', at, icon, text })
    expect(journalArea(sys('check', 'Rapport abgeschlossen'), plans)).toBe('System')
    expect(journalArea(sys('flag', 'Einsatz abgeschlossen'), plans)).toBe('System')
    expect(journalArea(sys('undo', 'Einsatz wiedereröffnet (Nachtrag)'), plans)).toBe('System')
    // the Divera-fed alarm/Fahrzeug rows come down the same pipe
    expect(journalArea(sys('truck', 'Gr. 2 alarmiert 05:50'), plans)).toBe('System')
    // …and a CLIENT row keeps classifying exactly as it did: no local id starts with 'sys'
    expect(journalArea(ev({ id: 'e1788409060031-04', icon: 'hex', kind: 'symbol', text: 'Symbol gesetzt' }), plans)).toBe('Kroki')
  })

  // ⚠️ 03.09.: «Anwesenheit Stich Markus: … – bitte prüfen» printed under «Kroki». The row wears
  // icon 'warn' on purpose (it IS a warning on the Verlauf's disc), and 'warn' maps to nothing —
  // so the whole chain fell through to the map. Both halves of the pair are pinned here.
  it('⚠️ files a sync divergence under «Anwesenheit», whatever glyph it wears', () => {
    const raised = ev({ id: 'ac1abc', icon: 'warn', text: 'Anwesenheit Stich Markus: Zeiten abweichend – bitte prüfen.',
      conflict: { op: 'raised', sig: 's1', key: 'p1', sides: [] } })
    expect(journalArea(raised, plans)).toBe('Anwesenheit')
    const resolved = ev({ id: 'acr1abc', icon: 'people', kind: 'team', text: 'Abweichung Stich Markus geprüft – …',
      conflict: { op: 'resolved', sig: 's1', key: 'p1', choice: 0 } })
    expect(journalArea(resolved, plans)).toBe('Anwesenheit')
    // …and the Atemschutz twin of the same warning (useIncidentSync · truppConflictRows) has no
    // payload to route it — it rides on kind:'team' and files under the Trupp board, not «Kroki»
    const trupp = ev({ id: 'tc1abc', icon: 'warn', kind: 'team', text: 'Trupp Fabich Mischa: … – bitte prüfen.' })
    expect(journalArea(trupp, plans)).toBe('Trupps')
  })
})

describe('journalDisc · what the Verlauf’s disc says a row is', () => {
  const at = '2026-08-23T20:00:00.000Z'

  // screen and paper disagree on ONE word, deliberately: the export is searched for «Kroki».
  it('names the map surface the way the screen names it', () => {
    const e: TimelineEvent = { id: 'l', t: '22:00', at, icon: 'hex', text: 'Symbol gesetzt', kind: 'symbol' }
    expect(journalArea(e, plans)).toBe('Kroki')
    expect(journalDisc(e, plans)).toEqual({ label: 'Karte', surface: 'map' })
  })

  it('tints a plan row green and leaves everything that is not a surface untinted', () => {
    const onPlan: TimelineEvent = { id: 'p', t: '22:01', at, icon: 'hex', text: 'Symbol gesetzt', kind: 'symbol', surface: 'plan', planId: 'm1' }
    expect(journalDisc(onPlan, plans)).toEqual({ label: 'Modul 1', surface: 'plan' })
    // ⚠️ THE bug the chip's tint had: an Atemschutz row is drawn on the map surface, and the
    // tint may not claim «Lage» while the word says «Atemschutz».
    const az: TimelineEvent = { id: 'a', t: '22:02', at, icon: 'radio', text: 'Funkkontakt Trupp 1', kind: 'team', surface: 'map' }
    expect(journalDisc(az, plans)).toEqual({ label: 'Trupps', surface: null })
    // …and a Pendenz written on the Plan is a Pendenz, not a Plan row
    const pnd: TimelineEvent = { id: 'r', t: '22:03', at, icon: 'type', text: 'Lüfter prüfen', kind: 'journal', surface: 'plan', planId: 'm1', reminder: { op: 'created', id: 'p1' } }
    expect(journalDisc(pnd, plans)).toEqual({ label: 'Pendenz', surface: null })
  })
})

describe('truppEquipmentLabels', () => {
  it('prints the localised label, in the station list’s order, and an unknown id as itself', () => {
    expect(truppEquipmentLabels(['wbk', 'retthaube', 'retthaube', 'kettensaege'])).toEqual(['Retthaube', 'WBK', 'kettensaege'])
    expect(truppEquipmentLabels(undefined)).toEqual([])
  })
})

describe('report proof and Atemschutz labels', () => {
  it('formats proof state', () => {
    expect(proofLabel({ intact: true, count: 2, checkedAt: 'now' })).toBe('Hash-Kette intakt')
    expect(proofLabel({ intact: null, checkedAt: 'now', offline: true })).toContain('offline')
  })

  it('uses rapport status wording', () => {
    const statuses: Trupp['status'][] = ['angemeldet', 'aktiv', 'rueckzug', 'ueberfaellig', 'raus']
    expect(statuses.map(truppStatusLabel)).toEqual(['Angemeldet', 'Im Einsatz', 'Rückzug', 'Überfällig', 'Draussen'])
    expect(readingKindLabel('entry')).toBe('Eintritt')
    expect(readingKindLabel('contact')).toBe('Kontakt')
    expect(readingKindLabel('pressure')).toBe('Druck')
    // a stand-down prints «Nicht eingesetzt», never «Austritt» (staging r2, N8)
    expect(readingKindLabel('exit', true)).toBe(appConfig.copy.atemschutz.statusNotDeployed)
    expect(readingKindLabel('exit')).toBe(appConfig.copy.atemschutz.readingKind.exit)
    // the two ends of an Atemschutznotfall print as themselves on the Atemschutz page (F1), and
    // the bar they carry is the last KNOWN value, never a reading
    expect([readingKindLabel('notfall'), readingKindLabel('notfallEnde')]).toEqual(['Notfall ausgelöst', 'Notfall beendet'])
    expect(readingBarIsMeasured('notfall')).toBe(false)
    expect(readingBarIsMeasured('notfallEnde')).toBe(false)
    /* ⚠️ …and the CARD's mini-log says the same words (04.09., Feldtest Manuel). It read
     * «Angemeldet · Eingerückt · Austritt» — one row in the button's language between two in the
     * record's. The buttons stay «Einrücken»/«Raus melden»: those are pressed by somebody
     * standing at the Tafel, the log is read by somebody who was not there. */
    const az = appConfig.copy.atemschutz.readingKind
    expect(az.entry).toBe(readingKindLabel('entry'))
    expect([az.registered, az.entry, az.exit]).toEqual(['Angemeldet', 'Eintritt', 'Austritt'])
  })

  it('never prints «Draussen» for a Trupp that was stood down without going in', () => {
    const t = (over: Partial<Trupp>): Trupp => ({
      id: 't1', name: 'Meier', entryPressureBar: 300, entryTime: '', lastContactTime: '',
      lowestBar: 300, status: 'raus', readings: [], ...over,
    })
    expect(truppStatusLabel(t({ exitTime: '2026-08-08T22:47:00Z' }))).toBe('Nicht eingesetzt')
    // one that really did come out keeps the word it earned
    expect(truppStatusLabel(t({ entryTime: '2026-08-08T22:20:00Z', exitTime: '2026-08-08T22:47:00Z' }))).toBe('Draussen')
  })

  // ⚠️ A Trupp taken off the Tafel still PRINTS (types · Trupp.removedAt) — and «aktiv» on paper
  // for a crew nobody brought back out is the one thing that page must never say.
  it('says a Trupp was taken off the board, whatever state it was left in', () => {
    const t = (over: Partial<Trupp>): Trupp => ({
      id: 't1', name: 'Meier', entryPressureBar: 300, entryTime: '2026-08-08T22:20:00Z',
      lastContactTime: '2026-08-08T22:30:00Z', lowestBar: 260, status: 'aktiv', readings: [], ...over,
    })
    expect(truppStatusLabel(t({ removedAt: '2026-08-08T22:50:00Z' }))).toBe('Entfernt')
    expect(truppStatusLabel(t({}))).toBe('Im Einsatz')
  })
})

describe('server-PDF payload extras', () => {
  it('formats Gerettete and Rückmeldung ELZ, and stays empty when unset', () => {
    const extras = metaExtrasForPdf({
      gerettete: { personen: 2, tiere: 1 },
      rueckmeldungElz: { name: 'Muster Hans', at: '2026-07-18T17:15:00' },
    })
    expect(extras.gerettete).toBe('2 Personen · 1 Tier')
    // the count picks its noun: 1 stays singular, everything else plural
    expect(metaExtrasForPdf({ gerettete: { personen: 1 } }).gerettete).toBe('1 Person')
    expect(extras.rueckmeldungElz).toBe('Muster Hans · 17:15')
    const empty = metaExtrasForPdf({})
    expect(empty.gerettete).toBeUndefined()
    expect(empty.rueckmeldungElz).toBeUndefined()
  })

  // 31.07.2026: a fully automatic alarm (both groups and both vehicles delivered by the
  // milestone integration) printed a rapport with NO Alarm-/Ausrückzeiten at all — the old
  // rule dropped the whole section as soon as anything had been recorded digitally. The
  // grid must always print: recorded values as times, the rest as stubs for the pen.
  it('prints the Zeiten grid whether or not the times were recorded digitally', () => {
    // Timezone-naive stamps on purpose: they parse as LOCAL time, so the expected clocks
    // hold on a CEST laptop and a UTC CI runner alike (same trick as the ELZ test above).
    const recorded = metaExtrasForPdf({
      gruppen: [
        { id: 'g1', alarmedAt: '2026-07-31T12:39:40' },
        { id: 'tgp', alarmedAt: '2026-07-31T12:40:48' },
      ],
      fahrzeuge: [
        { id: 'tlf', ausgerueckt: '2026-07-31T12:43:46', vorOrt: '2026-07-31T12:44:03' },
        // Pio was alarmed but its Ausrückzeit never arrived — a stub, not a missing row.
        { id: 'pio', vorOrt: '2026-07-31T12:46:29' },
      ],
    })
    expect(recorded.zeiten).toEqual([
      ['Gr. 1 (Rot)', '12:39'],
      ['Gr. 9', '12:40'],
      ['TLF', '12:43'],
      ['Pio', ''],
    ])

    // Nothing recorded: the same rows, all stubs — the paper is then the capture medium.
    expect(metaExtrasForPdf({}).zeiten).toEqual([
      ['Gr. 1 (Rot)', ''], ['Gr. 9', ''], ['TLF', ''], ['Pio', ''],
    ])
  })

  // D2-a (24.09.2026): the shuttle trips are not Verlauf rows, so the paper is where they are
  // counted — «3 Fahrten» beside a vehicle the server's GPS saw on scene more than once.
  it('prints «n Fahrten» beside a vehicle that was on scene more than once', () => {
    const out = metaExtrasForPdf({
      fahrzeuge: [
        { id: 'tlf', ausgerueckt: '2026-07-31T12:43:46', gps: { zone: 'scene', fahrten: 1 } },
        { id: 'pio', gps: { zone: 'away', fahrten: 3 } },
      ],
    })
    expect(out.zeiten.slice(2)).toEqual([['TLF', '12:43'], ['Pio', '3 Fahrten']])
    const both = metaExtrasForPdf({ fahrzeuge: [{ id: 'tlf', ausgerueckt: '2026-07-31T12:43:46', gps: { zone: 'away', fahrten: 2 } }] })
    expect(both.zeiten.find(([l]) => l === 'TLF')?.[1]).toBe('12:43 · 2 Fahrten')
  })

  it('builds the Material worksheet: full catalogue with stubs, recorded amounts filled', () => {
    const catalogue = [
      { id: 'oel', label: 'Ölbinder', unit: 'Sack' },
      { id: 'sand', label: 'Sandsäcke' },
    ]
    const mittel: MittelEntry[] = [
      { id: 'm1', materialId: 'oel', label: 'Ölbinder', unit: 'Sack', menge: 3, at: '2026-07-14T10:00:00Z', sourceLabel: 'TLF' },
      { id: 'm2', label: 'Spezialschaum', unit: 'l', menge: 20, at: '2026-07-14T10:05:00Z' },
    ]
    const { mittelForm } = mittelFormForPdf(mittel, catalogue)
    expect(mittelForm).toEqual([
      { label: 'Ölbinder', menge: '3', unit: 'Sack' },
      // a catalogue entry with no unit of its own is counted in «Stk.» — WITH the dot, the
      // one spelling (appConfig.mittel.defaultUnit); five call sites used to disagree about it
      { label: 'Sandsäcke', menge: undefined, unit: 'Stk.' },
      // the litre prints as «L»: a lowercase l beside «20» on the sheet reads as «20 1»
      { label: 'Spezialschaum', menge: '20', unit: 'L' },
    ])
    // blank form: the whole catalogue as stubs, nothing dropped
    expect(mittelFormForPdf([], catalogue).mittelForm.every((r) => r.menge === undefined)).toBe(true)
  })
})

describe('operational extent', () => {
  it('excludes live GPS vehicles unless requested; a circle contributes only its centre', () => {
    const entities: Entity[] = [
      { id: 's', kind: 'symbol', layer: 'taktisch', coord: [7.1, 47.1], symbol: 'VKF X' },
      { id: 'v', kind: 'symbol', layer: 'fahrzeuge', coord: [8, 48], symbol: 'VKF Fahrzeug', live: true },
    ]
    const drawings: Drawing[] = [{ id: 'c', kind: 'circle', coords: [[7.2, 47.2]], color: '#f00', radiusM: 100 }]
    expect(operationalExtentPoints([7, 47], entities, drawings, false).some(([lng]) => lng === 8)).toBe(false)
    expect(operationalExtentPoints([7, 47], entities, drawings, true).some(([lng]) => lng === 8)).toBe(true)
    // ⚠️ the Absperrkreis's RADIUS no longer widens the frame (19.08.): the biggest, least
    // informative object was dictating the scale and shrank the action to a fleck. The ring
    // may clip — its radius is in the legend either way.
    expect(operationalExtentPoints([7, 47], entities, drawings, false)).toEqual([[7.1, 47.1], [7.2, 47.2]])
  })

  it('frames the PLACED content — the incident pin only anchors an empty scene', () => {
    const entities: Entity[] = [{ id: 's', kind: 'symbol', layer: 'taktisch', coord: [7.1, 47.1], symbol: 'VKF X' }]
    // far-away alarm pin must NOT widen the frame when content exists
    expect(operationalExtentPoints([6, 46], entities, [], false)).toEqual([[7.1, 47.1]])
    // nothing placed → the pin is the frame
    expect(operationalExtentPoints([6, 46], [], [], false)).toEqual([[6, 46]])
  })
})

describe('einsatzleiterFromScene (Rapport pre-fill)', () => {
  const sym = (id: string, symbol: string, extra: Partial<Entity> = {}): Entity =>
    ({ id, kind: 'symbol', layer: 'taktisch', coord: [7, 47], symbol, ...extra })

  it('reads the name off the Einsatzleiter glyph, its label as fallback', () => {
    expect(einsatzleiterFromScene([sym('a', 'VKF Einsatzleiter', { fields: { Name: 'Céline Widmer' } })])).toBe('Céline Widmer')
    expect(einsatzleiterFromScene([sym('a', 'VKF Einsatzleiter', { label: 'Hptm Meier' })])).toBe('Hptm Meier')
  })

  it('falls back to an Offizier with EL-Funktion, then to an «Einsatzleiter» field', () => {
    expect(einsatzleiterFromScene([sym('o', 'FW Offizier', { fields: { Funktion: 'Einsatzleiter', Name: 'Peter Schmid' } })])).toBe('Peter Schmid')
    // a KP Front placed before 14.09. carried the EL as a hand-typed «Einsatzleiter» field
    expect(einsatzleiterFromScene([sym('k', 'VKF KP Front', { fields: { Einsatzleiter: 'Hptm Meier' } })])).toBe('Hptm Meier')
  })

  // The KP Front carries the EL/Stv. pair since 14.09. — its Name is the Einsatzleiter, read
  // right after the EL glyph and before the Offizier. Its label is «KP Front», never a person.
  it('reads the KP Front Name after the EL glyph, never its label', () => {
    expect(einsatzleiterFromScene([sym('k', 'VKF KP Front', { fields: { Name: 'Céline Widmer', 'Stv.': 'X' } })])).toBe('Céline Widmer')
    expect(einsatzleiterFromScene([sym('k', 'VKF KP Front', { label: 'KP Front' })])).toBeUndefined()
    expect(einsatzleiterFromScene([
      sym('o', 'FW Offizier', { fields: { Funktion: 'Einsatzleiter', Name: 'Peter Schmid' } }),
      sym('k', 'VKF KP Front', { fields: { Name: 'Céline Widmer' } }),
    ])).toBe('Céline Widmer')
  })

  it('prefers the EL glyph over the other two, and stays undefined without a person', () => {
    const scene = [
      sym('k', 'VKF KP Front', { fields: { Einsatzleiter: 'Falsch' } }),
      sym('a', 'VKF Einsatzleiter', { fields: { Name: 'Richtig', 'Stv.': 'Nebenrolle' } }),
    ]
    expect(einsatzleiterFromScene(scene)).toBe('Richtig')
    // an empty glyph names nobody — the field stays blank rather than guessing
    expect(einsatzleiterFromScene([sym('a', 'VKF Einsatzleiter', { fields: { Name: '  ' } })])).toBeUndefined()
    expect(einsatzleiterFromScene([])).toBeUndefined()
    expect(einsatzleiterFromScene()).toBeUndefined()
  })
})

describe('truppAuftragLabel (Auftrag on the Atemschutz sheet)', () => {
  it('resolves the stored id to its display label', () => {
    expect(truppAuftragLabel('loeschen')).toBe('Löschen')
    expect(truppAuftragLabel('retten')).toBe('Retten')
  })

  // ⚠️ THE regression this file exists to hold since the Auftrag list split in two (03.09.):
  // the resolver reads one flat label map over BOTH lists, so an id from either one renders its
  // word — on the board, on the card and on the sheet — whichever kind the Trupp turned out to
  // be. Miss one and a Trupp that already carries the other list's id shows a blank chip, on a
  // record that is legally what happened.
  it('resolves every id in BOTH Auftrag lists, not just the Atemschutz one', () => {
    for (const a of allAuftragTypes) expect(truppAuftragLabel(a.id)).toBe(a.label)
    expect(allAuftragTypes.map((a) => a.id)).toContain('verkehr')
  })

  it('spells an unknown id instead of printing it raw — «loeschen», not «loeschen»', () => {
    // a Trupp from an older workspace, or a station that renamed its Auftrag types
    expect(truppAuftragLabel('loeschangriff')).toBe('Löschangriff')
    expect(truppAuftragLabel('geraetetraeger')).toBe('Gerätetraeger')
  })

  it('stays undefined without an Auftrag', () => {
    expect(truppAuftragLabel()).toBeUndefined()
    expect(truppAuftragLabel('')).toBeUndefined()
  })
})

describe('spanAwareClock (one midnight rule for the whole sheet)', () => {
  const oneDay = { alarmedAt: '2026-06-23T08:00:00', endedAt: '2026-06-23T11:00:00' }
  const overnight = { alarmedAt: '2026-06-23T23:50:00', endedAt: '2026-06-24T02:30:00' }

  it('stays on bare clocks for an ordinary Einsatz', () => {
    expect(spanAwareClock(oneDay)('2026-06-23T08:23:00')).toBe('08:23')
  })

  it('carries the date once the Einsatz runs past midnight', () => {
    // «23:50 → 00:15» is 25 minutes or 23 hours depending on a date that was nowhere on the paper
    expect(spanAwareClock(overnight)('2026-06-23T23:50:00')).toBe('23.06. 23:50')
    expect(spanAwareClock(overnight)('2026-06-24T00:15:00')).toBe('24.06. 00:15')
  })

  it('is undefined for nothing, and bare when the bounds are unknown', () => {
    expect(spanAwareClock(overnight)()).toBeUndefined()
    expect(spanAwareClock(overnight)('nonsense')).toBeUndefined()
    expect(spanAwareClock()('2026-06-23T08:23:00')).toBe('08:23')
  })
})

describe('metaExtrasForPdf follows the same rule as the roster above it', () => {
  const meta = {
    rueckmeldungElz: { name: 'Widmer Céline', at: '2026-06-24T00:15:00' },
    gruppen: [{ id: 'g1', alarmedAt: '2026-06-23T23:50:00' }],
    fahrzeuge: [{ id: 'tlf', ausgerueckt: '2026-06-24T00:05:00' }],
  } as unknown as Parameters<typeof metaExtrasForPdf>[0]

  it('dates the Zeiten grid and the Rückmeldung on an overnight Einsatz', () => {
    const out = metaExtrasForPdf(meta, { alarmedAt: '2026-06-23T23:50:00', endedAt: '2026-06-24T02:30:00' })
    expect(out.rueckmeldungElz).toBe('Widmer Céline · 24.06. 00:15')
    expect(out.zeiten.find(([label]) => label.startsWith('Gr. 1'))?.[1]).toBe('23.06. 23:50')
    expect(out.zeiten.find(([label]) => label === 'TLF')?.[1]).toBe('24.06. 00:05')
  })

  it('leaves an ordinary one-day sheet as narrow as it was', () => {
    const out = metaExtrasForPdf(meta, { alarmedAt: '2026-06-23T08:00:00', endedAt: '2026-06-23T11:00:00' })
    expect(out.rueckmeldungElz).toBe('Widmer Céline · 00:15')
  })
})

describe('changedReportMetaFields (what the Verlauf row says)', () => {
  const base = { einsatzleiter: 'Widmer Céline', remarks: '' } as Parameters<typeof changedReportMetaFields>[0]

  it('quotes a short field rather than naming it in the abstract', () => {
    // «Rapportangaben geändert: Einsatzleiter» said that something happened to something
    const out = changedReportMetaFields(base, { ...base, einsatzleiter: 'Meier Hans' })
    expect(out).toEqual(['Einsatzleiter «Meier Hans»'])
  })

  it('says what happened to free text, never what it now says', () => {
    // the Verlauf is not a second copy of the rapport
    expect(changedReportMetaFields(base, { ...base, remarks: 'Zugang Hinterhof' })).toEqual(['Bemerkungen geschrieben'])
    const written = { ...base, remarks: 'Zugang Hinterhof' }
    expect(changedReportMetaFields(written, { ...written, remarks: 'Zugang Hof' })).toEqual(['Bemerkungen überarbeitet'])
    expect(changedReportMetaFields(written, { ...written, remarks: '' })).toEqual(['Bemerkungen entfernt'])
  })

  it('reports a cleared short field as cleared, not as an empty quote', () => {
    expect(changedReportMetaFields(base, { ...base, einsatzleiter: '' })).toEqual(['Einsatzleiter entfernt'])
  })

  it('the handover names its receiver, phone and time, and only says that its text was written', () => {
    const handed = { ...base, uebergabeAn: 'Verwaltung Musterdorf AG', uebergabeTelefon: '061 555 01 42', uebergabeAt: '2026-12-24T01:40:00Z', uebergabeZustand: 'Dach nicht betreten.' }
    const out = changedReportMetaFields(base, handed)
    expect(out).toContain('Übergeben an «Verwaltung Musterdorf AG»')
    expect(out).toContain('Telefon Empfänger «061 555 01 42»')
    expect(out.find((l) => l.startsWith('Zeit der Übergabe «'))).toMatch(/24\.12\.2026/)
    expect(out).toContain('Zustand und offene Gefahren geschrieben')
    expect(out).toHaveLength(4)
    expect(changedReportMetaFields(handed, { ...handed, uebergabeZustand: 'Dach gesperrt.' })).toEqual(['Zustand und offene Gefahren überarbeitet'])
    expect(changedReportMetaFields(handed, { ...handed, uebergabeAn: '' })).toEqual(['Übergeben an entfernt'])
  })

  it('stays silent when nothing worth a line moved', () => {
    expect(changedReportMetaFields(base, { ...base })).toEqual([])
    // bookkeeping about the rapport itself is not a statement about the Einsatz
    expect(changedReportMetaFields(base, { ...base, erfasser: 'FU' })).toEqual([])
  })

  // The six structured fields used to write nothing but their own name, so three taps on the
  // Partnerliste printed three identical «Partnerorganisationen» rows — a log that reads as a bug.
  it('names the Partnerorganisation that arrived, so consecutive rows are three statements', () => {
    const one = { ...base, partnerContacts: [{ org: 'Polizei' }] }
    expect(changedReportMetaFields(base, one)).toEqual(['Partnerorganisation Polizei ergänzt'])
    const two = { ...base, partnerContacts: [{ org: 'Polizei' }, { org: 'Sanität' }] }
    expect(changedReportMetaFields(one, two)).toEqual(['Partnerorganisation Sanität ergänzt'])
    expect(changedReportMetaFields(two, one)).toEqual(['Partnerorganisation Sanität entfernt'])
  })

  it('does not report the blank rows the Partner block always keeps ready', () => {
    expect(changedReportMetaFields(base, { ...base, partnerContacts: [{ org: '' }, { org: '' }] })).toEqual([])
  })

  it('carries the Partner remark — the reason the block exists', () => {
    const on = { ...base, partnerContacts: [{ org: 'Polizei' }] }
    expect(changedReportMetaFields(on, { ...base, partnerContacts: [{ org: 'Polizei', note: 'Wm. Keller, Verkehr' }] }))
      .toEqual(['Partnerorganisation Polizei – Bemerkung: Wm. Keller, Verkehr'])
  })

  it('says who reported back to the ELZ and when — the row the 10.08. test found empty', () => {
    const out = changedReportMetaFields(base, { ...base, rueckmeldungElz: { name: 'Widmer Céline', at: '2026-08-10T12:17:00Z' } })
    expect(out[0]).toContain('Rückmeldung ELZ durch Widmer Céline um ')
    expect(changedReportMetaFields(base, { ...base, rueckmeldungElz: { name: 'Widmer Céline' } }))
      .toEqual(['Rückmeldung ELZ durch Widmer Céline'])
  })

  it('counts the Gerettete instead of naming the field', () => {
    expect(changedReportMetaFields(base, { ...base, gerettete: { personen: 2, tiere: 1 } }))
      .toEqual(['Gerettete: 2 Personen · 1 Tier'])
  })

  it('distinguishes confirming «keine Mittel» from taking it back', () => {
    const on = { ...base, mittelConfirmedNone: true }
    expect(changedReportMetaFields(base, on)).toEqual(['Material: «keine verwendet» bestätigt'])
    expect(changedReportMetaFields(on, { ...base, mittelConfirmedNone: false })).toEqual(['Material: «keine verwendet» widerrufen'])
  })

  it('names the vehicle AND which of its three clocks moved', () => {
    const out = changedReportMetaFields(base, { ...base, fahrzeuge: [{ id: 'tlf', ausgerueckt: '2026-08-10T12:05:00Z' }] })
    expect(out).toHaveLength(1)
    expect(out[0]).toContain('ausgerückt')
    expect(out[0]).toContain('TLF') // the configured label, never the raw id
  })

  // clearing a row's last time drops the row (lib/alarmzeiten) – that clear still writes its line
  it('names a cleared Gruppe or Fahrzeug time whose row the clear dropped', () => {
    const set = { ...base, gruppen: [{ id: 'g1', alarmedAt: '2026-08-10T12:00:00Z' }], fahrzeuge: [{ id: 'tlf', ausgerueckt: '2026-08-10T12:05:00Z' }] }
    expect(changedReportMetaLines(set, { ...set, gruppen: undefined }).statements).toEqual(['Alarmzeit Gr. 1 entfernt'])
    expect(changedReportMetaLines(set, { ...set, fahrzeuge: [] }).statements).toEqual(['TLF: Zeit entfernt'])
  })

  it('never prints a raw field identifier on the signed rapport', () => {
    // `startedAt` has no human name; a row reading «startedAt» is worse than no row
    expect(changedReportMetaFields(base, { ...base, startedAt: '2026-08-10T12:00:00Z' })).toEqual([])
  })
})

// The Rapport's «Aufträge / Pendenzen» section. Unlike the block in the Verlauf, this prints the
// CLOSED ones too — paper is a record, and a section showing only the leftovers would say what
// went wrong and nothing about what was ordered and done.
describe('report Pendenzen rows', () => {
  // exactly the shape addJournal writes: the lifecycle event rides on the ENTRY's own row
  const entry = (id: string, at: string, text: string, r: TimelineEvent['reminder']): TimelineEvent =>
    ({ id, t: at.slice(11, 16), at, icon: 'type', text, kind: 'journal', surface: 'map', reminder: r })

  const events: TimelineEvent[] = [
    entry('n2', '2026-08-16T20:59:00.000Z', 'ooooke', { op: 'note', id: 'p2' }),
    entry('d1', '2026-08-16T20:59:30.000Z', 'erledigt', { op: 'done', id: 'p1' }),
    entry('n1', '2026-08-16T20:59:10.000Z', 'Fahrzeug unterwegs', { op: 'note', id: 'p1' }),
    entry('e2', '2026-08-16T20:58:30.000Z', 'Auftrag · Patient an Sanität übergeben',
      { op: 'created', id: 'p2', text: 'Patient an Sanität übergeben', assignee: 'Sanität' }),
    entry('e1', '2026-08-16T20:58:00.000Z', 'Testpendenz 1',
      { op: 'created', id: 'p1', text: 'Testpendenz 1', urgent: true }),
  ]

  it('lists both the closed and the still-open item, oldest first', () => {
    const rows = pendenzRows(events)
    expect(rows.map((r) => r.text)).toEqual(['Testpendenz 1', 'Patient an Sanität übergeben'])
    expect(rows[0].erledigt).toBeTruthy()
    expect(rows[1].erledigt).toBeUndefined() // prints «offen»
  })

  it('prints the bare text, not the row with its «Auftrag · » tag', () => {
    expect(pendenzRows(events)[1].text).toBe('Patient an Sanität übergeben')
  })

  // «Rückgängig» on the erledigt toast appends `reopened` — open again on paper, until a LATER
  // done row closes it with that row's time
  it('prints a reopened item as open, and a re-closed one with the later time', () => {
    const reopened = [entry('o1', '2026-08-16T21:00:00.000Z', 'wieder offen', { op: 'reopened', id: 'p1' }), ...events]
    expect(pendenzRows(reopened)[0].erledigt).toBeUndefined()
    const closedAgain = [entry('d2', '2026-08-16T21:05:00.000Z', 'erledigt', { op: 'done', id: 'p1' }), ...reopened]
    expect(pendenzRows(closedAgain)[0].erledigt).toMatch(/:05$/)
  })

  // ENT.4 (17.11.2026): a withdrawn «wieder in …» was never raised – no «Erledigt» on paper
  it('prints no row for a withdrawn re-raise', () => {
    const again = [
      entry('w1', '2026-08-16T21:01:00.000Z', 'Wiedervorlage zurückgenommen', { op: 'done', id: 'p3', withdrawn: true }),
      entry('a1', '2026-08-16T21:00:30.000Z', 'Erinnerung gesetzt', { op: 'created', id: 'p3', text: 'Testpendenz 1', again: 'p1', dueAt: '2026-08-16T21:30:00.000Z' }),
      ...events,
    ]
    expect(pendenzRows(again).map((r) => r.text)).toEqual(['Testpendenz 1', 'Patient an Sanität übergeben'])
  })

  it('carries urgency, the assignee and every Meldung', () => {
    const [first, second] = pendenzRows(events)
    expect(first.urgent).toBe(true)
    expect(first.notes.map((n) => n.text)).toEqual(['Fahrzeug unterwegs'])
    expect(second.assignee).toBe('Sanität')
    expect(second.notes.map((n) => n.text)).toEqual(['ooooke'])
  })

  it('prints the Erinnerung, and a Meldung that reschedules moves it (same rule as the block)', () => {
    const timed: TimelineEvent[] = [
      // timezone-less stamps like the rest of this file, so the expected clock reads literally
      entry('n1', '2026-08-16T21:05:00.000Z', 'Werkhof meldet 20 Minuten',
        { op: 'note', id: 'p1', dueAt: '2026-08-16T21:25:00' }),
      entry('e1', '2026-08-16T21:00:00.000Z', 'Absperrmaterial',
        { op: 'created', id: 'p1', text: 'Absperrmaterial', dueAt: '2026-08-16T21:15:00' }),
      entry('e2', '2026-08-16T21:01:00.000Z', 'ohne Uhrzeit', { op: 'created', id: 'p2', text: 'ohne Uhrzeit' }),
    ]
    const [first, second] = pendenzRows(timed)
    expect(first.faellig).toBe('21:25') // moved by the Meldung, not the 21:15 it was raised with
    expect(second.faellig).toBeUndefined() // untimed item prints none
  })

  // the text «00:10» sorted above «23:50», and no row said which day it was on
  it('orders by the instant past midnight and dates every clock like the rest of the sheet', () => {
    const night: TimelineEvent[] = [
      entry('d1', '2026-08-17T00:20:00', 'erledigt', { op: 'done', id: 'p1' }),
      entry('e2', '2026-08-17T00:10:00', 'Strasse sperren', { op: 'created', id: 'p2', text: 'Strasse sperren', dueAt: '2026-08-17T00:40:00' }),
      entry('e1', '2026-08-16T23:50:00', 'Werkhof aufbieten', { op: 'created', id: 'p1', text: 'Werkhof aufbieten' }),
    ]
    const rows = pendenzRows(night, { alarmedAt: '2026-08-16T23:40:00', endedAt: '2026-08-17T01:30:00' })
    expect(rows.map((r) => [r.text, r.erteilt])).toEqual([
      ['Werkhof aufbieten', '16.08. 23:50'],
      ['Strasse sperren', '17.08. 00:10'],
    ])
    expect(rows[0].erledigt).toBe('17.08. 00:20')
    expect(rows[1].faellig).toBe('17.08. 00:40')
  })

  it('keeps an old clock-only row in its slot, with no invented day', () => {
    const legacy = { id: 'e0', t: '23:55', icon: 'type', text: 'alt', kind: 'journal', surface: 'map', reminder: { op: 'created', id: 'p0', text: 'alt' } } satisfies TimelineEvent
    // newest first, as the Verlauf holds it: the record reads alt · spät · früh
    const mixed = [
      entry('e1', '2026-08-16T23:50:00', 'früh', { op: 'created', id: 'p1', text: 'früh' }),
      entry('e2', '2026-08-17T00:10:00', 'spät', { op: 'created', id: 'p2', text: 'spät' }),
      legacy,
    ]
    const rows = pendenzRows(mixed, { alarmedAt: '2026-08-16T23:40:00', endedAt: '2026-08-17T01:30:00' })
    expect(rows.map((r) => [r.text, r.erteilt])).toEqual([
      ['alt', '23:55'], ['früh', '16.08. 23:50'], ['spät', '17.08. 00:10'],
    ])
  })
})

// ⚠️ `contact` and `rueckzug` rows store the LAST reported value, not one taken at that moment —
// on the board that is context, in a signed document's pressure column it is a measurement that
// never happened.
describe('readingBarIsMeasured (which pressures the Rapport may print)', () => {
  it('prints a reading somebody actually took', () => {
    expect(readingBarIsMeasured('entry')).toBe(true)
    expect(readingBarIsMeasured('pressure')).toBe(true)
  })

  it('stays silent where the value was carried over', () => {
    expect(readingBarIsMeasured('contact')).toBe(false)
    expect(readingBarIsMeasured('rueckzug')).toBe(false)
    // the Überwachung ending is the same shape — nobody read a gauge for it
    expect(readingBarIsMeasured('paOff')).toBe(false)
    // …but the cylinder that was just opened carries its Eingangsdruck
    expect(readingBarIsMeasured('paOn')).toBe(true)
  })

  /* ⚠️ Zero is not a pressure. A Trupp registered without Atemschutz carries 0 on every row of its
   * log, and those rows survive it being upgraded later (types · TruppReading `paOn`) — which puts
   * them on the Atemschutz page of the Rapport, where «Eingerückt 0 bar» reads as an empty
   * cylinder: the one number on that sheet nobody may misread. */
  it('prints no bar for a row written before the Trupp had a cylinder', () => {
    expect(readingBarShown({ kind: 'entry', bar: 0 })).toBe(false)
    expect(readingBarShown({ kind: 'entry', bar: 300 })).toBe(true)
    expect(readingBarShown({ kind: 'contact', bar: 300 })).toBe(false)
  })

  /* 24.09.2026 (Übung 23.09.): «Raus melden» asks the Restdruck. An Austritt normally only carries
   * the last value forward and prints none — one that was ASKED carries a gauge reading and must. */
  it('prints the bar of an Austritt whose Restdruck was asked, and only that one', () => {
    expect(readingBarShown({ kind: 'exit', bar: 180, measured: true })).toBe(true)
    expect(readingBarShown({ kind: 'exit', bar: 180 })).toBe(false)
  })
})

// ⚠️ Field report 02.09.: a Trupp went in at 13:44, came out at 15:03, was re-registered and went
// in again at 15:16. The Detailprotokoll's header printed the LAST pair alone, over a table whose
// first row said 13:44 — the two halves of one block contradicting each other on a safety document.
/* ── The crew per cycle, and what changed about it (12.09., docs/trupp-naming.md §5) ──────── */
describe('truppCrewHistory (the crew the Atemschutz page prints)', () => {
  const T = (m: number) => `2026-09-12T14:${String(m).padStart(2, '0')}:00.000Z`
  const crew = (t: string, name: string, members: string[] = []): TruppReading => ({ t, bar: 300, kind: 'crew', crew: { name, members } })
  const r = (t: string, kind: TruppReading['kind']): TruppReading => ({ t, bar: 300, kind })
  const trupp = (id: string, no: number, readings: TruppReading[], over: Partial<Trupp> = {}): Trupp => ({
    id, no, name: 'X', entryPressureBar: 300, entryTime: '', lastContactTime: '', status: 'aktiv', readings, ...over,
  })

  it('names the leader at registration and the crew that went in on each cycle', () => {
    const t = trupp('t1', 1, [
      r(T(0), 'registered'), crew(T(0), 'Meier Anna', ['Dürring Jan']),
      r(T(5), 'entry'), r(T(30), 'exit'),
      crew(T(31), 'Keller Andreas', ['Dürring Jan']), // handover between the cycles
      r(T(35), 'entry'), r(T(50), 'exit'),
    ], { name: 'Keller Andreas', members: ['Dürring Jan'] })
    expect(truppCrewHistory(t)).toEqual({
      leader: 'Meier Anna',
      cycles: [
        { entry: T(5), exit: T(30), crew: ['Meier Anna', 'Dürring Jan'], changes: [] },
        { entry: T(35), exit: T(50), crew: ['Keller Andreas', 'Dürring Jan'],
          changes: [{ t: T(31), text: 'Gruppenführer Meier Anna → Keller Andreas' }] },
      ],
    })
  })

  it('follows a transfer to the Trupp that took the person, and traces an arrival back', () => {
    const giving = trupp('t1', 1, [
      crew(T(0), 'Meier Anna', ['Dürring Jan']), r(T(5), 'entry'), r(T(20), 'exit'),
      crew(T(40), 'Meier Anna'), // Dürring Jan taken out at 14:40
    ])
    const taking = trupp('t2', 2, [
      crew(T(41), 'Frei Nina', ['Dürring Jan']), r(T(42), 'entry'),
    ])
    expect(truppCrewHistory(giving, [giving, taking]).cycles[0].changes)
      .toEqual([{ t: T(40), text: 'Dürring Jan → Trupp 2' }])
    expect(truppCrewHistory(taking, [giving, taking]).cycles[0].changes)
      .toEqual([{ t: T(41), text: 'Dürring Jan von Trupp 1' }])
  })

  it('says only «left» / «joined» when no other log explains the move', () => {
    const t = trupp('t1', 1, [
      crew(T(0), 'Meier Anna', ['Dürring Jan']), r(T(5), 'entry'),
      crew(T(10), 'Meier Anna', ['Frei Nina']),
    ])
    expect(truppCrewHistory(t).cycles[0].changes.map((c) => c.text))
      .toEqual(['Dürring Jan aus dem Trupp genommen', 'Frei Nina dazugekommen'])
  })

  it('falls back to the card for a record with no crew rows — all an older Trupp ever knew', () => {
    const t = trupp('t1', 1, [r(T(5), 'entry')], { name: 'Meier Anna', members: ['Dürring Jan'] })
    expect(truppCrewHistory(t)).toEqual({
      leader: 'Meier Anna',
      cycles: [{ entry: T(5), exit: undefined, crew: ['Meier Anna', 'Dürring Jan'], changes: [] }],
    })
  })

  it('has no cycle for a Trupp that never went in, and so nowhere for a change to print', () => {
    const t = trupp('t1', 1, [r(T(0), 'registered'), crew(T(0), 'Meier Anna'), crew(T(3), 'Frei Nina')])
    expect(truppCrewHistory(t)).toEqual({ leader: 'Meier Anna', cycles: [] })
  })
})

describe('truppRunTimes (the Eintritt/Austritt the header prints)', () => {
  const r = (t: string, kind: TruppReading['kind']): TruppReading => ({ t, bar: 300, kind })

  it('lists EVERY cycle the log recorded, in the order it happened', () => {
    const readings = [
      r('13:44', 'entry'), r('13:50', 'pressure'), r('15:03', 'rueckzug'), r('15:03', 'exit'),
      r('15:03', 'registered'), r('15:16', 'entry'), r('15:22', 'exit'),
    ]
    expect(truppRunTimes(readings, { entryTime: '15:16', exitTime: '15:22' }))
      .toEqual({ entries: ['13:44', '15:16'], exits: ['15:03', '15:22'], registered: ['15:03'] })
  })

  // The log is the record; the card's two scalars are live state the merge may re-resolve from
  // one side, so the header must never take an Austritt the table below it cannot show.
  it('ignores an exitTime the log does not carry', () => {
    expect(truppRunTimes([r('15:16', 'entry'), r('15:27', 'exit')], { entryTime: '15:16', exitTime: '15:22' }))
      .toEqual({ entries: ['15:16'], exits: ['15:27'], registered: [] })
  })

  it('leaves the Austritt empty while the crew is still in', () => {
    expect(truppRunTimes([r('15:16', 'entry')], { entryTime: '15:16' }))
      .toEqual({ entries: ['15:16'], exits: [], registered: [] })
  })

  // …per side, so a Trupp exited before `exit` rows existed (19.08.) still prints its Austritt
  it('falls back to the card for a record written before the log carried that row', () => {
    // stored stamps are ISO (the pairing orders them by time)
    const at = (hhmm: string) => `2026-08-01T${hhmm}:00Z`
    expect(truppRunTimes([r(at('13:44'), 'entry')], { entryTime: at('13:44'), exitTime: at('15:03') }))
      .toEqual({ entries: [at('13:44')], exits: [at('15:03')], registered: [] })
    expect(truppRunTimes(undefined, { entryTime: '13:44', exitTime: '15:03' }))
      .toEqual({ entries: ['13:44'], exits: ['15:03'], registered: [] })
  })

  // a Sicherungstrupp stood down without ever going under PA — an exit and no entry at all
  it('reports an exit with no entry, so the sheet can say «Nicht eingesetzt»', () => {
    expect(truppRunTimes([], { exitTime: '15:03' })).toEqual({ entries: [], exits: ['15:03'], registered: [] })
  })

  // ⚠️ 03.09.: «Nicht eingesetzt: 06:50» named the Draussen stamp of a Sicherungstrupp that had
  // been standing by since 06:32 — the one row about that crew, and it said the wrong half of it.
  // The Anmeldung is in the log; it just never travelled to the sheet.
  it('carries the Anmeldung, so «Nicht eingesetzt» can print the whole wait', () => {
    expect(truppRunTimes([r('06:32', 'registered'), r('06:50', 'exit')], {}))
      .toEqual({ entries: [], exits: ['06:50'], registered: ['06:32'] })
  })
})

// ⚠️ The Verlauf is where the Rapport's journal comes from — a remark that never reaches it is a
// remark that never reaches the paper either.
describe('Partnerorganisationen in the Verlauf', () => {
  const lines = (before: unknown, after: unknown) =>
    changedReportMetaFields({ partnerContacts: before } as never, { partnerContacts: after } as never)

  it('logs an arrival WITH its remark as one merged statement — one tap, one event', () => {
    // …used to be two lines, which read as two events; the remark is part of the arrival
    expect(lines([], [{ org: 'Sanität', note: 'avisiert, ETA 20 min' }])).toEqual([
      'Partnerorganisation Sanität ergänzt – Bemerkung: avisiert, ETA 20 min',
    ])
  })

  it('keeps a remark-less arrival on the bare template', () => {
    expect(lines([], [{ org: 'Polizei' }])).toEqual(['Partnerorganisation Polizei ergänzt'])
  })

  it('orders a mixed edit as it happened: adds, then remark changes, then removals', () => {
    // the split form — the one-array wrapper re-sorts everything for its single row
    const before = [{ org: 'Polizei', note: 'Zufahrt' }, { org: 'Werkhof' }]
    const after = [{ org: 'Polizei', note: 'Zufahrt gesperrt' }, { org: 'Sanität' }]
    const { statements } = changedReportMetaLines(
      { partnerContacts: before } as never, { partnerContacts: after } as never)
    expect(statements).toEqual([
      'Partnerorganisation Sanität ergänzt',
      'Partnerorganisation Polizei – Bemerkung: Zufahrt gesperrt',
      'Partnerorganisation Werkhof entfernt',
    ])
  })

  it('logs a remark that was cleared — the one edit that used to leave no trace', () => {
    expect(lines([{ org: 'Polizei', note: 'Strasse gesperrt' }], [{ org: 'Polizei', note: '' }]))
      .toEqual(['Partnerorganisation Polizei – Bemerkung entfernt'])
  })

  it('says nothing when nothing about the remark changed', () => {
    const same = [{ org: 'Polizei', note: 'Strasse gesperrt' }]
    expect(lines(same, [{ ...same[0] }])).toEqual([])
  })
})

describe('the times of a partner organisation', () => {
  const at = (hhmm: string) => new Date(`2027-01-01T${hhmm}:00`).toISOString()
  const called = { org: 'Polizei', calledAt: at('22:51') }

  it('writes each time as its own statement in the Verlauf', () => {
    const lines = (before: object[], after: object[]) => changedReportMetaLines({ partnerContacts: before } as never, { partnerContacts: after } as never).statements
    expect(lines([], [called])).toEqual(['Partnerorganisation Polizei ergänzt', 'Partnerorganisation Polizei – Aufgeboten 01.01.2027 22:51'])
    expect(lines([called], [{ ...called, onSiteAt: at('23:06') }])).toEqual(['Partnerorganisation Polizei – Vor Ort 01.01.2027 23:06'])
    expect(lines([called], [{ org: 'Polizei' }])).toEqual(['Partnerorganisation Polizei – Zeit «Aufgeboten» entfernt'])
  })

  it('puts called and on site on the paper, never the reported arrival, and leaves a row without times as it was', () => {
    const meta = { partnerContacts: [{ ...called, expectedAt: at('23:20'), onSiteAt: at('23:06'), call: at('22:51') }, { org: 'Sanität', note: 'RTW' }] }
    expect(partnersForPdf(meta)).toEqual([{ org: 'Polizei', times: 'Aufgeboten 22:51 · Vor Ort 23:06' }, { org: 'Sanität', note: 'RTW' }])
  })
})

// The split form: scalar fields keep their alphabetical one-row shape, but the structured
// blocks' sentences come back separately and in DIFF order, so a caller can give each its own
// Verlauf row instead of alphabetising three statements into one.
describe('changedReportMetaLines (fields vs statements)', () => {
  const base = { einsatzleiter: 'Widmer Céline' } as Parameters<typeof changedReportMetaLines>[0]

  it('separates scalar fields from standalone statements', () => {
    const out = changedReportMetaLines(base, {
      ...base,
      einsatzleiter: 'Meier Hans',
      partnerContacts: [{ org: 'Polizei' }],
    })
    expect(out.fields).toEqual(['Einsatzleiter «Meier Hans»'])
    expect(out.statements).toEqual(['Partnerorganisation Polizei ergänzt'])
  })

  it('keeps statements in diff order, never alphabetical', () => {
    const before = { ...base, partnerContacts: [{ org: 'Ambulanz' }] }
    const after = { ...base, partnerContacts: [{ org: 'Werkhof' }] }
    // alphabetically «Ambulanz entfernt» would come first — the diff puts the arrival first
    expect(changedReportMetaLines(before, after).statements).toEqual([
      'Partnerorganisation Werkhof ergänzt',
      'Partnerorganisation Ambulanz entfernt',
    ])
  })

  it('the one-array wrapper is exactly the sorted union of the two lists', () => {
    const next = {
      ...base,
      einsatzleiter: 'Meier Hans',
      endedAt: '2026-08-29T14:00:00Z',
      partnerContacts: [{ org: 'Werkhof' }],
      gerettete: { personen: 1 },
    }
    const split = changedReportMetaLines(base, next)
    expect(changedReportMetaFields(base, next))
      .toEqual([...split.fields, ...split.statements].sort((x, y) => x.localeCompare(y, 'de')))
  })
})

// «Entfällt» and a value are two answers to the same question — the flag has to fall the moment
// the answer arrives, or the record says «there is nobody to name — here is her name».
describe('normalizeReportMeta («entfällt» clears when the answer arrives)', () => {
  it('falses a standing kontaktpersonNone when a name arrives — so the Widerruf is logged', () => {
    const out = normalizeReportMeta({ kontaktperson: 'Huber Res' }, { kontaktpersonNone: true })
    expect(out).toEqual({ kontaktperson: 'Huber Res', kontaktpersonNone: false })
  })

  it('…and when only the phone arrives', () => {
    const out = normalizeReportMeta({ kontaktpersonTelefon: '079 111 22 33' }, { kontaktpersonNone: true })
    expect(out.kontaktpersonNone).toBe(false)
  })

  it('…and the Verursacher\'s «Entfällt» falls the same way', () => {
    expect(normalizeReportMeta({ verursacher: 'Max Muster' }, { verursacherNone: true }))
      .toEqual({ verursacher: 'Max Muster', verursacherNone: false })
    expect(normalizeReportMeta({ verursacherTelefon: '076 555 11 22' }, { verursacherNone: true }).verursacherNone).toBe(false)
  })

  it('drops a flag the same patch tries to raise beside its value — nothing to widerrufen', () => {
    const out = normalizeReportMeta({ kontaktperson: 'Huber Res', kontaktpersonNone: true }, {})
    expect(out).toEqual({ kontaktperson: 'Huber Res' })
  })

  it('clears rueckmeldungNone when the ELZ Rückmeldung gets a name or a time', () => {
    expect(normalizeReportMeta({ rueckmeldungElz: { name: 'Widmer Céline' } }, { rueckmeldungNone: true }))
      .toEqual({ rueckmeldungElz: { name: 'Widmer Céline' }, rueckmeldungNone: false })
    expect(normalizeReportMeta({ rueckmeldungElz: { at: '2026-08-29T14:12:00Z' } }, { rueckmeldungNone: true }).rueckmeldungNone)
      .toBe(false)
  })

  it('clears mittelConfirmedNone once the Mittel list carries a row', () => {
    expect(normalizeReportMeta({}, { mittelConfirmedNone: true }, { mittelCount: 1 }))
      .toEqual({ mittelConfirmedNone: false })
    // no rows yet — the confirmed «keine» stands
    expect(normalizeReportMeta({}, { mittelConfirmedNone: true }, { mittelCount: 0 }))
      .toEqual({})
  })

  // ⚠️ 04.09.: «Keine» is the fourth field with this shape. A counted rescue and «es gab keine»
  // are the same contradiction, and the poster's steppers write the same field as the Rapport's.
  it('clears geretteteNone the moment a rescue is counted — from either surface', () => {
    expect(normalizeReportMeta({ gerettete: { personen: 2 } }, { geretteteNone: true }))
      .toEqual({ gerettete: { personen: 2 }, geretteteNone: false })
    expect(normalizeReportMeta({ gerettete: { tiere: 12 } }, { geretteteNone: true }).geretteteNone).toBe(false)
    // a zero is not a rescue — the patch goes through untouched, so the standing answer lives on
    const zeros = { gerettete: { personen: 0, tiere: 0 } }
    expect(normalizeReportMeta(zeros, { geretteteNone: true })).toBe(zeros)
  })

  it('leaves an unrelated patch untouched — same reference, so callers can no-op cheaply', () => {
    const patch = { summary: 'Brand im Keller' }
    expect(normalizeReportMeta(patch, { kontaktpersonNone: true })).toBe(patch)
  })

  it('does not resurrect a flag that was never set (a false would log a phantom Widerruf)', () => {
    const out = normalizeReportMeta({ kontaktperson: 'Huber Res' }, {})
    expect('kontaktpersonNone' in out).toBe(false)
  })
})

// The rapport field only holds the LATEST Einsatzleiter; the Verlauf holds every one that was
// named. This reads the succession back out of the rows both writers (tablet + QR poster) quote
// the name into.
describe('einsatzleiterSuccession (who led, since when)', () => {
  // newest-first, like the Verlauf array everywhere else in the app
  const row = (id: string, at: string, text: string): TimelineEvent =>
    ({ id, t: at.slice(11, 16), at, icon: 'clipboard', text })

  it('reads the handover out of the Rapportangaben rows, oldest first', () => {
    const events = [
      row('e3', '2026-08-29T14:20:00.000Z', 'Rapportangaben: Einsatzleiter «Meier Hans»'),
      row('e2', '2026-08-29T13:10:00.000Z', 'Notiz ohne Bezug'),
      row('e1', '2026-08-29T12:00:00.000Z', 'Rapportangaben: Einsatzleiter «Widmer Céline»'),
    ]
    expect(einsatzleiterSuccession(events)).toEqual([
      { name: 'Widmer Céline', fromTs: '2026-08-29T12:00:00.000Z' },
      { name: 'Meier Hans', fromTs: '2026-08-29T14:20:00.000Z' },
    ])
  })

  it('folds a re-save of the same name — that is bookkeeping, not a handover', () => {
    const events = [
      row('e2', '2026-08-29T13:00:00.000Z', 'Rapportangaben: Einsatzleiter «Widmer Céline», Einsatzende «29.08.2026 13:00»'),
      row('e1', '2026-08-29T12:00:00.000Z', 'Rapportangaben: Einsatzleiter «Widmer Céline»'),
    ]
    expect(einsatzleiterSuccession(events)).toEqual([
      { name: 'Widmer Céline', fromTs: '2026-08-29T12:00:00.000Z' },
    ])
  })

  it('keeps a RETURN of an earlier name — that IS a handover', () => {
    const events = [
      row('e3', '2026-08-29T15:00:00.000Z', 'Rapportangaben: Einsatzleiter «Widmer Céline»'),
      row('e2', '2026-08-29T14:00:00.000Z', 'Rapportangaben: Einsatzleiter «Meier Hans»'),
      row('e1', '2026-08-29T12:00:00.000Z', 'Rapportangaben: Einsatzleiter «Widmer Céline»'),
    ]
    expect(einsatzleiterSuccession(events).map((s) => s.name))
      .toEqual(['Widmer Céline', 'Meier Hans', 'Widmer Céline'])
  })

  it('ignores rows that only mention the word, and cleared fields', () => {
    const events = [
      row('e2', '2026-08-29T13:00:00.000Z', 'Rapportangaben: Einsatzleiter entfernt'),
      row('e1', '2026-08-29T12:00:00.000Z', 'Einsatzleiter noch nicht bestimmt'),
    ]
    expect(einsatzleiterSuccession(events)).toEqual([])
  })
})

// the demo holds German rows (its seed, its German visitors) and French ones side by side, and
// its paper is composed in German whatever the screen shows
describe('a Verlauf written in two languages', () => {
  const row = (id: string, at: string, text: string, icon = 'clipboard'): TimelineEvent => ({ id, t: at.slice(11, 16), at, icon, text })
  const events = [
    row('e2', '2026-08-29T14:20:00.000Z', 'Données du rapport : Chef d’intervention «Meier Hans»'),
    row('e1', '2026-08-29T12:00:00.000Z', 'Rapportangaben: Einsatzleiter «Widmer Céline»'),
  ]
  afterEach(() => applyLocale('de-CH'))

  // the signature covers who led and since when: no device of the demo may read it differently
  it('the demo names every Einsatzleiter on every device; a station reads its own language', async () => {
    const names = () => einsatzleiterSuccession(events).map((s) => s.name)
    expect(names()).toEqual(['Widmer Céline'])
    deployment.identity = { demoMode: true }
    try {
      expect(names()).toEqual(['Widmer Céline', 'Meier Hans'])
      await applyLocale('fr')
      expect(names()).toEqual(['Widmer Céline', 'Meier Hans'])
      expect(inGerman(names)).toEqual(['Widmer Céline', 'Meier Hans'])
    } finally { deployment.identity = undefined }
    expect(names()).toEqual(['Meier Hans'])
  })

  it('files a row under its Bereich and drops the doubled prefix, whichever language wrote it', async () => {
    await applyLocale('fr')
    const { anwesenheit, journal } = getCopy()
    const undone = row('e3', '2026-08-29T15:00:00.000Z', anwesenheit.undone.replace(/\{\w+\}/, 'Meier Hans'), 'undo')
    expect(inGerman(() => journalArea(undone, []))).toBe('Anwesenheit')
    expect(inGerman(() => withoutAreaPrefix(`${journal.entryTypes.auftrag} · Halle`))).toBe('Halle')
    expect(withoutAreaPrefix('Auftrag · Halle')).toBe('Halle')
  })

  it('EINSATZLEITER_WORDS are the words the catalogues write', async () => {
    const words: string[] = []
    for (const locale of ['de-CH', 'en', 'fr', 'it']) {
      await applyLocale(locale)
      words.push(getCopy().report.metaFieldLabels.einsatzleiter)
      expect(getCopy().preflight.metaValue).toBe('{label} «{value}»')
    }
    expect(words).toEqual(EINSATZLEITER_WORDS)
  })

  // last in this file: a loaded record language stays for the life of the page
  it('a German device that loaded the French record reads the French rows too', async () => {
    const move = row('e4', '2026-08-29T15:10:00.000Z', 'Symbole «Feu» déplacé', 'hex')
    const note = row('e6', move.at!, 'Note «PC déplacé au dépôt»', 'hex')
    expect(journalRows([move, note], []).map((r) => r.id)).toEqual(['e4', 'e6'])
    await loadRecordCopy('fr')
    expect(journalRows([move, note], []).map((r) => r.id)).toEqual(['e6'])
    const undone = (e: TimelineEvent): TimelineEvent => ({ ...e, id: `${e.id}u`, icon: 'undo', kind: 'history', text: `${e.text} annulé` })
    expect(journalRows([move, undone(move), undone(row('e5', move.at!, 'Mesure Keller : CO 180 ppm'))], [])).toEqual([])
  })
})

// ⚠️ Mirrored by backend · app/report · _kroki_fit_max_z (+1: MapLibre camera zoom vs projection).
describe('krokiFitMaxZoom', () => {
  it('lets only a COMPACT Lage zoom one level past the basemap\'s last sharp one', () => {
    expect(krokiFitMaxZoom([[7.5704, 47.5241], [7.5709, 47.5241]])).toBe(20)    // ~38 m
    expect(krokiFitMaxZoom([[7.5704, 47.5241], [7.57041, 47.52411]])).toBe(21) // inside one building
    expect(krokiFitMaxZoom([[7.5704, 47.5241]])).toBe(20)                       // a lone symbol keeps its streets
  })
})

// staging r3
// owner pick UX journeys B3·47: the writing device prints where it changes, not on every row
describe('journalRows · the device', () => {
  it('keeps the device only where it changes', () => {
    const at = (m: number) => `2026-11-25T14:${String(m).padStart(2, '0')}:00`
    const row = (id: string, m: number, device?: string) =>
      ({ id, t: '', at: at(m), icon: 'type', text: id, kind: 'journal' as const, ...(device ? { device } : {}) })
    const rows = journalRows([row('d', 4, 'KP-Laptop'), row('c', 3), row('b', 2, 'Tablet 2'), row('a', 1, 'Tablet 2')], [])
    expect(rows.map((r) => [r.id, r.device])).toEqual([['a', 'Tablet 2'], ['b', undefined], ['c', undefined], ['d', 'KP-Laptop']])
  })
})

// owner pick UX journeys B2·6: a row moved to its real time prints there, and says when it was written
describe('journalRows · a corrected time', () => {
  it('sorts at the corrected time and carries the written one', () => {
    const events = [
      { id: 'b', t: '', at: '2026-11-25T00:41:00', icon: 'type', text: 'Eintreffen TLF', kind: 'journal' as const },
      { id: 'a', t: '', at: '2026-11-25T00:40:00', icon: 'type', text: 'Wasserversorgung sichergestellt', kind: 'journal' as const,
        atOriginal: '2026-11-25T00:44:00', timeCorrectedAt: '2026-11-25T01:04:00' },
    ]
    const rows = journalRows(events, [])
    expect(rows.map((r) => r.id)).toEqual(['a', 'b'])
    expect(rows[0]).toMatchObject({ timeCorrectedAt: '01:04', timeWritten: '00:44' })
    expect(rows[1].timeCorrectedAt).toBeUndefined()
  })
})

describe('journalRows · Nachtrag', () => {
  it('prints a row the server received after the close as a Nachtrag, in its own time order', () => {
    const closed = '2026-07-02T18:00:00Z'
    const events = [
      { id: 'on-time', t: '', at: '2026-07-02T17:50:00Z', icon: 'radio', text: 'Trupp 1: Kontakt', kind: 'team' as const },
      { id: 'late', t: '', at: '2026-07-02T17:55:00Z', icon: 'radio', text: 'Trupp 2: Kontakt', kind: 'team' as const, receivedAfterClose: true },
    ]
    const rows = journalRows(events, [], undefined, closed)
    const byText = new Map(rows.map((r) => [r.text, r]))
    expect(byText.get('Trupp 1: Kontakt')?.nachtrag).toBe(false)
    expect(byText.get('Trupp 2: Kontakt')?.nachtrag).toBe(true)
  })

  // staging r6, F3
  it('prints what the Abschluss itself wrote as part of the close', () => {
    const closed = '2026-07-02T18:00:00Z'
    const events = [
      { id: 'close', t: '', at: closed, icon: 'lock', text: 'Einsatz abgeschlossen', lifecycle: 'closed' as const },
      { id: 'inside', t: '', at: '2026-07-02T18:00:00.600Z', icon: 'logout', text: 'Trupp 2 beim Abschluss noch drin', kind: 'team' as const, atClose: true },
      { id: 'later', t: '', at: '2026-07-02T18:30:00Z', icon: 'radio', text: 'Nachtrag Funk', kind: 'journal' as const },
    ]
    const byText = new Map(journalRows(events, [], undefined, closed).map((r) => [r.text, r]))
    expect(byText.get('Trupp 2 beim Abschluss noch drin')?.nachtrag).toBe(false)
    expect(byText.get('Nachtrag Funk')?.nachtrag).toBe(true)
  })
})
