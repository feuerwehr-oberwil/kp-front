// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { TAFEL_ID, findForms, formAnno, pageTitles, type FormAnno } from './boardForm'
import { isUsableSection } from './boardTemplate'
import { mergeWorkspace } from './mergeWorkspace'
import { sanitizeWorkspace } from './workspace'
import { viewsOf, type TacticalObject } from './tacticalObjects'
import {
  isPhotoPage, isPhotoSheet, newPhotoPage, photoOf, photoPageSrc, photoPlanDocs, photoSheetId, uploadedPhotos,
  usePhotoPlanDocs, useTafelPhotoSheet,
} from './tafelPhoto'
import type { BoardAnno, TimelineEvent } from '../types'

const AT = '2026-12-05T10:00:00.000Z'
const photoAnno = (row: string, media?: string, at = AT): FormAnno => formAnno(newPhotoPage({ row, ...(media ? { media } : {}) }, at))
const row = (id: string, photos: string[] = [], at = AT): TimelineEvent => ({ id, t: '10:00', at, icon: 'photo', text: 'Foto', kind: 'photo', photoUrls: photos })
const M1 = '0b5c7e1a-1111-4aaa-8bbb-000000000001'
const M2 = '0b5c7e1a-1111-4aaa-8bbb-000000000002'
const none = () => undefined

describe('a Tafel photo page', () => {
  it('is a page like any other: «Foto», «Foto 2» in the order added, and it names its picture', () => {
    const a = photoAnno('j1', undefined, '2026-12-05T10:00:00.000Z')
    const b = photoAnno('j2', M2, '2026-12-05T10:01:00.000Z')
    expect([...pageTitles([a, b]).values()]).toEqual(['Foto', 'Foto 2'])
    expect(photoOf(a.form)).toEqual({ row: 'j1' })
    expect(photoOf(b.form)).toEqual({ row: 'j2', media: M2 })
    expect([a, b].map(isPhotoPage)).toEqual([true, true])
  })

  it('shows the rendition of its own picture, else of its row’s one uploaded picture', () => {
    expect(photoPageSrc({ row: 'j1', media: M1 }, [], none)).toEqual({ src: `/api/media/${M1}/page` })
    expect(photoPageSrc({ row: 'j1' }, [row('j1', [`/api/media/${M2}`])], none)).toEqual({ src: `/api/media/${M2}/page` })
  })

  it('uses the queued bytes until the server rendition is available', () => {
    const image = new Blob(['prepared'])
    expect(photoPageSrc({ row: 'j1' }, [], none, () => image)).toEqual({ blob: image })
    expect(photoPageSrc({ row: 'j1', media: M1 }, [], none, () => image)).toEqual({ src: `/api/media/${M1}/page` })
    // refused by the server: this device still shows it, and knows what to say if it cannot
    expect(photoPageSrc({ row: 'j1' }, [], () => 'failed', () => image)).toEqual({ blob: image, failed: true })
  })

  it('says why there is no picture yet: uploading, the upload gave up, the row holds none', () => {
    // the row has not reached this device yet, or its picture is still a local blob
    expect(photoPageSrc({ row: 'j1' }, [], none)).toEqual({ state: 'pending' })
    expect(photoPageSrc({ row: 'j1' }, [row('j1', ['blob:local'])], () => 'pending')).toEqual({ state: 'pending' })
    expect(photoPageSrc({ row: 'j1' }, [row('j1', ['blob:local'])], () => 'failed')).toEqual({ state: 'failed' })
    expect(photoPageSrc({ row: 'j1' }, [row('j1')], none)).toEqual({ state: 'missing' })
  })

  it('gets a sheet for its ink while it lives, named beside the Tafel – a removed page has none', () => {
    const a = photoAnno('j1', undefined, '2026-12-05T10:00:00.000Z')
    const b = photoAnno('j2', M2, '2026-12-05T10:01:00.000Z')
    const gone = { ...a, form: { ...a.form, removedAt: 9_000 } }
    const docs = photoPlanDocs([gone, b], 'Tafel')
    expect(docs.map((d) => [d.id, d.code, d.photo, d.tafelPage, d.imageUrl])).toEqual([
      [photoSheetId(b.id), 'Tafel · Foto', { row: 'j2', media: M2 }, b.id, ''],
    ])
    expect(isPhotoSheet(docs[0].id)).toBe(true)
    expect(isPhotoSheet(TAFEL_ID)).toBe(false)
    // a Präsentationsmodus plan id (backend/app/api/presentation.py)
    expect(docs[0].id).toMatch(/^[A-Za-z0-9_:.-]{1,120}$/)
  })

  it('keeps one catalog identity while a Skizze stroke changes the Tafel', () => {
    const p = photoAnno('j1')
    const stroke: BoardAnno = { id: 's1', kind: 'draw', pts: [[0.1, 0.1], [0.2, 0.2]] }
    const h = renderHook(({ t }) => usePhotoPlanDocs(t, 'Tafel'), { initialProps: { t: [p] as BoardAnno[] } })
    const first = h.result.current
    h.rerender({ t: [p, stroke] })
    expect(h.result.current).toBe(first)
  })

  it('«Foto aus dem Verlauf» offers the uploaded pictures only, newest first', () => {
    const rows = [row('j1', [`/api/media/${M1}`], '2026-12-05T09:00:00.000Z'), row('j2', ['blob:x', `/api/media/${M2}`], '2026-12-05T09:30:00.000Z')]
    expect(uploadedPhotos(rows)).toEqual([
      { row: 'j2', media: M2, url: `/api/media/${M2}` },
      { row: 'j1', media: M1, url: `/api/media/${M1}` },
    ])
  })
})

// HARD RULE (TASK-photo-b): an older build keeps a photo page and its ink. Neither the load gate,
// the merge nor the section gate knows photo pages – this runs exactly the paths an older build runs.
describe('a build without photo pages keeps one, and its ink', () => {
  const sheetObj = (planId: string, a: BoardAnno): TacticalObject => ({ id: a.id, sheet: { planId, anno: a } })
  const json = <T,>(v: T): Record<string, unknown> => JSON.parse(JSON.stringify(v))

  it('edits the Skizze, merges, reloads: the page, its title and the ink on its sheet are all there', () => {
    const page = photoAnno('j1', M1)
    const ink: BoardAnno = { id: 'i1', kind: 'draw', pts: [[0.3, 0.3], [0.6, 0.4]] }
    const base = { objects: [sheetObj(TAFEL_ID, page), sheetObj(photoSheetId(page.id), ink)] }
    // the older device draws on the Skizze; this device writes nothing meanwhile
    const stroke: BoardAnno = { id: 's1', kind: 'draw', pts: [[0.1, 0.1], [0.2, 0.2]] }
    const theirs = { objects: [...base.objects, sheetObj(TAFEL_ID, stroke)] }
    const merged = mergeWorkspace(json(base), json(base), json(theirs))
    const g = sanitizeWorkspace(json(merged))
    expect(g.dropped).toBe(0)
    const board = viewsOf(g.ws?.objects ?? []).board
    expect(board[TAFEL_ID]).toEqual([page, stroke])
    expect(board[photoSheetId(page.id)]).toEqual([ink])
    // listed by its title, its section simply not drawn
    expect(findForms(board[TAFEL_ID]).map((a) => a.id)).toEqual([page.id])
    expect(pageTitles(board[TAFEL_ID]).get(page.id)).toBe('Foto')
    expect(page.form.page.sections.map(isUsableSection)).toEqual([false])
  })
})

describe('the open sheet follows this device’s Tafel page', () => {
  const PHOTO = 'fm-photo'
  const ids = new Set([PHOTO])
  const setup = (p: { activeId: string; photoPage?: string; picked: string; open?: boolean }) => {
    const setPicked = vi.fn()
    const open = vi.fn()
    const h = renderHook(() => useTafelPhotoSheet({
      activeId: p.activeId, photoPage: p.photoPage, picked: p.picked, setPicked, photoPageIds: ids, open: p.open === false ? undefined : open,
    }))
    return { goPage: h.result.current, setPicked, open }
  }

  it('going to a photo page opens its sheet; going back to the Skizze opens the Tafel', () => {
    const a = setup({ activeId: TAFEL_ID, picked: 'skizze' })
    a.goPage(PHOTO)
    expect(a.setPicked).toHaveBeenCalledWith(PHOTO)
    expect(a.open).toHaveBeenCalledWith(photoSheetId(PHOTO))
    const b = setup({ activeId: photoSheetId(PHOTO), photoPage: PHOTO, picked: PHOTO })
    b.goPage('skizze')
    expect(b.open).toHaveBeenCalledWith(TAFEL_ID)
  })

  it('a photo page picked while the Tafel is open (↶, a presenter followed) opens its sheet', () => {
    expect(setup({ activeId: TAFEL_ID, picked: PHOTO }).open).toHaveBeenCalledWith(photoSheetId(PHOTO))
  })

  it('a photo sheet opened from elsewhere becomes this device’s page', () => {
    const a = setup({ activeId: photoSheetId(PHOTO), photoPage: PHOTO, picked: 'skizze' })
    expect(a.setPicked).toHaveBeenCalledWith(PHOTO)
  })
})
