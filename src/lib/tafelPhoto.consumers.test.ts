import { describe, expect, it } from 'vitest'
import { TAFEL_ID, formAnno, newFormPage, putLine } from './boardForm'
import { BUNDLED_TEMPLATES } from './boardTemplates'
import { placedTrupps } from './placedTrupps'
import { annotatedPlans } from './report'
import { buildDirectReportPayload } from './reportPdfDirect'
import { PHOTO_KIND, tafelKindPrints, tafelPrintKinds } from './tafelPicks'
import { tafelPrintPayload } from './tafelPrint'
import { newPhotoPage, photoPlanDocs, photoSheetId, placeableSheet, withoutGonePhotoSheets } from './tafelPhoto'
import { railPlanTiles } from './useObjectPlans'
import { liveTargets } from './verlauf'
import { planDocuments } from '../data/demoIncident'
import type { BoardAnno, BoardDoc, TimelineEvent } from '../types'

// Everything that lists plans or Tafel pages, with a photo page on the Tafel (lib/tafelPhoto):
// its sheet is in the plan catalog so it can be FOUND by id, and is left out wherever plans are
// LISTED – it is a page of the Tafel, never a plan.

const MEDIA = '0b5c7e1a-1111-4aaa-8bbb-000000000001'
const FKS = BUNDLED_TEMPLATES[0]
const ef = formAnno(putLine(newFormPage(FKS, FKS.pages[0], {}, '2026-12-05T08:00:00.000Z'), 'problem', 'front', 'l1', { text: 'Rauch' }))
const uploaded = formAnno(newPhotoPage({ row: 'j1' }, '2026-12-05T09:00:00.000Z'))
const pending = formAnno(newPhotoPage({ row: 'j2' }, '2026-12-05T09:01:00.000Z'))
const ink: BoardAnno = { id: 'i1', kind: 'draw', pts: [[0.1, 0.1], [0.4, 0.5]], color: '#c00' }
const chip: BoardAnno = { id: 'c1', kind: 'resource', x: 0.5, y: 0.5, text: 'Trupp 1' }
const rows: TimelineEvent[] = [
  { id: 'j1', t: '09:00', at: '2026-12-05T09:00:00.000Z', icon: 'photo', text: 'Foto', kind: 'photo', photoUrls: [`/api/media/${MEDIA}`] },
  { id: 'j2', t: '09:01', at: '2026-12-05T09:01:00.000Z', icon: 'photo', text: 'Foto', kind: 'photo', photoUrls: ['blob:local'] },
]
const tafel = [ef, uploaded, pending]
const docs = [...planDocuments, ...photoPlanDocs(tafel, 'Tafel')]
const board: BoardDoc = { [TAFEL_ID]: tafel, [photoSheetId(uploaded.id)]: [ink, chip] }

describe('a photo page’s sheet is found by id, never listed as a plan', () => {
  it('is no rail tile and no «Plan» in the Rapport, ink or not', () => {
    expect(railPlanTiles(docs, TAFEL_ID).some((p) => p.photo)).toBe(false)
    expect(annotatedPlans(docs, board, true).some((p) => p.photo)).toBe(false)
  })

  it('a Verlauf row on it keeps its chevron: the sheet and its ink are live targets', () => {
    const t = liveTargets([], docs, board)
    expect(t.plan(photoSheetId(uploaded.id))).toBe(true)
    expect(t.anno(photoSheetId(uploaded.id), 'i1')).toBe(photoSheetId(uploaded.id))
  })

  it('a Trupp placed on it stands «Tafel · Foto» – and nowhere once its page is taken off', () => {
    const objects = [{ id: chip.id, sheet: { planId: photoSheetId(uploaded.id), anno: chip } }]
    expect(placedTrupps(objects, docs, []).map((p) => p.where)).toEqual(['Tafel · Foto'])
    const gone = { ...uploaded, form: { ...uploaded.form, removedAt: 9_000 } }
    expect(placedTrupps(objects, [...planDocuments, ...photoPlanDocs([ef, gone], 'Tafel')], [])).toEqual([])
  })
})

describe('the Atemschutz’ picks', () => {
  it('a removed page’s sheet offers nothing (its ink stays for ↶); a board without one is the same object', () => {
    const goneSheet = photoSheetId('gone')
    const withGone: BoardDoc = { ...board, [goneSheet]: [{ id: 'h1', kind: 'draw', pts: [[0.1, 0.1], [0.3, 0.3]], lineNo: 3 }] }
    expect(Object.keys(withoutGonePhotoSheets(withGone, docs))).toEqual(Object.keys(board))
    expect(withoutGonePhotoSheets(board, docs)).toBe(board)
  })

  it('a Trupp is placed on a photo page only once its picture is on the server', () => {
    const background = (p: { row: string }) => (p.row === 'j1' ? { src: `/api/media/${MEDIA}/page` } : { state: 'pending' as const })
    const [up, pend] = photoPlanDocs(tafel, 'Tafel')
    expect([placeableSheet(up, background), placeableSheet(pend, background), placeableSheet(planDocuments[0], background)]).toEqual([true, false, true])
  })
})

describe('the Tafel’s photo pages on paper', () => {
  const build = (options: Record<string, unknown> = {}) => buildDirectReportPayload({
    incident: { id: 'i1', title: 'Brand', started_at: '2026-12-05T08:00:00.000Z' } as never,
    draft: { meta: {}, generatedAt: '2026-12-05T10:00:00.000Z', proof: {}, options: { kroki: false, ...options } } as never,
    trupps: [], attendance: {}, events: rows, plans: docs, board,
  }) as { boardPages: { title: string }[]; planPages: { label: string; photo?: { media?: string }; annos: unknown[] }[] }

  it('are one print kind, «Fotos», listed and on while a photo page is on the Tafel', () => {
    const kinds = tafelPrintKinds(tafel)
    const fotos = kinds.find((k) => k.id === PHOTO_KIND)
    expect(fotos).toEqual({ id: PHOTO_KIND, title: 'Fotos', count: 2, filled: true })
    expect(tafelKindPrints(fotos)).toBe(true)
  })

  it('never share a kind with a station page, whatever its id', () => {
    const station = formAnno(newFormPage({ ...FKS, id: 'stn' }, { ...FKS.pages[0], id: 'kp-foto' }, {}, '2026-12-05T08:30:00.000Z'))
    expect(tafelPrintKinds([station, uploaded]).map((k) => [k.id, k.count])).toEqual(expect.arrayContaining([['kp-foto', 1], [PHOTO_KIND, 1]]))
  })

  it('print as figure pages with their ink, named by media id – never as a form', () => {
    const out = build()
    expect(out.boardPages.map((p) => p.title)).toEqual(['Erste Führung'])
    const photos = out.planPages.filter((p) => p.photo)
    expect(photos.map((p) => [p.label, p.photo, p.annos.length])).toEqual([
      ['Tafel · Foto', { media: MEDIA }, 2],
      ['Tafel · Foto 2', {}, 0], // not uploaded yet: the server prints its placeholder line
    ])
  })

  it('leave the Rapport when «Fotos» is unticked', () => {
    expect(build({ tafelPages: { [PHOTO_KIND]: false } }).planPages.some((p) => p.photo)).toBe(false)
  })

  it('are left out of «Drucken» on the Tafel (v1)', () => {
    const out = tafelPrintPayload([ef, uploaded], { id: 'i1', title: 'Brand' }) as { boardPages: { title: string }[] }
    expect(out.boardPages.map((p) => p.title)).toEqual(['Erste Führung'])
  })
})
