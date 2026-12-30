// The half-written Rückmeldung, kept across an accidental dismiss.
//
// Two behaviours that are right on their own and awful together: the sheet closes on Esc and
// on a backdrop tap (Base UI's Dialog gives us both, see lib/overlays/Sheet), and closing
// deliberately starts the 14-day cooldown, because being asked twice about the same crash is
// the nag lib/trouble exists to prevent. Combined, one stray tap on a tablet loses two typed
// sentences AND guarantees we never ask again.
//
// So the text outlives the sheet – also after «Senden»: opening a mail client or an issue form is
// a handoff, not a delivery (FeedbackSheet · go), so the words stay until they are written over.
// «Abbrechen» is the one discard, as everywhere (UX pattern sweep 29.11.2026).
// The cooldown keeps its own rule: closing still counts as asked, it just no longer costs the
// operator their words.
//
// localStorage rather than IndexedDB, the same "tiny flags" carve-out lib/trouble takes: a few
// hundred bytes of throwaway text written on every keystroke, with no reason to outlive a
// cleared browser profile.

//
// One text per ACCOUNT (draftKeep · draftOwner): the next person on a shared tablet never reads it,
// and its writer finds it again. Without an account nothing is kept.

import { draftOwner } from './draftKeep'

/** Without an account behind it: the text of an older build, which is nobody's. */
const OLD_KEY = 'kp-front-feedback-draft'
const key = () => `${OLD_KEY}:${draftOwner}`

/** The server's cap on `message` (backend/app/api/diag.py · ProblemReport).
 *
 *  Mirrored here so the textarea can stop at it: past the cap the POST 422s, and a 422 comes
 *  back through submitReport as the generic failure, which the sheet renders as «vermutlich
 *  offline» — a wrong diagnosis handed to the single most engaged reporter we will ever get,
 *  the one who wrote four thousand characters. */
export const MAX_MESSAGE = 4000

export function readDraft(): string {
  try {
    localStorage.removeItem(OLD_KEY)
    return localStorage.getItem(key())?.slice(0, MAX_MESSAGE) ?? ''
  } catch {
    return '' // unreadable storage (private mode) → start empty, never throw
  }
}

/** Persist what has been typed so far. Empty text removes the row rather than storing "". */
export function writeDraft(text: string): void {
  try {
    if (text && draftOwner) localStorage.setItem(key(), text.slice(0, MAX_MESSAGE))
    else localStorage.removeItem(key())
  } catch { /* quota or private mode — a lost draft must never break the sheet */ }
}
