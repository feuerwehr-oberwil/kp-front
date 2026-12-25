// Removing objects from the Plan: «Entfernen» with the Leitungen coupled to the object let go where
// they stand (lib/lineAttachments · detachEnds — the Karte's useMapActions · deleteEntity runs the
// same fold), «Marker und Spur löschen», the Mehrfach group delete, and the Delete key. Each act
// is ONE ↶ step and ONE Verlauf row: the delete rule (lib/removal) – it goes at once, no toast, and
// the ↶ names what went. It asks only when Leitungen hang on the object (or the
// group) – «TLF hat 2 Leitungen» · [Nur Symbol] [Mit Leitungen] [Abbrechen], owner 14.11.2026,
// the Karte's card (`askJoinedLines`). What the card asked about must still stand when it is
// answered: the removal then goes on in the latest render, on the sheet as it is now, or writes
// nothing (UX sweep 29.11.2026). Delete/Backspace acts only under Auswahl. Lifted out of the
// Whiteboard (sweep A.1, 25.10.2026).

import { useEffect } from 'react'
import type React from 'react'
import type { BoardAnno } from '../types'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import { askJoinedLines, removedText, withLinesText, type JoinedAnswer } from '../lib/removal'
import { detachEnds, linesOnObjects, wireFreed } from '../lib/lineAttachments'
import { annoLogName } from '../lib/drawingEdit'
import type { useBoardDoc } from './useBoardDoc'
import type { PlanLogExtra } from './Whiteboard'
import { keyOwnedElsewhere } from '../lib/hotkeys'
import { keysFor } from '../lib/splitView'
import { useLatest } from '../lib/useLatest'

interface Args {
  readOnly: boolean
  /** the armed tool: the Delete key removes only under Auswahl (`'pan'`) – a selection hidden
   *  under an armed tool is never its target */
  tool: string
  annos: BoardAnno[]
  /** the annos with every attached line end resolved to where it sits on screen now */
  renderAnnos: BoardAnno[]
  selId: string | null
  setSelId: (id: string | null) => void
  selIds: string[]
  setSelIds: React.Dispatch<React.SetStateAction<string[]>>
  /** what the selection bar is pointed at (useWbSelectionBar) — the Delete key reaches for it */
  barIds: string[]
  /** one anno off the sheet — one ↶ step (useBoardDoc · remove) */
  remove: ReturnType<typeof useBoardDoc>['remove']
  commit: (next: BoardAnno[]) => void
  emit: (op: string, payload?: Record<string, unknown>) => void
  log: (icon: string, text: string, extra?: PlanLogExtra) => void
  /** the next plan step's ↶ caption — a removal names itself (Whiteboard · Props.onStepLabel) */
  onStepLabel?: (label: string) => void
  activeId: string
  /** arm / disarm the incident writing this chip's ghost trail deleted (Whiteboard · Props.onTrailDrop) */
  onTrailDrop?: (annoId: string, on: boolean) => void
}

/** The Plan's removals; see the file header. Called where the Delete key's listener always
 *  registered, below the selection bar. */
export function usePlanRemoval({ readOnly, tool, annos, renderAnnos, selId, setSelId, selIds, setSelIds, barIds, remove, commit, emit, log, onStepLabel, activeId, onTrailDrop }: Args) {
  // ⚠️ A trail no longer LOCKS its chip (18.09.2026). The record is protected by outliving the
  // marker instead: a removed chip's recorded positions move into a ghost trail the incident
  // owns (lib/truppTrails · reconcileGhostTrails, driven from IncidentWorkspace), so the trash
  // always does the one thing it says and the searched area is still on the sheet afterwards.
  /**
   * «Entfernen» on the plan writes the Karte's removal row (review item 21b, 24.09.2026) —
   * «{name} gelöscht» (`log.objectDeleted`), named the way the Karte names the same object
   * (lib/drawingEdit · annoLogName) and carrying it as its SUBJECT, never as a jump target: the
   * object is gone. It used to write nothing for a single object, so a Feuer deleted on the EG
   * left no trace in the Verlauf at all. ONE act, ONE row: the store fold writes none, and a
   * group of several keeps its «n Objekte vom Plan gelöscht». An empty Notiz writes none, as on
   * the Karte.
   */
  const logRemoved = (a: BoardAnno) => {
    const name = annoLogName(a)
    if (name == null) return
    log('close', fillTemplate(appConfig.copy.log.objectDeleted, { name }), { subjectId: a.id })
  }

  /** the ↶ caption — the Karte's words for the same object (useMapActions · deleteEntity):
   *  its removal row, «Notiz entfernt» for a note, and the Leitungen it set loose */
  const removedLine = (a: BoardAnno, freed: number) => removedText(a.kind === 'text'
    ? appConfig.copy.removedToast.note
    : fillTemplate(appConfig.copy.log.objectDeleted, { name: annoLogName(a) ?? appConfig.copy.entities.fallbackObjectName }), freed)
  /** the bare name the joined-lines card and its «Mit Leitungen» sentence use – the Karte's too */
  const joinedName = (a: BoardAnno) => (a.kind === 'text'
    ? appConfig.copy.removedToast.noteWhat
    : annoLogName(a) ?? appConfig.copy.entities.fallbackObjectName)

  /** The ONE write of a removal of several annos: every line end outside `removable` that hung on
   *  one lets go where it stands on screen now. One ↶ step; `sentence` is the ↶ caption, given
   *  the count of lines set loose; `logIt` writes the one Verlauf row. */
  const removeMany = (removable: string[], sentence: (freed: number) => string, logIt: () => void) => {
    // the lines OUTSIDE the removal that hung on it, and now stand loose — the ↶ caption counts them
    const freed = annos.filter((a) => !removable.includes(a.id) && [a.startAttachment, a.endAttachment].some((rel) => rel && removable.includes(rel.target.id))).length
    onStepLabel?.(sentence(freed))
    commit(annos.filter((a) => !removable.includes(a.id)).map((a) => {
      if (!a.pts?.length) return a
      const out = detachEnds({ ...a, points: a.pts }, (endpoint, rel, pts) => {
        if (!removable.includes(rel.target.id)) return null
        const resolvedSource = renderAnnos.find((x) => x.id === a.id)?.pts
        return resolvedSource?.[endpoint === 'start' ? 0 : resolvedSource.length - 1] ?? pts[endpoint === 'start' ? 0 : pts.length - 1]
      })
      return out ? { ...a, pts: out.points, ...out.freed } : a
    }))
    removable.forEach((id) => emit('board.delete', { id, planId: activeId }))
    setSelIds((ids) => ids.filter((id) => !removable.includes(id)))
    setSelId(null)
    logIt()
  }

  /** The removal of `target` once its card (if any) is answered – on this render's sheet. */
  const finishOne = (target: BoardAnno, answer: JoinedAnswer, text?: string): boolean => {
    if (answer === 'with') {
      const joined = linesOnObjects(annos, [target.id])
      const name = joinedName(target)
      const row = withLinesText(name, joined.length)
      removeMany([target.id, ...joined.map((a) => a.id)], (freed) => removedText(row, freed), () => log('close', row, { subjectId: target.id }))
      return true
    }
    const affected = annos.flatMap((a) => (['start', 'end'] as const).flatMap((endpoint) => {
      const rel = endpoint === 'start' ? a.startAttachment : a.endAttachment
      return rel && ((rel.target.kind === 'object' && rel.target.id === target.id) || (rel.target.kind === 'line' && rel.target.id === target.id)) ? [{ a, endpoint, rel }] : []
    }))
    const changed = new Set(affected.map((x) => x.a.id))
    const line = text ?? removedLine(target, changed.size)
    onStepLabel?.(line)
    if (!affected.length) {
      remove(target.id)
      logRemoved(target)
      return true
    }
    // each coupled end lets go where it stands on screen now (lib/lineAttachments · detachEnds) —
    // the ONE fold the commit and the per-line audit events below both read
    const detached = (a: BoardAnno) => detachEnds({ ...a, points: a.pts ?? [] }, (endpoint, rel, pts) => {
      if (rel.target.id !== target.id) return null
      const resolvedSource = renderAnnos.find((x) => x.id === a.id)?.pts
      return resolvedSource?.[endpoint === 'start' ? 0 : resolvedSource.length - 1] ?? pts[endpoint === 'start' ? 0 : pts.length - 1]
    })
    commit(annos.filter((a) => a.id !== target.id).map((a) => {
      const out = a.pts?.length ? detached(a) : null
      return out ? { ...a, pts: out.points, ...out.freed } : a
    }))
    emit('board.delete', { id: target.id, planId: activeId })
    logRemoved(target)
    changed.forEach((id) => {
      const source = annos.find((a) => a.id === id)
      if (!source?.pts) return
      const out = detached(source)
      const next = out ? { ...source, pts: out.points, ...out.freed } : source
      emit('board.edit', { id, patch: wireFreed({ pts: next.pts, startAttachment: next.startAttachment, endAttachment: next.endAttachment }), planId: activeId })
    })
    if (selId === target.id) setSelId(null)
    return true
  }

  /** The group removal once its card (if any) is answered – on this render's sheet. */
  const finishGroup = (members: string[], answer: JoinedAnswer) => {
    const lone = members.length === 1 ? annos.find((a) => a.id === members[0]) : undefined
    // a lone survivor is named by its own row (logRemoved – the Karte's «TLF entfernt»); the
    // group's row counts (the bare «Auswahl entfernt» went with ENT.8, 17.11.2026)
    const row = fillTemplate(appConfig.copy.whiteboard.groupDeletedN, { n: members.length })
    if (answer === 'with') {
      const joined = linesOnObjects(annos, members, members)
      const C = appConfig.copy.removedToast
      const withRow = withLinesText(lone ? joinedName(lone) : fillTemplate(C.groupN, { n: members.length }), joined.length)
      removeMany([...members, ...joined.map((a) => a.id)], (freed) => removedText(withRow, freed), () => log('close', withRow, lone ? { subjectId: lone.id } : undefined))
      return
    }
    removeMany(members, (freed) => (lone ? removedLine(lone, freed) : removedText(row, freed)), () => (lone ? logRemoved(lone) : log('close', row)))
  }
  // the latest render's sheet and its writers: what a removal answered on its card goes on with
  const latest = useLatest({ readOnly, annos, finishOne, finishGroup })

  // returns whether the object actually went — «Marker und Spur löschen» has to take its arming
  // back when it did not. `text` overrides the ↶ caption (that door says the Spur went too).
  const removeWithConnections = async (target: BoardAnno, text?: string): Promise<boolean> => {
    if (readOnly) return false
    // Leitungen on it ask first; «Mit Leitungen» is the group write over it and them
    const joined = linesOnObjects(annos, [target.id])
    if (!joined.length) return finishOne(target, 'only', text)
    const reads = (sheet: BoardAnno[]) => JSON.stringify([sheet.find((a) => a.id === target.id), linesOnObjects(sheet, [target.id])])
    const asked = reads(annos)
    const answer = await askJoinedLines(joinedName(target), joined.length)
    if (!answer) return false
    // ⚠️ The card stood open: a ↶ or another device's merge may have changed the sheet. The removal
    // goes on in the LATEST render – its sheet, its write, its ↶ snapshot – and only while the
    // object and its Leitungen stand exactly as the card asked about them, on a sheet that may still
    // be written (no Wiedergabe, no closed Einsatz meanwhile); else nothing is written.
    const now = latest.current
    return !now.readOnly && reads(now.annos) === asked ? now.finishOne(target, answer, text) : false
  }
  /**
   * «Marker und Spur löschen» — the third row of the chip's trash menu (components/TwinTeamPill).
   * Both go, and unlike a plain removal NOTHING is left behind: the incident is armed first
   * (`onTrailDrop`), so the reconciliation writes this chip's ghost already `removedAt`-stamped
   * instead of standing the searched area back up (lib/truppTrails). It stays ONE undo step —
   * the chip's own removal — because nothing but that removal was ever committed.
   */
  const removeWithTrail = async (a: BoardAnno) => {
    if (a.kind !== 'resource' || !a.trail?.length) return
    // no ask, wherever the door is (Karte parity): the chip's ONE removal step brings it back
    // with its trail, and its ↶ caption says both went
    onTrailDrop?.(a.id, true)
    if (!await removeWithConnections(a, fillTemplate(appConfig.copy.whiteboard.markerTrailRemoved, { name: a.text ?? '' }))) { onTrailDrop?.(a.id, false); return }
    log('cross', fillTemplate(appConfig.copy.whiteboard.trailCleared, { name: a.text ?? '' }))
  }

  // group delete — removes the whole selection; a trail-carrying team goes with it and leaves
  // its ghost trail behind (see removeWithConnections). Leitungen outside the selection that hang
  // on a member ask first – one card for the group, the lines counted over all of it.
  const deleteGroup = async () => {
    if (readOnly) return
    const removable = selIds.filter((id) => annos.some((x) => x.id === id))
    if (!removable.length) return
    const joined = linesOnObjects(annos, removable, removable)
    if (!joined.length) { finishGroup(removable, 'only'); return }
    const lone = removable.length === 1 ? annos.find((a) => a.id === removable[0]) : undefined
    const reads = (sheet: BoardAnno[]) => JSON.stringify([sheet.filter((a) => removable.includes(a.id)), linesOnObjects(sheet, removable, removable)])
    const asked = reads(annos)
    const answer = await askJoinedLines(lone ? joinedName(lone) : appConfig.copy.removedToast.group, joined.length, !lone)
    if (!answer) return
    // the card stood open – see removeWithConnections: on the latest sheet, or not at all
    const now = latest.current
    if (!now.readOnly && reads(now.annos) === asked) now.finishGroup(removable, answer)
  }
  /** Remove whatever the bar is pointed at — a Mehrfach group, a single Linie/Fläche/
   *  Absperrkreis, a Form, and the mirrored members of any of those (which delete through their
   *  ONE source object on the Karte).
   *  ⚠️ No longer reachable FROM the bar (02.09.): this is what the Delete key runs, and what an
   *  object's own editor sheet runs. The bar's third slot is «Fertig». */
  const deleteSelection = () => {
    if (readOnly) return
    if (selIds.length > 1) { void deleteGroup(); return }
    const a = annos.find((x) => barIds.includes(x.id))
    if (a) void removeWithConnections(a)
  }

  /**
   * Delete / Backspace removes the current selection — the Karte's key, now on the Kroki too
   * (A21). It reaches for exactly what the bar's trash reaches for: a Mehrfach group, a single
   * Linie/Fläche/Absperrkreis, a Form, and the mirrored members of any of those (which delete
   * through their one source object). A selected symbol / Notiz / Truppmarker never gets the bar,
   * so it goes the way its own panel deletes it — `removeWithConnections`, which is also what
   * keeps a trail-carrying Trupp protected and asks before an attached line is cut loose.
   *
   * ⚠️ Never while a field, a dialog or a menu owns the press. On a sheet full of Notiz textareas and Trupp names
   * Backspace is a character far more often than it is a delete, and the target — not
   * activeElement — is what still names the field once its own handler has blurred (same reason
   * as the Escape listener above).
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'Delete' && e.key !== 'Backspace') || !keysFor('page')) return
      // a field, a dialog or a menu owns the key – the Escape guard (lib/hotkeys, GESTURES.12)
      if (keyOwnedElsewhere(e.target instanceof Element ? e.target : null)) return
      if (readOnly || tool !== 'pan') return
      if (barIds.length) { e.preventDefault(); deleteSelection(); return }
      const a = annos.find((x) => x.id === selId)
      if (a) { e.preventDefault(); void removeWithConnections(a) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // `annos` is a dep so the delete closes over the live document, as on the Karte
  }, [annos, selId, selIds, barIds, readOnly, tool]) // eslint-disable-line react-hooks/exhaustive-deps

  return { removeWithConnections, removeWithTrail }
}
