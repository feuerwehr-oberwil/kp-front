import { useRef, type SetStateAction } from 'react'
import { appConfig } from '../config/appConfig'
import type { Doc } from './workspace'
import type { Entity } from '../types'
import { createEditSettle, entityEditChanges, entityLogName, noteTextRow, type EditSettle } from './entityEdit'
import { fillTemplate } from './format'
import { relabel } from './gpsTwin'
import { autoNoteWPx } from './notes'

/** how long an edit rests before its Verlauf row is written */
const SETTLE_MS = 4000

/**
 * Text typed into an object of the Karte, and the Verlauf row of every edit of one.
 *
 * A typing session – a symbol's name in its panel, a Notiz's text in its panel or on the map –
 * streams each keystroke into the document silently and ends as ONE ↶ step with one audit event. A
 * Notiz writes its Verlauf row at that end; any other edit goes through `entityEdited`, whose row
 * waits until the editing stops. The Plan's twin is lib/useNoteTyping.
 */
export function useEntityTyping({ current, setDocRaw, beginDrag, endDrag, dropDrag, steppedOver, locked, inEditorField, emit, log }: {
  /** the document as it stands now (useUndoableDoc · current), and its gesture */
  current: () => Doc
  setDocRaw: (update: SetStateAction<Doc>) => void
  beginDrag: () => number
  endDrag: (token?: number) => boolean
  dropDrag: (token: number) => void
  steppedOver: (token: number) => boolean
  /** nobody may write the Karte here: `setDocRaw` bypasses the read-only gate of a commit */
  locked: boolean
  /** the caret stands in a free-text field of an object's panel */
  inEditorField: () => boolean
  emit: (op: string, payload: Record<string, unknown>) => void
  log: (text: string, id: string) => void
}) {
  /** a session is open: the gesture is begun once per session, not per keystroke */
  const live = useRef(false)
  // …a Notiz's with the gesture it opened, so its end folds THAT one and never one begun after it (a
  // vehicle dragged while the Notiz has the caret), and its text when it began
  const note = useRef<{ token: number; id: string; from: string } | null>(null)
  /** Streamed keystrokes, per object: the editor on the map has no panel to read the focus off. */
  const typedAt = useRef(new Map<string, number>())
  // ⚠️ Built ONCE per mount, so the open windows survive a re-render. Its callbacks close over the
  // `log` of the render that first opened one: it must write through a store that lives as long.
  const settle = useRef<EditSettle<Entity> | null>(null)

  const put = (id: string, patch: (e: Entity) => Entity) =>
    setDocRaw((d) => ({ ...d, entities: d.entities.map((e) => (e.id === id ? patch(e) : e)) }))

  /** One edit of an object, for its Verlauf row: what moved between the state the editing STARTED in
   *  and the freshest one. The window re-arms while the sentence is still being written
   *  (entityEdit · createEditSettle). */
  const entityEdited = (before: Entity, after: Entity) => {
    settle.current ??= createEditSettle<Entity>({
      ms: SETTLE_MS,
      stillEditing: (id) => inEditorField() || Date.now() - (typedAt.current.get(id) ?? 0) < SETTLE_MS,
      onSettled: (id, base, latest) => {
        typedAt.current.delete(id)
        const changes = entityEditChanges(base, latest)
        if (changes.length) log(fillTemplate(appConfig.copy.log.entityEdited, { name: entityLogName(latest), changes: changes.join(', ') }), id)
      },
    })
    settle.current.push(before.id, before, after)
  }

  /** a keystroke in a symbol's name */
  const nameTextLive = (id: string, v: string) => {
    typedAt.current.set(id, Date.now())
    if (!live.current) { live.current = true; beginDrag() }
    put(id, (e) => relabel(e, v)) // a rename takes back «Sind zwei»
  }
  /** …and its end; false when nothing was typed, and nothing is written then */
  const nameTextEnd = (id: string, label: string): boolean => {
    if (!live.current) return false
    live.current = false
    endDrag()
    emit('entity.edit', { id, patch: { label } })
    return true
  }

  /** a keystroke in a Notiz */
  const noteTextLive = (id: string, v: string) => {
    if (locked) return
    typedAt.current.set(id, Date.now())
    // …and once a ↶ / ↷ stepped over the open typing, what is typed next is an edit of its own:
    // a fresh gesture from the state the ↶ left (its end would lay nothing for the stale one)
    const stale = note.current !== null && steppedOver(note.current.token)
    if (!live.current || stale) {
      live.current = true
      const from = current().entities.find((e) => e.id === id)?.label ?? ''
      note.current = { token: beginDrag(), id, from }
    }
    // a note that has never been resized by hand follows what is typed (lib/notes) — it grows
    // out of the minimum and stops at the maximum, where it wraps
    put(id, (e) => ({ ...e, label: v, ...(e.noteAutoW ? { noteW: autoNoteWPx(v, e.noteSize) } : null) }))
  }
  /** The end of a Notiz's typing: ONE ↶ step, one audit row and – for a text that changed from the
   *  one the typing began with – one Verlauf row (entityEdit · noteTextRow), all at this moment; a ↶
   *  after it is after the session. None at all when the history moved under it – a ↶ / ↷ while it
   *  was open (endDrag with the typing's token), or the Notiz gone (a ↶ took back placing it,
   *  another device removed it, the Delete key): a step from the old snapshot would bring back what
   *  the ↶ took and clear ↷, which already holds the typed text. A gesture begun while it was typed
   *  (a vehicle drag) took the one slot and keeps its own step: the typing then lays none, but
   *  still writes its rows while the Notiz holds its text – a ↶ that took the text back leaves an
   *  older one there, and no row. `row: false` is the end a removal gives it: step and audit row as
   *  ever, no Verlauf row – the removal's own row says the text. Nothing typed: nothing changed
   *  here, so nothing is written – a field that only held the focus must not write its text back
   *  over another device's, and a ✓ on an unchanged Notiz leaves ↷ standing. */
  const noteTextEnd = (id: string, v: string, { row = true }: { row?: boolean } = {}) => {
    const typing = note.current
    // …only this Notiz's own: removing Notiz B (its panel) while A's editor still has the typing
    // leaves A's session to A's field
    if (!live.current || typing?.id !== id) return
    live.current = false
    note.current = null
    const now = current().entities.find((e) => e.id === id)
    if (!now) { dropDrag(typing.token); return }
    const laid = endDrag(typing.token)
    const kept = !laid && (now.label ?? '') === v && v !== typing.from
    if (!laid && !kept) return
    emit('entity.edit', { id, patch: { label: v } })
    const line = row ? noteTextRow(typing.from, v) : null
    if (line) log(line, id)
  }

  return { entityEdited, nameTextLive, nameTextEnd, noteTextLive, noteTextEnd }
}
