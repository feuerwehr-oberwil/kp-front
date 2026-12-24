// The capture page's debounced text field (Angaben · Kontaktperson, Telefon, Kurzbericht).
// A one-liner is THE one-line field (components/ClearableInput): its ✕ empties it while it holds
// text, as on the Rapport's twins of these fields (UX pattern sweep 29.11.2026); the textarea has
// none. Its return key is «Fertig» and acts – it leaves the field, which saves; Esc keeps the
// text and leaves, in the Kurzbericht too (lib/fieldKeys, ELEM.8 17.11.2026: the key said «Fertig»
// and did nothing).

import { useEffect, useRef, useState } from 'react'
import { stripUnprintable } from '../lib/format'
import { leaveOnEscape } from '../lib/fieldKeys'
import { ClearableInput } from '../components/ClearableInput'
import { clearDraft, makeDebouncedFlush, restoreDraft, saveDraft } from '../lib/captureDraft'

// Text fields save on blur AND ~1s after typing pauses, plus a sessionStorage draft per
// incident+field — a phone lock mid-sentence must not lose the Kurzbericht. The draft clears
// once the server accepted the text; a restored draft is unsaved by definition (drafts clear
// on success), so it flushes right after mount.
export function DraftField({ incidentId, field, saved, commit, textarea, number, tel, className, wrapClassName, placeholder, ariaLabel, autoCapitalize, enterKeyHint }: {
  incidentId: string
  field: string
  /** current server value ('' = unset) */
  saved: string
  /** flush the raw text; resolves true when the server (or a no-op) accepted it */
  commit: (raw: string) => Promise<boolean>
  textarea?: boolean
  number?: boolean
  tel?: boolean
  className: string
  /** a one-liner's wrapper class (ClearableInput), for a row that sizes the field from outside */
  wrapClassName?: string
  placeholder: string
  ariaLabel: string
  autoCapitalize?: string
  enterKeyHint?: 'done' | 'search'
}) {
  const [text, setText] = useState(() => restoreDraft(sessionStorage, incidentId, field, saved))
  const commitRef = useRef(commit)
  useEffect(() => { commitRef.current = commit }) // the flusher outlives renders — call the fresh closure
  const [flusher] = useState(() => makeDebouncedFlush<string>(1000, async (raw) => {
    if (await commitRef.current(raw)) clearDraft(sessionStorage, incidentId, field)
  }))
  useEffect(() => {
    if (text !== saved) flusher.push(text) // restored draft → persist it
    return () => { void flusher.flushNow() } // unmount (accordion collapse) must not drop text
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const onChange = (raw: string) => {
    // one guard for every free-text field the poster owns (Kurzbericht, Bemerkungen,
    // Bildlegenden): the rapport is set in Helvetica and prints an emoji as a black box —
    // lib/format · stripUnprintable
    const v = stripUnprintable(raw)
    setText(v)
    saveDraft(sessionStorage, incidentId, field, v)
    flusher.push(v)
  }
  const flush = () => { void flusher.flushNow() }
  const shared = { className, placeholder, value: text, 'aria-label': ariaLabel }
  if (textarea) {
    return <textarea {...shared} onBlur={flush} rows={3} autoCapitalize={autoCapitalize} enterKeyHint={enterKeyHint}
      onChange={(e) => onChange(e.target.value)} onKeyDown={leaveOnEscape} />
  }
  // the ✕ empties through onChange, so the draft and the debounced save follow; unfocused, it
  // saves at once (ClearableInput · onCommit = the blur's flush)
  return (
    <ClearableInput {...shared} wrapClassName={wrapClassName} type={number ? 'number' : tel ? 'tel' : 'text'} min={number ? 0 : undefined}
      inputMode={number ? 'numeric' : tel ? 'tel' : undefined}
      autoCapitalize={autoCapitalize} autoCorrect="off" autoComplete="off" spellCheck={false}
      enterKeyHint={enterKeyHint ?? 'done'} onChange={onChange} onCommit={flush} />
  )
}
