import { useCallback, useEffect, useRef } from 'react'
import type { BoardAnno } from '../types'
import { noteTextRow } from './entityEdit'

/** A Notiz's text being typed: where, and what it said when the typing began. */
interface Session { id: string; planId: string; from: string }

/**
 * The typing sessions of a Plan's Notizen (Whiteboard). A session is ONE ↶ step, laid at its first
 * keystroke, one `board.edit` and – for a text that changed – one Verlauf row (lib/entityEdit ·
 * noteTextRow), on the sheet it was typed on. The keystrokes between are written by the caller.
 *
 * Two editors, one session each: the FIELD on the sheet (PlanAnno), which can also go without a
 * blur or with its sheet, and the PANEL (ContextPanel), whose Notiz can be lent by the Karte and
 * stays open across a sheet switch. No row says a text the history took back: `steppedOver` is
 * called on every ↶ / ↷ of the board.
 */
export function useNoteTyping({ annos, sheet, checkpoint, emit, log }: {
  annos: readonly BoardAnno[]
  sheet: string
  /** lays the ↶ step of the state as it is */
  checkpoint: () => void
  emit: (op: string, payload: Record<string, unknown>) => void
  log: (icon: string, text: string, at: { planId: string; annoId: string }) => void
}) {
  /** …with its text so far: another writer's text in the Notiz ends the session with no row */
  const field = useRef<(Session & { text: string }) | null>(null)
  /** a field that went without a blur, settled after the commit */
  const fieldGone = useRef<string | null>(null)
  const panel = useRef<(Session & { steppedOver?: boolean }) | null>(null)

  const writeRow = ({ id, planId, from }: Session, to: string) => {
    const row = noteTextRow(from, to)
    if (row) log('type', row, { planId, annoId: id })
  }
  /** It keeps the note even if empty (a placed note must persist, mirroring the Lage map). */
  const writeField = (open: Session, value: string) => {
    emit('board.edit', { id: open.id, patch: { text: value }, planId: open.planId })
    writeRow(open, value)
  }

  /** a keystroke in the field – before its write */
  const typeInField = (id: string, text: string) => {
    if (field.current?.id === id) { field.current.text = text; return }
    field.current = { id, planId: sheet, from: annos.find((a) => a.id === id)?.text ?? '', text }
    checkpoint()
  }
  /** the field's blur. Once per session: a later end finds none open. */
  const endField = (id: string, value: string) => {
    const open = field.current
    if (open?.id !== id) return
    field.current = null
    writeField(open, value)
  }
  /** The field went without a blur (PlanAnno · NoteField). Its closure is the last render's, which
   *  cannot tell whether the Notiz left the sheet, so the end is settled after the commit. */
  const fieldWent = (id: string) => { if (field.current?.id === id) fieldGone.current = id }

  // After every commit, against the sheet as it now stands. A session whose Notiz no longer holds
  // the text it typed ends with NO row: the history moved under it – a ↶ / ↷ of either history (a
  // Notiz the Karte lends to the sheet steps on the Karte's, which never calls `steppedOver`),
  // another device's write, the Notiz removed. Otherwise a field that went ends with its row.
  const leaveLast = useRef(() => {})
  useEffect(() => {
    leaveLast.current = () => {
      const open = field.current
      field.current = null
      fieldGone.current = null
      if (open) writeField(open, open.text)
    }
    const gone = fieldGone.current
    fieldGone.current = null
    const open = field.current
    if (!open) return
    if (annos.find((a) => a.id === open.id)?.text !== open.text) { field.current = null; return }
    if (gone !== open.id) return
    field.current = null
    writeField(open, open.text)
  })
  /** The sheet is left or the board closes: the field's session ends on the sheet it was typed on. For
   *  an effect's cleanup – it runs as of the last commit. */
  const leaveSheet = useCallback(() => leaveLast.current(), [])

  /** A keystroke in the panel, before its write. A ↶ / ↷ over the open session ended it: what is
   *  typed next is an edit of its own. */
  const typeInPanel = (n: BoardAnno) => {
    if (panel.current?.id === n.id && !panel.current.steppedOver) return
    panel.current = { id: n.id, planId: sheet, from: n.text ?? '' }
    checkpoint()
  }
  /** The end of the panel's typing; answers whether a session was open. No row when the Notiz no
   *  longer holds the text, nor with `row: false` – it is being removed, and the removal's row says
   *  the text. The record gets the width the typing fitted, so the Wiedergabe lays the note out as
   *  the sheet does. */
  const endPanel = (n: BoardAnno, text: string, { row = true }: { row?: boolean } = {}): boolean => {
    const open = panel.current
    if (open?.id !== n.id) return false
    panel.current = null
    emit('board.edit', { id: n.id, patch: { text, ...(n.noteAutoW && n.wN != null ? { wN: n.wN } : null) }, planId: sheet })
    if (row && !open.steppedOver && (n.text ?? '') === text) writeRow(open, text)
    return true
  }

  /** a ↶ / ↷ on the board */
  const steppedOver = () => {
    field.current = null
    if (panel.current) panel.current.steppedOver = true
  }

  return { typeInField, endField, fieldWent, leaveSheet, typeInPanel, endPanel, steppedOver }
}
