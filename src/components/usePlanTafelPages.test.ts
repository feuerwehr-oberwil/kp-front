// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useReducer } from 'react'
import { TAFEL_ID, findForms, formAnno, pageTitles } from '../lib/boardForm'
import { createUndoTimeline } from '../lib/undoTimeline'
import { newPhotoPage, photoSheetId } from '../lib/tafelPhoto'
import { BUNDLED_TEMPLATES } from '../lib/boardTemplates'
import type { BoardTemplate } from '../lib/boardTemplate'
import { usePlanStacks } from '../workspace/usePlanStacks'
import { usePlanTafelPages } from './usePlanTafelPages'
import type { BoardAnno, BoardDoc } from '../types'

// A page act made while a photo page's OWN sheet is open (lib/tafelPhoto) writes `board['tafel']`,
// a sheet that is not open: it must still be ONE ↶ step, and that step must not take back what
// another device merged onto the Skizze before it.

const stroke = (id: string): BoardAnno => ({ id, kind: 'draw', pts: [[0.1, 0.1], [0.2, 0.2]] })

/** the store, as useObjectStore keeps it: written at once, read live, a render after */
function fixture(board: BoardDoc, open: string) {
  const store = { board }
  const undoHist = createUndoTimeline()
  const add = vi.fn()
  const emit = vi.fn()
  const setPageSel = vi.fn()
  const h = renderHook(() => {
    const [, rerender] = useReducer((n: number) => n + 1, 0)
    const setBoard = (u: BoardDoc | ((b: BoardDoc) => BoardDoc)) => {
      store.board = typeof u === 'function' ? u(store.board) : u
      rerender()
    }
    const ref = <T,>(current: T) => ({ current })
    const stacks = usePlanStacks({
      undoHist, histStep: (moved) => moved, beginSheetStep: () => {}, endSheetStep: () => {}, setBoard,
      boardRef: { get current() { return store.board } }, activePlanIdRef: ref(open), planLabelRef: ref(() => 'Tafel'),
      planStepLabelRef: ref(null), stepLabelRef: ref(null), planStepLinkRef: ref(null), shownBuilding: null,
    })
    const tafel = store.board[TAFEL_ID] ?? []
    const pages = usePlanTafelPages({
      onTafel: true, pages: findForms(tafel), titles: pageTitles(tafel), page: open, setPageSel, readOnly: false,
      tafel: { seed: () => ({}) }, add, patchCommit: vi.fn(), annos: store.board[open] ?? [], commit: vi.fn(), emit, log: () => {},
      onStepLabel: stacks.onPlanStepLabel, photoSheet: true,
      photos: {
        sheet: tafel, sheetNow: () => store.board[TAFEL_ID] ?? [],
        write: (fn) => setBoard((b) => ({ ...b, [TAFEL_ID]: fn(b[TAFEL_ID] ?? []) })),
        open: () => {}, background: () => ({ state: 'pending' }), take: async () => 'j', uploaded: () => [],
      },
      setHist: stacks.setPlanHistory, onCheckpoint: stacks.rememberPlanStep, onStepEnd: stacks.endPlanStep,
    })
    return { pages, merge: (planId: string, a: BoardAnno) => setBoard((b) => ({ ...b, [planId]: [...(b[planId] ?? []), a] })) }
  })
  return { store, undoHist, add, emit, setPageSel, h }
}

describe('a page act from a photo sheet', () => {
  it('«+ Seite › Foto» is one ↶ step on the Tafel; a Skizze stroke merged before it survives ↶', () => {
    const first = formAnno(newPhotoPage({ row: 'j0' }, '2026-12-05T09:00:00.000Z'))
    const sheet = photoSheetId(first.id)
    const f = fixture({ [TAFEL_ID]: [first], [sheet]: [] }, sheet)
    act(() => {
      // another device's stroke lands; the tap is handled by the render from before it
      f.h.result.current.merge(TAFEL_ID, stroke('s1'))
      f.h.result.current.pages.addPhotoPage({ row: 'j1' })
    })
    expect(f.add).not.toHaveBeenCalled() // the open sheet's writer is the photo sheet's
    const added = findForms(f.store.board[TAFEL_ID]).map((a) => a.id)
    expect(added).toHaveLength(2)
    expect(f.emit).toHaveBeenCalledWith('board.add', expect.objectContaining({ id: added[1], planId: TAFEL_ID }))
    expect(f.undoHist.entries().past).toHaveLength(1)

    act(() => { f.undoHist.undo() })
    expect(f.store.board[TAFEL_ID].map((a) => a.id)).toEqual([first.id, 's1'])
    act(() => { f.undoHist.redo() })
    expect(findForms(f.store.board[TAFEL_ID]).map((a) => a.id)).toEqual(added)
  })

  it('«Seite entfernen» is one ↶ step, and ↶ brings the page back with all its ink', () => {
    const page = formAnno(newPhotoPage({ row: 'j1' }, '2026-12-05T09:00:00.000Z'))
    const sheet = photoSheetId(page.id)
    const f = fixture({ [TAFEL_ID]: [page], [sheet]: [stroke('i1')] }, sheet)
    act(() => { f.h.result.current.merge(sheet, stroke('i2')) }) // ink drawn just before
    act(() => { f.h.result.current.pages.removePage(page.id) })
    expect(findForms(f.store.board[TAFEL_ID])).toEqual([])
    expect(f.emit).toHaveBeenCalledWith('board.edit', expect.objectContaining({ id: page.id, planId: TAFEL_ID }))
    expect(f.undoHist.entries().past).toHaveLength(1)

    act(() => { f.undoHist.undo() })
    expect(findForms(f.store.board[TAFEL_ID]).map((a) => a.id)).toEqual([page.id])
    expect(f.store.board[sheet].map((a) => a.id)).toEqual(['i1', 'i2'])
  })

  it('↷ bringing back a photo page this device added lands on it; another device’s page never moves it', () => {
    const first = formAnno(newPhotoPage({ row: 'j0' }, '2026-12-05T09:00:00.000Z'))
    const sheet = photoSheetId(first.id)
    const f = fixture({ [TAFEL_ID]: [first], [sheet]: [] }, sheet)
    act(() => { f.h.result.current.pages.addPhotoPage({ row: 'j1' }) })
    const added = findForms(f.store.board[TAFEL_ID])[1].id
    act(() => { f.undoHist.undo() })
    f.setPageSel.mockClear()
    act(() => { f.undoHist.redo() })
    expect(f.setPageSel).toHaveBeenCalledWith(added)
    f.setPageSel.mockClear()
    act(() => { f.h.result.current.merge(TAFEL_ID, formAnno(newPhotoPage({ row: 'j9' }, '2026-12-05T09:05:00.000Z'))) })
    expect(f.setPageSel).not.toHaveBeenCalled()
  })

  it('a station page with a photo page’s very ids («kp-foto» / «foto») is added, not mistaken for it', () => {
    const FKS = BUNDLED_TEMPLATES[0]
    const station: BoardTemplate = { ...FKS, id: 'kp-foto', pages: [{ ...FKS.pages[0], id: 'foto', title: 'Fotodoku', repeatable: false }] }
    const photo = formAnno(newPhotoPage({ row: 'j0' }, '2026-12-05T09:00:00.000Z'))
    const f = fixture({ [TAFEL_ID]: [photo] }, photoSheetId(photo.id))
    act(() => { f.h.result.current.pages.addPage(station, station.pages[0]) })
    const forms = findForms(f.store.board[TAFEL_ID])
    expect(forms).toHaveLength(2)
    expect(f.setPageSel).toHaveBeenCalledWith(forms[1].id)
  })
})
