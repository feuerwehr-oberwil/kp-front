import { defaultReportOptions, formatDateTime } from './report'
import { fillTemplate, formatTime } from './format'
import { afterAll, afterEach, describe, it, expect } from 'vitest'
import { adoptSessionConfig } from './deploymentConfig'
import { signatureScope } from './reportSignature'
import { closeTimeOf } from './api/incidents'
import { buildDirectReportPayload, einsatzleiterForPdf, floorStackPages, forPaper, handoverPartOf, handoverSheetPayload, krokiWarmupOf, planAnnosForPdf, signedPartOf, usedStackFloors } from './reportPdfDirect'
import { handoverScope } from './handover'
import { FAT_PRESETS, fatIncident } from './fatIncident'
import { TILE_AR } from './whiteboard'
import { appConfig } from '../config/appConfig'
import type { BoardAnno, BuildingDoc, PlanDocument, TimelineEvent, Trupp } from '../types'

// The Rapport prints days and times on the station's wall clock, which is Zurich; the suite pins
// it for this file. Without the pin «Oberwil, 25.11.2026» was the 26th on a machine at UTC+14.
const tz = process.env.TZ
process.env.TZ = 'Europe/Zurich'
afterAll(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz })

describe('planAnnosForPdf', () => {
  it('resolves a plan shape to a client-rendered svg glyph with its plan-relative size', () => {
    const annos: BoardAnno[] = [{ id: 'sh1', kind: 'shape', shape: 'cloud', x: 0.5, y: 0.5, sizeN: 0.2, color: '#123456', label: 'Rauch' }]
    const [out] = planAnnosForPdf(annos)
    expect(out.kind).toBe('symbol') // travels through the server's existing symbol branch
    expect(String(out.symbolSvg)).toContain('#123456')
    expect(out.sizeN).toBe(0.2)
    expect(out.label).toBeUndefined() // the implicit shape name must not print as a label
  })

  it('sends the badges the board draws on the glyph – storey, von/bis, count, Entwicklung', () => {
    const annos: BoardAnno[] = [{
      id: 's1', kind: 'symbol', symbol: 'VKF Feuer', x: 0.2, y: 0.3,
      storey: 2, floorFrom: -1, floorTo: 3, count: 4, spread: { up: true },
    }]
    const [out] = planAnnosForPdf(annos)
    expect(out.storey).toBe(2)
    expect(out.floorFrom).toBe(-1)
    expect(out.floorTo).toBe(3)
    expect(out.count).toBe(4)
    expect(out.spread).toEqual({ up: true })
  })

  it('never sends the floor-stack TILE INDEX as a storey badge', () => {
    // ⚠️ `floor` on a BoardAnno is the tile the symbol sits on, `storey` the signed badge
    // (types · BoardAnno). Sending the tile index would stamp «+3» on the fourth sheet.
    const [out] = planAnnosForPdf([{ id: 's2', kind: 'symbol', symbol: 'VKF Feuer', x: 0.5, y: 0.5, floor: 3 }])
    expect(out.storey).toBeUndefined()
    expect(out.floor).toBeUndefined()
  })

  it('sends the symbol\'s LEGEND line – Art first, then what was typed on it', () => {
    // ⚠️ Same call as the Kroki payload (lib/symbols · symbolLegendText), so every sheet of the
    // rapport words the same symbol the same way. NOT the screen's value-only caption: lifted
    // into a legend, «Benzin» alone names no object (18.09.2026).
    const anno: BoardAnno = { id: 's3', kind: 'symbol', symbol: 'FW Gefahr Tafel', x: 0.5, y: 0.5, fields: { 'UN-Nr.': '1203', Stoff: 'Benzin' } }
    expect(planAnnosForPdf([anno])[0].caption).toBe('Gefahrentafel · 1203 · Benzin')
    expect(planAnnosForPdf([anno], 'off')[0].caption).toBeUndefined()   // Beschriftungen aus
  })

  it('gives a symbol with nothing typed on it a legend line too – its Art', () => {
    // every glyph on the sheet can be looked up; the reader need not know the FKS signature
    const [out] = planAnnosForPdf([{ id: 's4', kind: 'symbol', symbol: 'SI Ueberflurhydrant', x: 0.5, y: 0.5 }])
    expect(out.caption).toBe('Überflurhydrant')
  })

  it('falls back to the shape defaults when colour/size were never touched', () => {
    const [out] = planAnnosForPdf([{ id: 'sh2', kind: 'shape', shape: 'arrow', x: 0.1, y: 0.1 }])
    expect(String(out.symbolSvg)).toContain('<svg')
    expect(typeof out.sizeN).toBe('number')
  })

  it('sends a stretched shape\'s aspect, and only when it stretches', () => {
    const [rect] = planAnnosForPdf([{ id: 'sh3', kind: 'shape', shape: 'square', x: 0.5, y: 0.5, sizeN: 0.2, aspect: 0.5 }])
    expect(rect.aspect).toBe(0.5)
    // absent / 1 stays off the wire; the aspect-locked Pfeil never stretches on paper
    expect(planAnnosForPdf([{ id: 'sh4', kind: 'shape', shape: 'square', x: 0.5, y: 0.5, sizeN: 0.2 }])[0].aspect).toBeUndefined()
    expect(planAnnosForPdf([{ id: 'sh5', kind: 'shape', shape: 'arrow', x: 0.5, y: 0.5, sizeN: 0.2, aspect: 3 }])[0].aspect).toBeUndefined()
  })

  it('bakes the arrow\'s Stopp-Balken into the printed glyph', () => {
    const [out] = planAnnosForPdf([{ id: 'sh6', kind: 'shape', shape: 'arrow', x: 0.5, y: 0.5, stop: true }])
    expect(String(out.symbolSvg)).toContain('M20 7 L80 7')
    const [plain] = planAnnosForPdf([{ id: 'sh7', kind: 'shape', shape: 'arrow', x: 0.5, y: 0.5 }])
    expect(String(plain.symbolSvg)).not.toContain('M20 7')
  })
})

describe('floorStackPages', () => {
  const ring: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]]
  const building: BuildingDoc = { ring, ringAspect: 0.8, floors: [1, 0, -1], src: [ring], orientDeg: 0, northUp: true }
  const plan: PlanDocument = { id: 'gebaeude', code: 'GB', title: 'Gebäude', subtitle: '', imageUrl: '', orientation: 'portrait', floorStack: true }
  // one mark per storey: only a storey that carries something prints (see the last test here)
  const onEvery = (floors: number[]): BoardAnno[] => floors.map((f) => ({ id: `m${f}`, kind: 'text', x: 0.5, y: 0.5, floor: f, text: `m${f}` }))

  it('chunks max 2 storeys per page, top storey first, with matching aspects and labels', () => {
    const pages = floorStackPages(plan, building, onEvery(building.floors))
    expect(pages).toHaveLength(2)
    expect(pages[0].label).toBe('Gebäude · 1. OG – EG')
    expect(pages[0].blankAspect).toBeCloseTo(2 * TILE_AR)
    expect(pages[1].label).toBe('Gebäude · 1. UG')
    // every page is the SAME shape, whether it carries two storeys or one: a mixed stack came
    // out of the printer half upright and half sideways
    expect(pages[1].blankAspect).toBeCloseTo(2 * TILE_AR)
  })

  it('lifts tile-local annos into page space on the right page', () => {
    const annos: BoardAnno[] = [
      { id: 'a', kind: 'symbol', symbol: 'VKF Feuer', x: 0.5, y: 0.5, floor: 0 },   // EG → page 1, lower tile
      { id: 'b', kind: 'draw', pts: [[0.2, 0.4], [0.8, 0.6]], floor: -1, color: '#1f6feb' }, // UG → page 2
      ...onEvery([1]),                                                               // keeps the 1. OG on page 1
    ]
    const pages = floorStackPages(plan, building, annos)
    const sym = pages[0].annos.find((x) => x.symbol === 'VKF Feuer')!
    expect(sym.y).toBeCloseTo((1 + 0.5) / 2) // second tile of a 2-tile page
    // the last page keeps the page's band grid, so its single storey sits in the TOP band
    expect(pages[1].annos.some((x) => x.kind === 'draw' && Array.isArray(x.pts) && (x.pts as number[][])[0][1] === 0.2)).toBe(true)
    // an anno on a storey the building no longer has is dropped, not misplaced
    expect(floorStackPages(plan, building, [{ id: 'c', kind: 'text', x: 0.5, y: 0.5, floor: 4, text: 'x' }])
      .flatMap((p) => p.annos).some((x) => x.text === 'x')).toBe(false)
  })

  it('draws chrome on every page: outline area, floor-label pill, dial only on the first', () => {
    const pages = floorStackPages(plan, building, onEvery(building.floors))
    for (const p of pages) {
      expect(p.annos.some((x) => x.kind === 'area')).toBe(true)
      expect(p.annos.some((x) => x.kind === 'text')).toBe(true)
    }
    // the dial is a 'north' anno carrying only the ANGLE — the glyph itself is the server's, so
    // the Gebäude page and the Kroki cannot drift into two different north marks again
    expect(pages[0].annos.filter((x) => x.kind === 'north')).toHaveLength(1)
    expect(pages[0].annos.find((x) => x.kind === 'north')).toMatchObject({ deg: 0 })
    expect(pages[1].annos.some((x) => x.kind === 'north')).toBe(false)
    // outline points stay inside the page box
    const pts = pages[0].annos.filter((x) => x.kind === 'area').flatMap((x) => x.pts as number[][])
    for (const [x, y] of pts) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(1); expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(1) }
  })

  // ⚠️ A Geschossplan page carries whatever bearing the architect's sheet had, and only the pack's
  // approved map fit knows it – which this function is not given. Printing the dial at the view
  // angle was a printed claim that the page is north-up (16.09.2026).
  it('prints no north dial for a plan-based Gebäude, and draws no frame outline either', () => {
    const pack: BuildingDoc = {
      ring: [], rings: [], ringAspect: 0.4, floors: [1, 0],
      pack: { aspect: 1, frame: [0.1, 0.1, 0.3, 0.9] }, viewDeg: 90,
    }
    const pages = floorStackPages(plan, pack, onEvery(pack.floors))
    expect(pages[0].annos.some((x) => x.kind === 'north')).toBe(false)
    expect(pages[0].annos.some((x) => x.kind === 'area')).toBe(false)
    // the storey labels are still there – the page is a stack, dial or no dial
    expect(pages[0].annos.filter((x) => x.kind === 'text' && !String(x.text).startsWith('m'))).toHaveLength(2)
  })

  // ⚠️ 24.09.2026: a Karte hose that left its storey was lifted whole and ran on through the next
  // storey's band. The paper cuts to the band (its section — no Geschossplan is printed) and marks
  // the crossing, as the screen does (lib/storeyClip).
  describe('cuts ink to its storey band', () => {
    const edgeMarks = (annos: Record<string, unknown>[]) => annos.filter((x) => x.kind === 'symbol' && String(x.symbolSvg).includes('<circle r="10"'))
    it('stops a Leitung at the edge of its band and marks where it leaves', () => {
      const pages = floorStackPages(plan, building, [
        ...onEvery([0]),
        { id: 'h', kind: 'draw', floor: 1, pts: [[0.5, 0.5], [0.5, 1.8]], color: '#1f6feb', arrow: true },
      ])
      const hose = pages[0].annos.filter((x) => x.kind === 'draw' && x.color === '#1f6feb')
      expect(hose).toHaveLength(1)
      const ys = (hose[0].pts as number[][]).map((p) => p[1])
      expect(Math.max(...ys)).toBeCloseTo(0.5, 9) // the 1. OG band is the page's top half
      const [mark] = edgeMarks(pages[0].annos)
      expect(mark).toMatchObject({ x: 0.5 })
      expect(mark.y as number).toBeCloseTo(0.5, 9)
      // pointing DOWN, the way the hose goes on
      expect(String(mark.symbolSvg)).toContain('rotate(90.0)')
    })
    it('prints a Leitung wholly on its storey exactly as before, with no mark', () => {
      const pages = floorStackPages(plan, building, [{ id: 'h', kind: 'draw', floor: 0, pts: [[0.2, 0.4], [0.8, 0.6]], color: '#1f6feb' }, ...onEvery([1])])
      expect(pages[0].annos.find((x) => x.color === '#1f6feb')!.pts).toEqual([[0.2, 0.7], [0.8, 0.8]])
      expect(edgeMarks(pages[0].annos)).toHaveLength(0)
    })
    it('cuts a Fläche to its band: the fill, what is left of its outline, a mark at each crossing', () => {
      const pages = floorStackPages(plan, building, [
        ...onEvery([0]),
        { id: 'f', kind: 'area', floor: 1, pts: [[0.3, 0.6], [0.7, 0.6], [0.7, 1.4], [0.3, 1.4]], color: '#e8392b', label: 'Abschnitt' },
      ])
      const fill = pages[0].annos.find((x) => x.kind === 'area' && x.color === '#e8392b')!
      expect(Math.max(...(fill.pts as number[][]).map((p) => p[1]))).toBeCloseTo(0.5, 9)
      expect(fill.label).toBe('Abschnitt')
      const outline = pages[0].annos.filter((x) => x.kind === 'draw' && x.color === '#e8392b')
      expect(outline).toHaveLength(1)
      expect(edgeMarks(pages[0].annos)).toHaveLength(2)
    })
    // ⚠️ 11.10.2026: it used to fill its whole band — a maroon storey that said nothing about the
    // storey (the demo's 100 m Absperrkreis on the EG). A zone that holds the band is not printed.
    it('prints nothing of an Absperrkreis that holds its whole band, and nothing on the other bands', () => {
      const pages = floorStackPages(plan, building, [...onEvery([1]), { id: 'k', kind: 'circle', floor: 0, x: 0.5, y: 0.5, radiusN: 3 }])
      expect(pages[0].annos.some((x) => x.kind === 'symbol' && x.sizeN === 6)).toBe(false) // no whole-page disc
      expect(pages[0].annos.some((x) => x.color === appConfig.drawing.circleColor)).toBe(false)
      expect(edgeMarks(pages[0].annos)).toHaveLength(0)
    })
    it('still fills the part of its band an Absperrkreis covers when its ring crosses the band', () => {
      const pages = floorStackPages(plan, building, [...onEvery([1]), { id: 'k', kind: 'circle', floor: 0, x: 0.5, y: 0.5, radiusN: 0.6 }])
      const fill = pages[0].annos.find((x) => x.kind === 'area' && x.color === appConfig.drawing.circleColor)!
      expect(Math.min(...(fill.pts as number[][]).map((p) => p[1]))).toBeGreaterThanOrEqual(0.5 - 1e-9)
      expect(pages[0].annos.some((x) => x.kind === 'draw' && x.color === appConfig.drawing.circleColor)).toBe(true)
    })
  })

  // ⚠️ 18.09.2026: the demo Einsatz printed two Gebäude sheets for ONE Trupp chip — the second a
  // bare EG outline. An empty storey tells the reader nothing the storey labels do not.
  it('prints only the storeys that carry something, and no page at all for an untouched stack', () => {
    expect(floorStackPages(plan, building, [])).toEqual([])
    const pages = floorStackPages(plan, building, [
      { id: 'a', kind: 'resource', x: 0.4, y: 0.2, floor: 1, text: 'Müller H.' },
      // a Leitung counts on every storey it PASSES, not only the one it is filed under
      { id: 'b', kind: 'draw', floor: 1, pts: [[0.2, 0.4, 1], [0.8, 0.6, -1]], color: '#1f6feb' },
    ])
    expect(pages.map((p) => p.label)).toEqual(['Gebäude · 1. OG – 1. UG'])
    expect(usedStackFloors(building, [{ id: 'c', kind: 'text', x: 0.5, y: 0.5, floor: 4, text: 'x' }])).toEqual([])
  })
})

// The app writes «EL → Sanität» with a real arrow; ReportLab sets the rapport in Helvetica, which
// has no glyph for one and would draw a black box on the copy that gets signed.
describe('forPaper', () => {
  it('maps both arrows to what Helvetica can set, anywhere in the payload', () => {
    expect(forPaper({
      journal: [{ text: 'EL → Sanität: Patient stabil' }, { text: 'Polizei ← EL' }],
      draft: { kurzbericht: 'Übergabe → KSBL' },
    })).toEqual({
      journal: [{ text: 'EL -> Sanität: Patient stabil' }, { text: 'Polizei <- EL' }],
      draft: { kurzbericht: 'Übergabe -> KSBL' },
    })
  })

  // «☑» printed as a black box (09.11.2026); «✔» is ZapfDingbats', which ReportLab falls back to
  it('ticks a checklist row with a glyph the paper has', () => {
    expect(forPaper({ text: '☑ Absprache mit Einsatzleitung' })).toEqual({ text: '✔ Absprache mit Einsatzleitung' })
  })

  it('leaves everything else exactly as it was — numbers, nulls, plain text', () => {
    const payload = { n: 3, ok: true, nothing: null, s: 'Hauptstrasse 4 – 2. OG', list: ['a', 'b'] }
    expect(forPaper(payload)).toEqual(payload)
  })
})

// The rapport field only holds the LATEST Einsatzleiter; a mid-Einsatz handover is read out of
// the Verlauf's own Rapportangaben rows (lib/report · einsatzleiterSuccession) and printed as
// one continuous chain — the «bis» of one span is the «ab» of the next.
describe('einsatzleiterForPdf', () => {
  // local ISO (no Z), so the printed hh:mm is timezone-independent in the test
  const row = (id: string, at: string, name: string): TimelineEvent =>
    ({ id, t: at.slice(11, 16), at, text: `Rapportangaben: Einsatzleiter «${name}»` }) as TimelineEvent
  const bounds = { alarmedAt: '2026-08-29T12:50:00', endedAt: '2026-08-29T16:00:00' }
  // newest first, like the Verlauf array
  const rotated = [
    row('e2', '2026-08-29T14:20:00', 'Huber Beat'),
    row('e1', '2026-08-29T13:00:00', 'Meier Anna'),
  ]

  it('single span → the field value, unchanged', () => {
    expect(einsatzleiterForPdf('Meier Anna', [rotated[1]], bounds)).toBe('Meier Anna')
    expect(einsatzleiterForPdf('Meier Anna', [], bounds)).toBe('Meier Anna')
  })

  it('a rotation prints the succession: «A (bis t), B (ab t)» on the shared handover instant', () => {
    expect(einsatzleiterForPdf('Huber Beat', rotated, bounds))
      .toBe('Meier Anna (bis 14:20), Huber Beat (ab 14:20)')
  })

  it('re-saving the unchanged name is no handover', () => {
    const events = [row('e3', '2026-08-29T15:00:00', 'Meier Anna'), row('e1', '2026-08-29T13:00:00', 'Meier Anna')]
    expect(einsatzleiterForPdf('Meier Anna', events, bounds)).toBe('Meier Anna')
  })

  it('a just-typed name the log window has not settled yet joins as the newest span', () => {
    expect(einsatzleiterForPdf('Neu Nina', rotated, bounds))
      .toBe('Meier Anna (bis 14:20), Huber Beat, Neu Nina')
  })

  it('the field stays the authority — empty prints the blank write-in rule as always', () => {
    expect(einsatzleiterForPdf(undefined, rotated, bounds)).toBeUndefined()
  })

  it('spans days → the clocks carry their date (the sheet’s one midnight rule)', () => {
    const overnight = { alarmedAt: '2026-08-29T22:00:00', endedAt: '2026-08-30T03:00:00' }
    const events = [row('e2', '2026-08-30T00:15:00', 'Huber Beat'), row('e1', '2026-08-29T22:30:00', 'Meier Anna')]
    expect(einsatzleiterForPdf('Huber Beat', events, overnight))
      .toBe('Meier Anna (bis 30.08. 00:15), Huber Beat (ab 30.08. 00:15)')
  })
})

// A typed entry may quote the same words the form's own row does. It names nobody Einsatzleiter in a
// new Einsatz; an older one prints – and hashes, the succession is signed – as it always did.
describe('the Einsatzleiter line and a hand-typed Verlauf entry', () => {
  const at = (hhmm: string) => `2027-02-01T${hhmm}:00`
  const row = (id: string, hhmm: string, icon: string, text: string, kind?: TimelineEvent['kind']): TimelineEvent => ({ id, t: hhmm, at: at(hhmm), icon, text, kind })
  const form = [
    row('e3', '14:20', 'clipboard', 'Rapportangaben geändert (QR): Einsatzleiter «Huber Beat»'),
    row('e1', '13:00', 'clipboard', 'Rapportangaben: Einsatzleiter «Meier Anna»'),
  ]
  const typed = [
    form[0],
    row('e2b', '13:40', 'bell', 'Erinnerung gesetzt für 14:00: Einsatzleiter «Martin» ablösen', 'reminder'),
    row('e2', '13:30', 'type', 'Einsatzleiter «Martin»', 'journal'),
    form[1],
  ]
  const args = (createdAt: string, events: TimelineEvent[]) => ({
    incident: { id: 'i1', title: 'Ölspur', started_at: at('12:50'), created_at: createdAt } as never,
    draft: { meta: { einsatzleiter: 'Huber Beat' }, generatedAt: at('16:00'), proof: {}, options: {} } as never,
    trupps: [], attendance: {}, events, plans: [],
  })
  const printed = (createdAt: string, events: TimelineEvent[]) =>
    (buildDirectReportPayload(args(createdAt, events)) as { meta: { einsatzleiter?: string } }).meta.einsatzleiter
  const NEW = '2027-01-07T00:00:00+01:00'
  const OLD = '2027-01-06T23:59:59+01:00'

  it('a new Einsatz names only who the form named, tablet and QR-Bogen alike', () => {
    expect(printed(NEW, typed)).toBe('Meier Anna (bis 14:20), Huber Beat (ab 14:20)')
    expect(signedPartOf(args(NEW, typed))).toBe(signedPartOf(args(NEW, form)))
  })

  it('an Einsatz from before prints what it printed, the typed name included', () => {
    const was = 'Meier Anna (bis 13:30), Martin (bis 14:20), Huber Beat (ab 14:20)'
    expect(printed(OLD, typed)).toBe(was)
    expect(signedPartOf(args(OLD, typed))).toContain(was)
  })
})

/* ── The Atemschutz page is a SAFETY document (03.09.) ────────────────────────────────────────
 * It is about cylinders, contact intervals and the Alarmdruck. A Trupp without Atemschutz
 * (types · TruppKind) has none of those, so it is not on that page — it would print an
 * Eingangsdruck of 0 bar and an empty Druckverlauf under a heading asserting it was monitored.
 * Its own actions still reach the paper through the printed Journal. */
describe('buildDirectReportPayload · trupps', () => {
  const trupp = (over: Partial<Trupp>): Trupp => ({
    id: 'x', name: 'X', entryPressureBar: 300, entryTime: '2026-09-03T10:00:00.000Z',
    lastContactTime: '2026-09-03T10:00:00.000Z', status: 'aktiv', readings: [], ...over,
  })
  const payload = (trupps: Trupp[], atemschutz = true) => buildDirectReportPayload({
    incident: { id: 'i1', title: 'Brand', started_at: '2026-09-03T09:50:00.000Z' } as never,
    draft: {
      meta: {}, generatedAt: '2026-09-03T12:00:00.000Z',
      proof: {}, options: { atemschutz },
    } as never,
    trupps, attendance: {}, events: [], plans: [],
  }) as { trupps: { name: string }[] }

  it('prints Trupps under Atemschutz and leaves the plain work squads off the page', () => {
    const out = payload([trupp({ id: 'a', name: 'Meier' }), trupp({ id: 'b', name: 'Verkehr', kind: 'einfach', entryPressureBar: 0 })])
    expect(out.trupps.map((t) => t.name)).toEqual(['Meier'])
  })

  it('a Trupp with no kind is one under Atemschutz — every record written before 03.09.', () => {
    expect(payload([trupp({ name: 'Meier' })]).trupps.map((t) => t.name)).toEqual(['Meier'])
  })

  it('still prints nothing at all when the Atemschutz page is switched off', () => {
    expect(payload([trupp({ name: 'Meier' })], false).trupps).toEqual([])
  })

  // the number, the leader at registration and the crew per cycle travel; the crew rows
  // themselves stay OUT of the Druckverlauf (12.09., docs/trupp-naming.md §5)
  it('carries Trupp N, its leader and the crew per cycle, and keeps crew rows out of the readings', () => {
    const t = trupp({
      id: 'a', no: 2, name: 'Keller Andreas', members: [],
      readings: [
        { t: '2026-09-03T10:00:00.000Z', bar: 300, kind: 'registered' },
        { t: '2026-09-03T10:00:00.000Z', bar: 300, kind: 'crew', crew: { name: 'Meier Anna', members: ['Dürring Jan'] } },
        { t: '2026-09-03T10:05:00.000Z', bar: 300, kind: 'entry' },
        { t: '2026-09-03T10:32:00.000Z', bar: 250, kind: 'crew', crew: { name: 'Keller Andreas', members: ['Dürring Jan'] } },
      ],
    })
    const out = payload([t]) as unknown as { trupps: { no?: number; leader: string; cycles: unknown[]; readings: { kindLabel: string }[] }[] }
    // clocks through the sheet's own formatter — the test must not assume the runner's timezone
    expect(out.trupps[0]).toMatchObject({
      no: 2, leader: 'Meier Anna',
      cycles: [{ entry: formatDateTime('2026-09-03T10:05:00.000Z'), crew: 'Meier Anna / Dürring Jan',
        changes: [{ t: formatDateTime('2026-09-03T10:32:00.000Z'), text: 'Gruppenführer Meier Anna -> Keller Andreas' }] }],
    })
    expect(out.trupps[0].readings.map((r) => r.kindLabel)).toEqual(['Angemeldet', 'Eintritt'])
  })

  // staging r3 F4: a crew still inside at the Abschluss printed an OPEN sortie («Einsatz 1: 19:37»)
  it('ends a sortie still open at the close AT the close, and says so — only once the Einsatz is closed', () => {
    const t = trupp({
      id: 'a', no: 1, name: 'Muster Leo', status: 'aktiv',
      readings: [{ t: '2026-09-03T10:05:00.000Z', bar: 300, kind: 'entry' }],
    })
    const build = (incident: Record<string, unknown>) => (buildDirectReportPayload({
      incident: { id: 'i1', title: 'Brand', started_at: '2026-09-03T09:50:00.000Z', ...incident } as never,
      draft: { meta: {}, generatedAt: '2026-09-03T12:00:00.000Z', proof: {}, options: { atemschutz: true } } as never,
      trupps: [t], attendance: {}, events: [], plans: [],
    }) as unknown as { trupps: { cycles: { exit?: string }[] }[] }).trupps[0].cycles[0]
    const at = '2026-09-03T10:52:00.000Z'
    expect(build({ is_archived: true, closed_at: at }).exit)
      .toBe(fillTemplate(appConfig.copy.atemschutz.cycleEndAtClose, { t: formatDateTime(at) }))
    // still running, or opened again: the sortie is open, as it is
    expect(build({ is_archived: false, closed_at: at }).exit).toBeUndefined()
  })

  // a merge renumbered it (lib/truppNumbers): the heading names the first number too, and a Trupp
  // never renumbered sends nothing extra
  it('carries the numbers a renumbered Trupp had before, and nothing for any other', () => {
    const out = payload([trupp({ id: 'a', no: 3, formerNos: [1], name: 'Meier' }), trupp({ id: 'b', no: 1, name: 'Keller' })]) as unknown as { trupps: { formerNos?: number[] }[] }
    expect(out.trupps[0].formerNos).toEqual([1])
    expect(out.trupps[1]).not.toHaveProperty('formerNos')
  })
})

/* ⚠️ ONE list per sheet. The board view a sheet draws already contains the Karte's objects
 * projected onto it, so a print path that concatenated a second «mirrored content» list beside
 * it printed every annotation on a linked plan TWICE — the sheet's own ink included. */
describe('buildDirectReportPayload · plan pages', () => {
  const plan = { id: 'm2', code: 'Modul 2', title: 'Modul 2', subtitle: '', imageUrl: '/m2.pdf', orientation: 'landscape' } as PlanDocument
  const pages = (board: Record<string, BoardAnno[]>) => (buildDirectReportPayload({
    incident: { id: 'i1', title: 'Brand', started_at: '2026-09-03T09:50:00.000Z' } as never,
    draft: { meta: {}, generatedAt: '2026-09-03T12:00:00.000Z', proof: {}, options: { annotatedPlans: true } } as never,
    trupps: [], attendance: {}, events: [], plans: [plan], board,
  }) as { planPages?: { annos: { x?: number }[] }[] }).planPages ?? []

  it('prints each object on a linked sheet exactly ONCE', () => {
    const [page] = pages({ m2: [
      { id: 'own', kind: 'symbol', symbol: 'VKF Feuer', x: 0.2, y: 0.3 },   // the sheet's own
      { id: 'fromMap', kind: 'symbol', symbol: 'VKF Fahrzeug', x: 0.6, y: 0.4 }, // …and the Karte's
    ] })
    expect(page.annos.map((a) => a.x)).toEqual([0.2, 0.6]) // each exactly once, in the sheet's order
  })

  // one figure-page template: the heading, then which Einsatz and which moment — on a plan or
  // Gebäude sheet too, because a sheet pulled out of the stapled rapport has to say what it is
  it('dates every figure page, not only the Kroki', () => {
    const [page] = pages({ m2: [{ id: 'own', kind: 'symbol', symbol: 'VKF Feuer', x: 0.2, y: 0.3 }] }) as unknown as { caption?: string }[]
    expect(page.caption).toContain('Brand')
    expect(page.caption).toContain(formatDateTime('2026-09-03T12:00:00.000Z'))
  })

  it('prints «Alle Pläne» even when no board was handed in — only «mit Anmerkungen» chooses by it', () => {
    const out = buildDirectReportPayload({
      incident: { id: 'i1', title: 'Brand', started_at: '2026-09-03T09:50:00.000Z' } as never,
      draft: { meta: {}, generatedAt: '2026-09-03T12:00:00.000Z', proof: {}, options: { allPlans: true } } as never,
      trupps: [], attendance: {}, events: [], plans: [plan],
    }) as { planPages?: unknown[] }
    expect(out.planPages).toHaveLength(1)
  })

  it('…and a sheet whose only marks come from the Karte still gets its page', () => {
    expect(pages({ m2: [{ id: 'fromMap', kind: 'symbol', symbol: 'VKF Fahrzeug', x: 0.6, y: 0.4 }] })).toHaveLength(1)
    expect(pages({})).toHaveLength(0)
  })
})

/* D2 + D4 (staging 25.09.2026): after a reopen and a second close the paper's Einsatzende is
 * the SECOND close, and the rows that reached the record after the (first) close go to the PDF
 * with their Nachtrag mark — the server prints it (app/report · JournalRowIn.nachtrag). */
describe('buildDirectReportPayload · the close on paper', () => {
  const incident = {
    id: 'i1', title: 'Brand', started_at: '2026-09-25T21:36:00.000Z',
    closed_at: '2026-09-25T22:07:00.000Z', last_closed_at: '2026-09-25T22:15:00.000Z',
  } as never
  const events: TimelineEvent[] = [
    { id: 'on-time', t: '', at: '2026-09-25T22:00:00.000Z', icon: 'radio', text: 'Trupp 1: Kontakt', kind: 'team' },
    { id: 'late', t: '', at: '2026-09-25T22:05:00.000Z', icon: 'radio', text: 'Trupp 2: Kontakt', kind: 'team', receivedAfterClose: true },
    { id: 'reopened', t: '', at: '2026-09-25T22:13:00.000Z', icon: 'type', text: 'Nach dem Wiederöffnen', kind: 'journal' },
  ]
  const payload = () => buildDirectReportPayload({
    incident,
    draft: { meta: {}, generatedAt: '2026-09-25T22:20:00.000Z', proof: {}, options: { journal: true } } as never,
    trupps: [], attendance: {}, events, plans: [],
  }) as { journal: { text: string; nachtrag?: boolean }[]; meta: Record<string, unknown> }

  it('marks every row that reached the record after the close — and only those', () => {
    const byText = new Map(payload().journal.map((r) => [r.text, r.nachtrag]))
    expect(byText.get('Trupp 1: Kontakt')).toBeUndefined()
    expect(byText.get('Trupp 2: Kontakt')).toBe(true) // before the close, received after it
    expect(byText.get('Nach dem Wiederöffnen')).toBe(true)
  })

  it('prints the time alone on a one-day journal, with the date once beside it — and full labels across midnight', () => {
    const at = (ats: string[]) => buildDirectReportPayload({
      incident,
      draft: { meta: {}, generatedAt: '2026-09-26T12:00:00.000Z', proof: {}, options: { journal: true } } as never,
      trupps: [], attendance: {},
      events: ats.map((a, i) => ({ id: `j${i}`, t: '', at: a, icon: 'type', text: `Zeile ${i}`, kind: 'journal' })),
      plans: [],
    }) as { journal: { timeLabel: string }[]; journalDay?: string }
    const day = at(['2026-09-25T10:00:00.000Z', '2026-09-25T11:30:00.000Z'])
    expect(day.journalDay).toBe(formatDateTime('2026-09-25T10:00:00.000Z').split(' ')[0])
    expect(day.journal.map((r) => r.timeLabel)).toEqual(['2026-09-25T10:00:00.000Z', '2026-09-25T11:30:00.000Z'].map((iso) => formatTime(new Date(iso))))
    const two = at(['2026-09-25T10:00:00.000Z', '2026-09-26T10:00:00.000Z'])
    expect(two.journalDay).toBeUndefined()
    expect(two.journal[1].timeLabel).toBe(formatDateTime('2026-09-26T10:00:00.000Z'))
  })

  it('ends the Einsatzleitung (and every other open span) at the SECOND close, not the first', () => {
    // a handover mid-Einsatz: the last span runs to the Einsatzende — which is the current close
    const rows: TimelineEvent[] = [
      { id: 'e2', t: '', at: '2026-09-25T22:10:00.000Z', icon: '', text: 'Rapportangaben: Einsatzleiter «Huber Beat»' },
      { id: 'e1', t: '', at: '2026-09-25T21:40:00.000Z', icon: '', text: 'Rapportangaben: Einsatzleiter «Meier Anna»' },
    ]
    const out = buildDirectReportPayload({
      incident,
      draft: { meta: { einsatzleiter: 'Huber Beat' }, generatedAt: '2026-09-25T22:20:00.000Z', proof: {}, options: {} } as never,
      trupps: [], attendance: {}, events: rows, plans: [],
    }) as { meta: { einsatzleiter?: string } }
    // same instant rendered through the sheet's clock: the handover prints, and nothing reads 00:07
    expect(out.meta.einsatzleiter).toContain('Huber Beat')
    expect(JSON.stringify(out)).not.toContain('00:07')
    expect(closeTimeOf(incident as never)).toBe('2026-09-25T22:15:00.000Z')
  })

  it('ends an Anwesenheit still open at the close at the SECOND close (00:15), not the first (00:07)', () => {
    const out = buildDirectReportPayload({
      incident,
      draft: { meta: {}, generatedAt: '2026-09-25T22:20:00.000Z', proof: {}, options: { attendance: true } } as never,
      trupps: [], events: [], plans: [],
      roster: [{ id: 'p1', name: 'Tst Emil' }],
      attendance: { p1: { status: 'present', checkedInAt: '2026-09-25T21:40:00.000Z', displayNameSnapshot: 'Tst Emil' } } as never,
    })
    const personal = JSON.stringify((out as { personal: unknown }).personal)
    const clock = (iso: string) => new Date(iso).toTimeString().slice(0, 5)
    expect(personal).toContain(clock('2026-09-25T22:15:00.000Z'))
    expect(personal).not.toContain(clock('2026-09-25T22:07:00.000Z'))
  })

  it('prints the hours line for a total of 0:00 that was counted, and none for one nobody could count', () => {
    const summary = (from: string, to: string) => buildDirectReportPayload({
      incident,
      draft: { meta: {}, generatedAt: '2026-09-25T22:20:00.000Z', proof: {}, options: { attendance: true } } as never,
      trupps: [], events: [], plans: [],
      roster: [{ id: 'p1', name: 'Tst Emil' }],
      attendance: { p1: { status: 'left', displayNameSnapshot: 'Tst Emil', intervals: [{ from, to }] } } as never,
    }).personalSummary
    expect(summary('2026-09-25T21:40:00.000Z', '2026-09-25T21:40:45.000Z')).toMatchObject({ present: 1, hours: '0:00', hoursRounded: '0:00' })
    expect(summary('2026-09-25T21:40:00.000Z', '2026-09-25T21:30:00.000Z')).toMatchObject({ present: 1, hours: '', hoursRounded: '' })
  })

  // #227 × #235: a crew still inside at the close ends at the SECOND close, like the Anwesenheit
  it('ends a crew\'s sortie still open at the close («beim Abschluss noch drin») at the SECOND close', () => {
    const t: Trupp = {
      id: 'a', no: 1, name: 'Muster Leo', entryPressureBar: 300, entryTime: '2026-09-25T21:50:00.000Z',
      lastContactTime: '2026-09-25T21:50:00.000Z', status: 'aktiv',
      readings: [{ t: '2026-09-25T21:50:00.000Z', bar: 300, kind: 'entry' }],
    }
    const out = buildDirectReportPayload({
      incident: { ...(incident as object), is_archived: true } as never,
      draft: { meta: {}, generatedAt: '2026-09-25T22:20:00.000Z', proof: {}, options: { atemschutz: true } } as never,
      trupps: [t], attendance: {}, events: [], plans: [],
    }) as unknown as { trupps: { cycles: { exit?: string }[] }[] }
    const exit = out.trupps[0].cycles[0].exit
    expect(exit).toBe(fillTemplate(appConfig.copy.atemschutz.cycleEndAtClose, { t: formatDateTime('2026-09-25T22:15:00.000Z') }))
    expect(exit).not.toContain(formatDateTime('2026-09-25T22:07:00.000Z'))
  })
})

/** The Auswertung Beilage (lib/auswertung, F7): on the option, off without it, closed at the
 *  Einsatz's own close, and the «gelöscht» symbols on the Karte and the sheets as ONE milestone. */
describe('buildDirectReportPayload · Auswertung', () => {
  const incident = { id: 'i1', title: 'Brand', started_at: '2026-09-25T21:36:00.000Z', closed_at: '2026-09-25T22:36:00.000Z', is_archived: true } as never
  const fire = { id: 'f1', kind: 'symbol', layer: 'taktisch', coord: [7.5, 47.5], symbol: 'VKF Feuer', done: { at: '2026-09-25T22:10:00.000Z' } }
  const build = (options: Record<string, unknown>) => buildDirectReportPayload({
    incident,
    draft: { meta: { lehren: 'Hydrant zugeparkt' }, generatedAt: '2026-09-25T22:40:00.000Z', proof: {}, options } as never,
    trupps: [], attendance: {}, events: [], plans: [],
    scene: { entities: [fire] as never, drawings: [], layers: [], byName: {}, center: [7.5, 47.5], view: { center: [7.5, 47.5], zoom: 17 } },
    // the same Feuer projected onto a sheet: one fact, one diamond
    board: { gebaeude: [{ ...fire, kind: 'symbol', x: 0.5, y: 0.5 }] as never },
    contactIntervalMin: 5, contactGraceSec: 60,
  }) as { auswertung?: { figures: { value: string; sub?: string }[]; timeline: { milestones: { label: string }[] } | null }; options: { auswertung?: boolean } }

  it('travels only when the option is on', () => {
    expect(build({ auswertung: false }).auswertung).toBeUndefined()
    const out = build({ auswertung: true })
    expect(out.options.auswertung).toBe(true)
    // total = alarm (started_at) to the close
    expect(out.auswertung!.figures[4].value).toBe('1 h 00')
    // the Lehren print below the signatures; the sheet only points there
    expect((out.auswertung as { lehrenNote?: string }).lehrenNote).toBe(appConfig.copy.auswertung.lehrenSeeSignoff)
    expect(out.auswertung!.timeline!.milestones.map((m) => m.label)).toEqual([`Feuer ${appConfig.copy.objectDone.word.fire.inline}`])
  })

  // review of #303
  it('a REOPENED Einsatz runs again — its old close time is no Einsatzende', () => {
    const out = buildDirectReportPayload({
      incident: { id: 'i1', title: 'Brand', started_at: '2026-09-25T21:36:00.000Z', closed_at: '2026-09-25T22:36:00.000Z', is_archived: false } as never,
      draft: { meta: {}, generatedAt: '2026-09-25T23:00:00.000Z', proof: {}, options: { auswertung: true } } as never,
      trupps: [], attendance: {}, events: [], plans: [], now: Date.parse('2026-09-25T23:00:00.000Z'),
    }) as { auswertung: { figures: { value: string; sub?: string }[] } }
    expect(out.auswertung.figures[4]).toMatchObject({ value: '—', sub: appConfig.copy.auswertung.totalRunning })
  })
})

// «Messungen» (10.11.2026, lib/readingLog): the Messpunkte reach the payload as their own Beilage
describe('buildDirectReportPayload · Messungen', () => {
  const build = (board: Record<string, BoardAnno[]>) => buildDirectReportPayload({
    incident: { id: 'i1', title: 'Brand', started_at: '2026-11-09T17:00:00.000Z' } as never,
    draft: { meta: {}, generatedAt: '2026-11-09T19:00:00.000Z', proof: {}, options: {} } as never,
    trupps: [], attendance: {}, events: [], plans: [], board,
  }) as { messungen: { name: string; place: string; rows: { gas: string; value: string; stage: string }[] }[]; messungenLimits?: string }

  it('carries every measured Messpunkt with its readings, and the limits they were read against', () => {
    const out = build({ gebaeude: [{
      id: 'p', kind: 'symbol', symbol: 'FW Messpunkt', x: 0.5, y: 0.5, floor: -1, fields: { Raum: 'Keller', CO: '>100' },
      readings: [{ t: Date.parse('2026-11-09T17:02:00.000Z'), v: { CO: '180' } }, { t: Date.parse('2026-11-09T17:20:00.000Z'), v: { CO: '>100' } }],
    }] })
    expect(out.messungen).toMatchObject([{ name: 'Keller', place: '1. UG', rows: [
      { gas: 'CO', value: '180 ppm', stage: 'a2' }, { gas: 'CO', value: '>100 ppm', stage: 'over' },
    ] }])
    expect(out.messungenLimits).toContain('CO A1')
  })

  it('sends no section and no limits line when nothing was measured', () => {
    const out = build({ gebaeude: [{ id: 'f', kind: 'symbol', symbol: 'VKF Feuer', x: 0.2, y: 0.3 }] })
    expect(out.messungen).toEqual([])
    expect(out.messungenLimits).toBeUndefined()
  })
})

// Unterschriften signed by pen (25.11.2026, owner): the Einsatzleiter's «Ort, Datum» comes filled
// in — the station's place and the day it prints — and that never touches what a signature covers
describe('buildDirectReportPayload · Verursacher and the EL\'s Ort, Datum', () => {
  const build = (generatedAt: string, meta: Record<string, unknown> = {}) => buildDirectReportPayload({
    incident: { id: 'i1', title: 'Ölspur', started_at: '2026-11-25T08:00:00.000Z' } as never,
    draft: { meta, generatedAt, proof: {}, options: {} } as never,
    trupps: [], attendance: {}, events: [], plans: [],
  }) as { elPlaceDate: string; meta: Record<string, unknown> }
  afterEach(() => adoptSessionConfig({}))

  it('prefills «Oberwil, <day of printing>» for the EL and «Oberwil» for the Kdt, without the postcode', () => {
    adoptSessionConfig({ map: { geocoder: { defaultLocality: '4104 Oberwil' } } } as never)
    const out = build('2026-11-25T11:00:00.000Z') as { elPlaceDate: string; signPlace?: string }
    expect(out.elPlaceDate).toBe('Oberwil, 25.11.2026')
    expect(out.signPlace).toBe('Oberwil') // the Kommandant's: the place, his date by pen
  })

  it('a reprint on another day changes the Ort, Datum but not the signed part', () => {
    const today = build('2026-11-25T11:00:00.000Z')
    const later = build('2026-11-27T11:00:00.000Z')
    expect(later.elPlaceDate).not.toBe(today.elPlaceDate)
    expect(signatureScope(later)).toBe(signatureScope(today))
  })

  it('carries the Verursacher like the Kontaktperson — and an unset one leaves the signed part as it was', () => {
    const out = build('2026-11-25T11:00:00.000Z', { verursacher: 'Max Muster', verursacherTelefon: '076 555 11 22' })
    expect(out.meta).toMatchObject({ verursacher: 'Max Muster', verursacherTelefon: '076 555 11 22' })
    expect(signatureScope(build('2026-11-25T11:00:00.000Z'))).not.toContain('verursacher')
  })

  // Übergabe Einsatzort (24.12.2026): above the signatures, so signed – and absent, it changes nothing
  it('carries the handover with its time as the paper writes it, and every field of it is signed', () => {
    const handed = { uebergabeAn: 'Verwaltung Musterdorf AG', uebergabeTelefon: '061 555 01 42', uebergabeAt: '2026-11-25T09:40:00.000Z', uebergabeZustand: 'Brand gelöscht.\n1. Dach nicht betreten.' }
    const out = build('2026-11-25T11:00:00.000Z', handed)
    expect(out.meta).toMatchObject({ ...handed, uebergabeAt: formatDateTime(handed.uebergabeAt) })
    const scopes = new Set([signatureScope(out), ...Object.keys(handed).map((k) =>
      signatureScope(build('2026-11-25T11:00:00.000Z', { ...handed, [k]: k === 'uebergabeAt' ? '2026-11-25T09:45:00.000Z' : 'anders' })))])
    expect(scopes.size).toBe(5)
  })

  // the receiver's own signature (lib/handover): its strokes travel beside the Rapport's, outside
  // the signed part, and what it covers is the handover exactly as this payload carries it
  it('carries the receiver\'s signature outside the signed part, and its scope is the payload\'s own handover', () => {
    const handed = { uebergabeAn: 'Verwaltung Musterdorf AG', uebergabeAt: '2026-11-25T09:40:00.000Z', uebergabeZustand: 'Wasser abgestellt → Sanitär aufbieten' }
    const receiver = { name: 'Muster Sabine', placeDate: 'Musterdorf, 25.11.2026', at: '25.11.2026 10:41', checksum: '0000 0000 0000', strokes: { w: 100, h: 40, d: [[1, 1, 5, 5]] } }
    const args = {
      incident: { id: 'i1', title: 'Ölspur', started_at: '2026-11-25T08:00:00.000Z' } as never,
      draft: { meta: handed, generatedAt: '2026-11-25T11:00:00.000Z', proof: {}, options: {} } as never,
      trupps: [], attendance: {}, events: [], plans: [],
    }
    const out = buildDirectReportPayload({ ...args, handoverSignature: receiver }) as { meta: Record<string, unknown>; handoverSignature?: unknown }
    expect(out.handoverSignature).toEqual(receiver)
    expect(signatureScope(out)).toBe(signatureScope(buildDirectReportPayload(args)))
    // «→» is «->» on paper: the receiver signs what prints, as the server reads it from the request
    expect(out.meta.uebergabeZustand).toBe('Wasser abgestellt -> Sanitär aufbieten')
    expect(handoverPartOf(handed)).toBe(handoverScope(JSON.parse(JSON.stringify(out.meta)) as Record<string, unknown>))
    expect(signedPartOf({ ...args, handoverSignature: receiver })).toBe(signedPartOf(args))
  })

  // the receiver's copy (backend · HandoverSheetPayload): for somebody outside the station
  it('the sheet «Übergabeprotokoll» carries the Einsatz, the Einsatzleiter and the handover as the Rapport says them – and nothing else', () => {
    const meta = { summary: 'Kurzbericht nur für die Feuerwehr', lehren: 'Funkdisziplin', einsatzleiter: 'Beispiel Céline', alarmText: 'Rauch im 2. OG',
      uebergabeAn: 'Verwaltung Musterdorf AG', uebergabeTelefon: '061 555 01 42', uebergabeAt: '2026-11-25T09:40:00.000Z', uebergabeZustand: 'Wasser abgestellt → Sanitär aufbieten' }
    const receiver = { name: 'Muster Sabine', placeDate: 'Musterdorf, 25.11.2026', at: '25.11.2026 10:41', checksum: '0000 0000 0000', strokes: { w: 100, h: 40, d: [[1, 1, 5, 5]] } }
    const args = {
      incident: { id: 'i1', title: 'Ölspur', address: 'Hauptstrasse 4, 9999 Musterdorf', started_at: '2026-11-25T08:00:00.000Z' } as never,
      draft: { meta, generatedAt: '2026-11-25T11:00:00.000Z', proof: {}, options: {} } as never,
      trupps: [], attendance: { p1: { status: 'present', displayNameSnapshot: 'Atemschutz Anna' } } as never,
      events: [{ id: 'r1', t: '09:00', text: 'intern: Funk gestört' }] as never, plans: [], handoverSignature: receiver,
    }
    const sheet = handoverSheetPayload(args) as { incident: Record<string, unknown>; meta: Record<string, unknown> }
    const rapport = buildDirectReportPayload(args) as { incident: unknown; generatedAt: unknown; meta: Record<string, unknown> }
    expect(Object.keys(sheet).sort()).toEqual(['generatedAt', 'handoverSignature', 'incident', 'meta'])
    expect(sheet).toMatchObject({ incident: rapport.incident, generatedAt: rapport.generatedAt, handoverSignature: receiver })
    expect(Object.keys(JSON.parse(JSON.stringify(sheet.meta)) as object).sort())
      .toEqual(['alarmiertAt', 'einsatzleiter', 'uebergabeAn', 'uebergabeAt', 'uebergabeTelefon', 'uebergabeZustand'])
    for (const k of Object.keys(sheet.meta)) expect(sheet.meta[k], k).toEqual(rapport.meta[k])
    // the receiver's signature answers for this paper as for the Rapport: one hash
    expect(handoverScope(JSON.parse(JSON.stringify(sheet.meta)) as Record<string, unknown>)).toBe(handoverPartOf(meta))
    const sent = JSON.stringify(sheet)
    for (const internal of ['Kurzbericht', 'Funkdisziplin', 'Rauch im 2. OG', 'Atemschutz Anna', 'Funk gestört']) expect(sent).not.toContain(internal)
  })

  it('an Einsatz without a handover hashes as it did before the handover existed', () => {
    const bare = build('2026-11-25T11:00:00.000Z', { summary: 'Ölspur gebunden' })
    expect(signatureScope(bare)).not.toContain('uebergabe')
    expect(Object.keys(JSON.parse(JSON.stringify(bare.meta)) as object).filter((k) => k.startsWith('uebergabe'))).toEqual([])
  })
})

// The line under the heading «Kroki» names who prints (owner pick, 24.12.2026): the login's
// Anzeigename and this device's name. The tablet writes the line, the server prints it as it comes.
describe('buildDirectReportPayload · who printed the Kroki', () => {
  const generatedAt = '2026-12-24T08:30:00.000Z'
  const fire = { id: 'f1', kind: 'symbol', layer: 'taktisch', coord: [7.5, 47.5], symbol: 'VKF Feuer' }
  const build = (printedBy?: { login?: string; device?: string }, options: Record<string, unknown> = {}) => buildDirectReportPayload({
    incident: { id: 'i1', title: 'Zimmerbrand', started_at: '2026-12-24T08:00:00.000Z', is_archived: false } as never,
    draft: { meta: {}, generatedAt, proof: {}, options: { ...defaultReportOptions, kroki: true, ...options } } as never,
    trupps: [], attendance: {}, events: [], plans: [], printedBy,
    scene: { entities: [fire] as never, drawings: [], byName: {}, center: [7.5, 47.5], view: { center: [7.5, 47.5], zoom: 17 },
      layers: [{ id: 'base', name: 'Base', base: true, visible: true, tiles: ['https://tiles.example/{z}/{x}/{y}.png'] }] as never },
  }) as { krokiCaption?: string }
  const state = `Zimmerbrand · Stand ${formatDateTime(generatedAt)}`

  it('names the login and the device, the login alone on a device with no name', () => {
    expect(build({ login: 'Führungsunterstützung', device: 'Tablet 2' }).krokiCaption).toBe(`${state} · erstellt von Führungsunterstützung, Tablet 2`)
    expect(build({ login: 'Führungsunterstützung' }).krokiCaption).toBe(`${state} · erstellt von Führungsunterstützung`)
    // no name at all (the Erfassungs-Poster prints no Kroki, a test passes none): the line of before
    expect(build({ login: ' ' }).krokiCaption).toBe(state)
    expect(build().krokiCaption).toBe(state)
  })

  it('sends long names whole – the tablet cuts nothing, the wrap is the server\'s', () => {
    const login = 'Führungsunterstützung Kommandoposten Front Musterdorf'
    const device = 'KP-Laptop Süd Einsatzleitwagen 2' // the 32 letters a device name can have
    expect(build({ login, device }).krokiCaption).toBe(`${state} · erstellt von ${login}, ${device}`)
  })

  it('names who prints under a «Kroki-Stand» in the past too, and stays off the signed part', () => {
    const past = '2026-12-24T08:10:00.000Z'
    const out = build({ login: 'Führungsunterstützung', device: 'Tablet 2' }, { krokiAt: past })
    expect(out.krokiCaption).toBe(`Zimmerbrand · Stand ${formatDateTime(past)} · erstellt von Führungsunterstützung, Tablet 2`)
    expect(signatureScope(out)).toBe(signatureScope(build()))
  })
})

// The Rapport-open tile warm-up (ReportPreflight · warmTiles): the server reads only the Kroki and
// its two options from it (backend/app/report/kroki_view.py · warm_report_tiles), so those must
// be the print's own — the same tiles — and nothing else is worth building on every open.
describe('krokiWarmupOf', () => {
  const fat = fatIncident(FAT_PRESETS.real)
  const ws = fat.workspace
  const at = ws.entities[0].coord
  const args = {
    incident: { id: 'fat', title: 'Fat', started_at: fat.startedAt, closed_at: null, is_archived: false } as never,
    draft: { meta: { startedAt: fat.startedAt }, generatedAt: fat.endedAt, proof: {},
      options: { ...defaultReportOptions, kroki: true, krokiLandscape: true, krokiView: { center: at, zoom: 17.5, bearing: 12 } } } as never,
    trupps: ws.trupps ?? [], attendance: ws.attendance ?? {}, events: [...fat.journal].reverse(), plans: [], mittel: ws.mittel ?? [],
    scene: { entities: ws.entities, drawings: ws.drawings, byName: {}, center: at, view: { center: at, zoom: 17 },
      layers: [{ id: 'base', name: 'Base', base: true, visible: true, tiles: ['https://tiles.example/{z}/{x}/{y}.png'] }] as never },
  }
  const print = buildDirectReportPayload(args) as Record<string, unknown> & { options: Record<string, unknown> }
  const warm = krokiWarmupOf(args) as Record<string, unknown> & { options: Record<string, unknown> }

  it('carries the print\'s own Kroki, crop and orientation', () => {
    expect(print.kroki).toBeTruthy()
    expect(warm.kroki).toEqual(print.kroki)
    expect([warm.options.kroki, warm.options.krokiLandscape]).toEqual([true, true])
  })

  it('builds no Journal, Pendenzen or other Beilage', () => {
    expect((print.journal as unknown[]).length).toBeGreaterThan(0)
    expect([warm.journal, warm.pendenzen, warm.planPages, warm.boardPages, warm.attachments]).toEqual([[], [], [], [], []])
    expect(warm.trupps).toEqual([])
    expect(warm.auswertung).toBeUndefined()
    expect(JSON.stringify(warm).length).toBeLessThan(JSON.stringify(print).length / 3)
  })
})
