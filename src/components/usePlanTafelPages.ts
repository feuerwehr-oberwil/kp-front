// The Tafel's pages on the Plan (docs/board-templates.md): «+ Seite» pre-filled from what the
// Einsatz knows, writing on a page, printing one or all as a PDF, removing one (a tombstone, one
// ↶ step, no ask – its toast takes it back) and landing on it again when ↶ brings it back, and PageUp / PageDown along the strip.
// Each act is ONE ↶ step on the Tafel's own stack. Lifted out of the Whiteboard (sweep A.1,
// 25.10.2026); which page this device looks at is lib/tafelPages · useTafelPage.
// A page with a problem section is drawn and printed as its VIEW (lib/problemLink · problemView),
// and an edit on it is split back to each problem's home – the page, another page, a checklist
// tick – as ONE ↶ step (`editPage`). A deletion by the bin says what went, with «Rückgängig».
// A PHOTO page (lib/tafelPhoto) is added and removed here too (`addPhotoPage`, `removePage`), and
// both can happen while a photo page's own sheet is open: then the board's writers are bound to
// THAT sheet, and the act goes through `tafelStep` onto `board['tafel']` instead.

import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import type { BoardAnno } from '../types'
import { fillTemplate } from '../lib/format'
import { toast } from '../lib/ui'
import { serverNow, serverNowIso } from '../lib/serverClock'
import { TAFEL_ID, findForms, formAnno, formDelta, newFormPage, pageTitles, type BoardFormData, type FormAnno } from '../lib/boardForm'
import { labelText, type BoardTemplate, type TemplatePage } from '../lib/boardTemplate'
import { SKIZZE, stepPage } from '../lib/tafelPages'
import { hasProblems, problemView, splitProblemEdit } from '../lib/problemLink'
import { isPhotoPage, newPhotoPage } from '../lib/tafelPhoto'
import type { TafelAct } from './TafelFormPage'
import { isTypingTarget } from '../lib/hotkeys'
import { newPlanStep, pushBoardPast, type BoardHistory, type useBoardDoc } from './useBoardDoc'
import type { PlanLogExtra, TafelPagesProps, TafelPhotoPort } from './Whiteboard'
import { keysFor } from '../lib/splitView'
import type { TafelPhotoRef } from '../types'

/** printing a Tafel page found no server (or could not even load its print module): offline */
class OfflineChunk extends Error {}

interface Args {
  /** the Tafel is the open sheet and has its pages (an Einsatz-Link session has none) */
  onTafel: boolean
  pages: FormAnno[]
  /** «Konzept», «Konzept 2» … (lib/boardForm · pageTitles) */
  titles: Map<string, string>
  /** the page this device looks at, and the way to another */
  page: string
  setPageSel: (page: string) => void
  readOnly: boolean
  tafel?: TafelPagesProps
  incidentId?: string
  add: (a: BoardAnno) => void
  patchCommit: ReturnType<typeof useBoardDoc>['patchCommit']
  /** the sheet's whole list, and one write of it as ONE ↶ step – an edit that changes two pages */
  annos: BoardAnno[]
  commit: ReturnType<typeof useBoardDoc>['commit']
  emit: (op: string, payload?: Record<string, unknown>) => void
  log: (icon: string, text: string, extra?: PlanLogExtra) => void
  onStepLabel?: (label: string) => void
  /** the open sheet is a photo page's (`board['tafel:foto:<id>']`), not the Tafel's own: a page
   *  act then writes `board['tafel']` through `photos` (see `tafelStep`) */
  photoSheet: boolean
  photos?: TafelPhotoPort
  /** the plan stacks and the one timeline, for that step (Whiteboard · setHist / onCheckpoint) */
  setHist: Dispatch<SetStateAction<BoardHistory>>
  onCheckpoint?: (planId: string, step: string) => void
  onStepEnd?: () => void
}

/** The Tafel's page acts; see the file header. */
export function usePlanTafelPages({ onTafel, pages, titles, page, setPageSel, readOnly, tafel, incidentId, add, patchCommit, annos, commit, emit, log, onStepLabel, photoSheet, photos, setHist, onCheckpoint, onStepEnd }: Args) {
  const TP = () => appConfig.copy.tafel
  /**
   * ⚠️ ONE ↶ step on `board['tafel']` while a photo page's sheet is open – the board's own writers
   * (`add`, `patchCommit`) are bound to that sheet. The step is checkpointed from the LIVE Tafel
   * sheet (`photos.sheetNow`, the store's), never from a render's copy, or its ↶ would take back
   * Skizze ink another device merged meanwhile; written functionally onto the live sheet; and laid
   * on the one timeline (`onCheckpoint`), the only way ↶ reaches a sheet that is not open
   * (workspace/usePlanStacks · planStepAt). The same three moves as useBoardDoc · commit.
   */
  const tafelStep = (fn: (sheet: BoardAnno[]) => BoardAnno[]) => {
    if (!photos) return
    const step = newPlanStep()
    const live = photos.sheetNow()
    setHist((m) => pushBoardPast(m, TAFEL_ID, live, step))
    onCheckpoint?.(TAFEL_ID, step)
    photos.write(fn)
    onStepEnd?.()
  }
  /** a page onto `board['tafel']` from where the open sheet's own `add` cannot reach it */
  const tafelAdd = (a: FormAnno) => {
    tafelStep((sheet) => [...sheet, a])
    emit('board.add', { id: a.id, anno: a, planId: TAFEL_ID })
  }
  /** «+ Seite»: the page, pre-filled from what the Einsatz knows — or the page itself, when it is
   *  already on the Tafel (one of each; a second «Erste Führung» would only split the record) */
  const addPage = (tpl: BoardTemplate, p: TemplatePage) => {
    // never a photo page: a station template may be called «kp-foto» with a page «foto» too
    const same = pages.filter((x) => !isPhotoPage(x) && x.form.tpl.id === tpl.id && x.form.page.id === p.id)
    // a page of its kind is there: go to it — unless the page may be added again (a second
    // Konzept, the next Rapport: owner, 10.10. evening), which makes a page of its own
    if (same.length && !p.repeatable) { setPageSel(same[0].id); return }
    if (readOnly || !tafel) return
    const a = formAnno(newFormPage(tpl, p, tafel.seed(), serverNowIso()))
    const title = same.length ? `${labelText(p.title)} ${same.length + 1}` : labelText(p.title)
    const line = fillTemplate(TP().pageAdded, { page: title })
    onStepLabel?.(line)
    // from a photo sheet the board's own `add` writes the photo's ink sheet, not the Tafel
    if (photoSheet) tafelAdd(a)
    else add(a)
    log('doc', line, { subjectId: a.id })
    setPageSel(a.id)
  }
  /** «+ Seite › Foto …»: a photo page naming `photo` (lib/tafelPhoto), numbered like a repeatable
   *  page («Foto 2»), opened on its own sheet – from the Skizze, a form page or a photo sheet.
   *  ⚠️ Always onto the LIVE Tafel (`tafelAdd`): a camera or library pick lands seconds after the
   *  tap (thumbnail, position, maybe the position ask), and a write from that tap's render would
   *  drop every stroke and page merged in between. */
  const addPhotoPage = (photo: TafelPhotoRef) => {
    if (readOnly || !tafel || !photos) return
    const a = formAnno(newPhotoPage(photo, serverNowIso()))
    const n = findForms(photos.sheetNow()).filter(isPhotoPage).length
    const line = fillTemplate(TP().pageAdded, { page: n ? `${TP().photoTitle} ${n + 1}` : TP().photoTitle })
    onStepLabel?.(line)
    tafelAdd(a)
    acted.current.add(a.id)
    log('doc', line, { subjectId: a.id })
    setPageSel(a.id)
  }
  /** what a page is drawn from: its problem sections with every problem of the Einsatz */
  const source = tafel?.problems?.source
  const viewOf = (a: FormAnno) => problemView(a, pages, source)
  /**
   * A page was written on. `next` is the page as DRAWN (`viewOf`): a problem page's edit is split
   * (lib/problemLink · splitProblemEdit) into this page, the other pages it changed and the ticks
   * it changed – all of it ONE ↶ step (the board's one write, the Checklisten's one, grouped).
   * `act`: the edit was a deletion by the bin – the ↶ caption says what went (no toast, owner
   * pick 28, 17.11.2026: ↶ brings it back), and that a checklist tick went with it.
   */
  const editPage = (id: string, next: BoardFormData, act?: TafelAct) => {
    if (readOnly) return
    const a = pages.find((p) => p.id === id)
    const words = act && (act.removed.trim() ? fillTemplate(TP().rowDeleted, { text: shortWords(act.removed) }) : TP().rowDeletedEmpty)
    const label = words ?? fillTemplate(TP().pageEdited, { page: titles.get(id) ?? labelText(next.page.title) })
    // the audit row names the cells that changed, never the whole page again (review of #338)
    const audit = (prev: BoardFormData | undefined, f: BoardFormData) => ({ form: { page: f.page.id, delta: prev ? formDelta(prev, f) : [] } })
    if (!a || !hasProblems(a.form)) {
      onStepLabel?.(label)
      patchCommit(id, { form: next }, audit(a?.form, next))
      return
    }
    const split = splitProblemEdit(a, viewOf(a), next, pages, source, serverNow())
    onStepLabel?.(words && split.unticked.length ? fillTemplate(TP().rowDeletedTick, { text: shortWords(split.unticked[0]) }) : label)
    const end = tafel?.history?.group() ?? (() => {})
    try {
      if (!split.others.size) patchCommit(id, { form: split.form }, audit(a.form, split.form))
      else {
        const forms = new Map([[id, split.form], ...split.others])
        commit(annos.map((x) => (forms.has(x.id) && x.kind === 'form' ? { ...x, form: forms.get(x.id) } : x)))
        for (const [pid, f] of forms) emit('board.edit', { id: pid, ...audit(pages.find((p) => p.id === pid)?.form, f), planId: TAFEL_ID })
      }
      if (split.ticks.length) tafel?.problems?.writeTicks(split.ticks)
    } finally { end() }
  }
  /** «Drucken» on a page (owner): this page or all of them as a PDF — the server draws the
   *  paper (lib/tafelPrint, loaded on the tap); offline that is said calmly, never an error */
  const [printing, setPrinting] = useState(false)
  const printPages = async (list: FormAnno[]) => {
    if (!incidentId || printing || !list.length) return
    setPrinting(true)
    try {
      const { printTafelPages, TafelPrintOffline } = await import('../lib/tafelPrint').catch(() => { throw new OfflineChunk() })
      try {
        await printTafelPages(list.map((a) => ({ ...a, form: viewOf(a) })), { id: incidentId, title: tafel?.title?.() ?? '' }, tafel?.scene, () => pageTitles(pages), tafel?.pendenzen?.timeline)
      } catch (e) {
        if (e instanceof TafelPrintOffline) throw new OfflineChunk()
        throw e
      }
    } catch (e) {
      if (e instanceof OfflineChunk) toast(TP().printOffline, { icon: 'warn' })
      else toast(TP().printFailed, { icon: 'warn', tone: 'fail' })
    } finally {
      setPrinting(false)
    }
  }
  /** «Seite entfernen» — at once, written on or not, no toast: the ↶ «Seite «…» entfernt» takes
   *  back the one step that holds everything on it (the delete rule, lib/removal) */
  const removePage = (id: string) => {
    const a = pages.find((x) => x.id === id)
    if (!a || readOnly) return
    const name = titles.get(a.id) ?? labelText(a.form.page.title)
    const line = fillTemplate(TP().pageRemoved, { page: name })
    onStepLabel?.(line)
    // a TOMBSTONE, not a deletion (re-review of #338): a device still writing on the page must be
    // able to tell whether its writing came after this (lib/mergeWorkspace · resolveTactical).
    // One ↶ step like any edit; findForms no longer shows, prints or offers it. A photo page's
    // ink stays on its own sheet, untouched: ↶ brings the page back with all of it.
    const gone = { form: { ...a.form, removedAt: serverNow() } }
    const audit = { form: { page: a.form.page.id, removed: true } }
    if (photoSheet) {
      tafelStep((sheet) => sheet.map((x) => (x.id === a.id ? { ...x, ...gone } : x)))
      emit('board.edit', { id: a.id, ...audit, planId: TAFEL_ID })
    } else patchCommit(a.id, gone, audit)
    if (isPhotoPage(a)) acted.current.add(a.id)
    log('trash', line, { subjectId: a.id })
    removedPage.current = a.id
    setPageSel(SKIZZE)
  }
  // …and when ↶ brings it back, the operator lands on it again rather than hunting the strip.
  // A PHOTO page this device added or removed lands the same way every time ↶ / ↷ brings it back,
  // whichever sheet is open: that step is restored off the open board (usePlanStacks ·
  // planStepAt), where the board's onRestore never hears of it. Another device's pages never move
  // this one – they are not in `acted`.
  const removedPage = useRef<string | null>(null)
  const acted = useRef(new Set<string>())
  const shown = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const now = new Set(pages.map((p) => p.id))
    const back = removedPage.current
    if (back && now.has(back)) { removedPage.current = null; setPageSel(back); return }
    // off the Tafel the strip has no pages: coming back is not a page coming back
    if (!onTafel) return
    const photoBack = [...acted.current].find((id) => now.has(id) && !shown.current.has(id))
    shown.current = now
    if (photoBack) setPageSel(photoBack)
  }, [pages, setPageSel, onTafel])
  // PageUp / PageDown walk the strip while no field has the keyboard (no swipe: that pans)
  useEffect(() => {
    if (!onTafel) return
    const order = [SKIZZE, ...pages.map((p) => p.id)]
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'PageUp' && e.key !== 'PageDown') || e.metaKey || e.ctrlKey || e.altKey) return
      if (!keysFor('page') || isTypingTarget(document.activeElement)) return
      e.preventDefault()
      setPageSel(stepPage(order, page, e.key === 'PageDown' ? 1 : -1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onTafel, pages, page, setPageSel])

  return { addPage, addPhotoPage, editPage, viewOf, printPages, printing, removePage }
}

/** a deleted entry's words as a toast names them: the first line, about forty characters */
const shortWords = (text: string) => {
  const line = text.trim().split('\n')[0]
  return line.length > 42 ? `${line.slice(0, 40).trimEnd()} …` : line
}
