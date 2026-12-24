// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUndoTimeline } from '../lib/undoTimeline'
import { formAnno, TAFEL_ID } from '../lib/boardForm'
import { pickedTafelPage, resetTafelPageMemory } from '../lib/tafelPages'
import { newPhotoPage, photoSheetId } from '../lib/tafelPhoto'
import { pushBoardPast } from '../components/useBoardDoc'
import type { BoardDoc } from '../types'
import { usePlanStacks } from './usePlanStacks'

afterEach(resetTafelPageMemory)

const ref = <T,>(current: T) => ({ current })

// sweep 03.12.2026, sign-off 8 block 14: the open Plan lands on a photo page its ↶ brings back
// (usePlanTafelPages); with the Plan closed nothing did, and the Tafel opened on the Skizze
describe('usePlanStacks · ↶ that brings a photo page back while the Plan is closed', () => {
  it('puts this device on that page – and leaves the open Plan to land by itself', () => {
    const page = formAnno(newPhotoPage({ row: 'j1' }, '2026-12-05T10:00:00.000Z'))
    const removed = { ...page, form: { ...page.form, removedAt: Date.now() } }
    const board: BoardDoc = { [TAFEL_ID]: [removed] }
    const undoHist = createUndoTimeline()
    const planHist = { undo: vi.fn(() => true), redo: vi.fn(() => true) }
    const { result } = renderHook(() => usePlanStacks({
      undoHist, histStep: (moved) => moved, beginSheetStep: vi.fn(), endSheetStep: vi.fn(), setBoard: vi.fn(),
      boardRef: ref(board), activePlanIdRef: ref(TAFEL_ID), planLabelRef: ref(() => 'Tafel'),
      planStepLabelRef: ref(null), stepLabelRef: ref(null), planStepLinkRef: ref(null), shownBuilding: null, incidentId: 'e1',
    }))
    // the removal's step: the sheet as it stood before, then the report (useBoardDoc · pushPast)
    const remove = (step: string) => {
      act(() => { result.current.setPlanHistory((m) => pushBoardPast(m, TAFEL_ID, [page], step)) })
      act(() => { result.current.rememberPlanStep(TAFEL_ID, step) })
    }
    // the Plan open on the Tafel: its own history takes the step, and its pages land themselves
    result.current.planHist.current = planHist
    remove('s1')
    act(() => { undoHist.undo() })
    expect(planHist.undo).toHaveBeenCalledWith('s1')
    expect(pickedTafelPage('e1')).toBeNull()
    // the Plan closed
    result.current.planHist.current = null
    remove('s2')
    act(() => { undoHist.undo() })
    expect(pickedTafelPage('e1')).toBe(page.id)
  })

  it('moves a Plan left on another photo page\'s sheet onto the page it brings back', () => {
    const page = formAnno(newPhotoPage({ row: 'j1' }, '2026-12-05T10:00:00.000Z'))
    const other = formAnno(newPhotoPage({ row: 'j2' }, '2026-12-05T10:01:00.000Z'))
    const removed = { ...page, form: { ...page.form, removedAt: Date.now() } }
    const undoHist = createUndoTimeline()
    const setActivePlanId = vi.fn()
    const { result } = renderHook(() => usePlanStacks({
      undoHist, histStep: (moved) => moved, beginSheetStep: vi.fn(), endSheetStep: vi.fn(), setBoard: vi.fn(),
      boardRef: ref({ [TAFEL_ID]: [removed, other] }), activePlanIdRef: ref(photoSheetId(other.id)), planLabelRef: ref(() => 'Tafel'),
      planStepLabelRef: ref(null), stepLabelRef: ref(null), planStepLinkRef: ref(null), shownBuilding: null, incidentId: 'e1', setActivePlanId,
    }))
    act(() => { result.current.setPlanHistory((m) => pushBoardPast(m, TAFEL_ID, [page, other], 's1')) })
    act(() => { result.current.rememberPlanStep(TAFEL_ID, 's1') })
    act(() => { undoHist.undo() })
    expect(pickedTafelPage('e1')).toBe(page.id)
    expect(setActivePlanId).toHaveBeenCalledWith(photoSheetId(page.id))
  })
})

// 23.12.2026: «Modul 1» is every building's – the old sheet's snapshot on the new building's plan
// would put the castle's marks on the school's and take the school's away
it('a step on the old building’s Modul 1 is lost once another building is shown, and stands again with it', () => {
  const undoHist = createUndoTimeline(), setBoard = vi.fn(), refs = { step: ref<string | null>(null), plan: ref<string | null>(null), link: ref(null) }
  const { result, rerender } = renderHook(({ shown }) => usePlanStacks({
    undoHist, histStep: (moved) => moved, beginSheetStep: vi.fn(), endSheetStep: vi.fn(), setBoard,
    boardRef: ref({}), activePlanIdRef: ref('modul1'), planLabelRef: ref(() => 'Modul 1'),
    planStepLabelRef: refs.plan, stepLabelRef: refs.step, planStepLinkRef: refs.link, shownBuilding: shown,
  }), { initialProps: { shown: 'castle' } })
  const draw = (step: string) => {
    act(() => { result.current.setPlanHistory((m) => pushBoardPast(m, 'modul1', [], step)) })
    act(() => { result.current.rememberPlanStep('modul1', step) })
  }
  draw('s1')
  draw('s2')
  const castles = result.current.rememberPlanStep
  rerender({ shown: 'school' })
  act(() => { undoHist.undo() })
  // …also the step of a line the switch itself settled: it was drawn in the castle's last render
  act(() => { result.current.setPlanHistory((m) => pushBoardPast(m, 'modul1', [], 'settled')) })
  act(() => { castles('modul1', 'settled') })
  act(() => { undoHist.undo() })
  expect(setBoard).not.toHaveBeenCalled()
  draw('s3')
  act(() => { undoHist.undo() })
  expect(setBoard).toHaveBeenCalledTimes(1)
})
