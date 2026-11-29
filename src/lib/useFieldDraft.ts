import { useRef, useState } from 'react'
import { useCommitDraftOnUnmount } from './useCommitDraftOnUnmount'

/**
 * The draft of a typed field that writes its record when it is LEFT: on blur, and when the field
 * goes without one – a swipe down, a tap on the map, the sheet or menu closing around it
 * (useCommitDraftOnUnmount). Typed text is never lost by the way the field was left.
 *
 *   const note = useFieldDraft(entry.note ?? '', (v) => setNote(id, v))
 *   <input value={note.value} onChange={(e) => note.change(e.target.value)} onBlur={note.commit} />
 *   <ClearableInput value={note.value} onChange={note.change} onCommit={note.commit} />
 *
 * Writes only after a local edit (UX pattern sweep 29.11.2026): an untouched field FOLLOWS `saved`,
 * the synced value, so another device's change shows here and a focus + blur never writes the old
 * value back over it. A leave writes once – the blur and the unmount after it find one edit – and
 * not at all when the text is back to `saved`. Once written, the field shows the written text until
 * `saved` moves (a write that answers later, the QR-Bogen's, does not flash the old value); from
 * then on it follows `saved` again.
 *
 * ⚠️ A field with an onBlur commit and no draft hook fails lint (scripts/eslint-kp.mjs ·
 * `blur-commit-draft`).
 */
export function useFieldDraft(saved: string, write: (v: string) => void) {
  // `typing`: an edit not yet written – it wins over `saved`; `over`: the `saved` a written edit
  // replaced – the field shows the edit until `saved` is something else
  const [draft, setDraft] = useState<{ text: string; typing: boolean; over: string } | null>(null)
  // the same edit as a ref, so a blur and the unmount in the same go see it once
  const pending = useRef<string | null>(null)
  const commit = () => {
    const v = pending.current
    if (v === null) return
    pending.current = null
    if (v === saved) { setDraft(null); return }
    setDraft({ text: v, typing: false, over: saved })
    write(v)
  }
  useCommitDraftOnUnmount(commit)
  // a written edit retires the first time `saved` moves – its write landing, or anything else (an
  // undo back to the old value must show the old value, not the edit again)
  if (draft && !draft.typing && draft.over !== saved) setDraft(null)
  return {
    value: draft && (draft.typing || draft.over === saved) ? draft.text : saved,
    change: (v: string) => { pending.current = v; setDraft({ text: v, typing: true, over: saved }) },
    commit,
  }
}
