import { useState } from 'react'
import { useLate } from '../lib/useLate'

/** A warning that stands on screen as a chip, said to a screen reader when it appears. Mount it
 *  beside the chip and keep it mounted: a live region speaks only what changes inside it, so it
 *  stands empty for a moment first (the Karte opened while offline). `''` says nothing; `null` keeps
 *  the last word, so a save retried offline (offline → pending → offline) is not said again.
 *  ⚠️ `aria-live` beside the role: an open sheet hides everything else from a screen reader (Base UI ·
 *  markOthers). ⚠️ Not for what a toast speaks already. */
export function SpokenWarning({ word }: { word: string | null }) {
  const [said, setSaid] = useState('')
  if (word != null && word !== said) setSaid(word)
  const standing = useLate(said !== '', 100) // no word, no timer: a mount without a warning renders once
  return <span className="sr-only" role="status" aria-live="polite">{standing ? said : ''}</span>
}
