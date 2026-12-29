// Which of the Rapport's signatures still hold (15.10.2026; open or closed since 14.11.2026,
// docs/rapport.md · Unterschriften). Used by ReportPreflight and drawn by <ReportSignatures>.

import { useEffect, useState } from 'react'
import { apiPost, isDenial } from '../lib/api'
import { formatDateTime } from '../lib/report'
import type { HandoverSignature } from '../lib/handover'
import type { PrintedHandoverSignature, PrintedSignature } from '../lib/reportPdfDirect'
import {
  sha256Hex, shortChecksum, signatureState, SIGNATURE_ROLES, type ReportSignature, type SignatureRole, type SignatureState,
} from '../lib/reportSignature'

export type LiveSignatures = Partial<Record<SignatureRole, ReportSignature>>

/** The valid signatures as the paper prints them – open or closed alike; a signature that no
 *  longer holds is left off, and its line prints empty (decision 15.10.2026). */
export function printedSignatures(live: LiveSignatures, isValid: (r: SignatureRole) => boolean): PrintedSignature[] {
  return SIGNATURE_ROLES.flatMap((r) => {
    const g = live[r]
    if (!g || !isValid(r)) return []
    const date = formatDateTime(g.at)
    return [{
      role: r, name: g.name,
      placeDate: [g.place, date.split(' ')[0]].filter(Boolean).join(', '),
      at: date,
      checksum: shortChecksum(g.scope),
      strokes: g.strokes,
    }]
  })
}

/** The SHA-256 of `part` ('' = nothing to check), hashed whenever it changes. `undefined` until
 *  the hash of exactly this content is known: a hash of an earlier content never answers for it. */
function useHashOf(part: string): string | undefined {
  const [hashed, setHashed] = useState<{ part: string; hash: string }>()
  useEffect(() => {
    if (!part) return
    let alive = true
    void sha256Hex(part).then((hash) => { if (alive) setHashed({ part, hash }) }, () => {})
    return () => { alive = false }
  }, [part])
  return hashed?.part === part ? hashed.hash : undefined
}

/**
 * The receiver's signature under «Übergabe Einsatzort» against the handover as it stands in THIS
 * render (`part` = reportPdfDirect · handoverPartOf, '' while there is no signature): valid,
 * «ungültig» after a change of the handover, or `pending` between an edit and its hash. Nothing
 * is locked by it: the section stays open for changes.
 */
export function useHandoverSignatureState(live: HandoverSignature | undefined, part: string): SignatureState | undefined {
  const hash = useHashOf(part)
  return live && signatureState(live, hash)
}

/** The receiver's signature as the papers print it, if it still holds for a handover whose content
 *  is `part` – hashed afresh at the moment of printing; else the line prints empty. */
export async function handoverSignatureToPrint(live: HandoverSignature | undefined, part: string): Promise<PrintedHandoverSignature | undefined> {
  if (!live || live.scope !== await sha256Hex(part)) return undefined
  const date = formatDateTime(live.at)
  return {
    name: live.name,
    placeDate: [live.place, date.split(' ')[0]].filter(Boolean).join(', '),
    at: date,
    checksum: shortChecksum(live.scope),
    strokes: live.strokes,
  }
}

/** How long a reader's page waits before it asks again: its copy was behind, or no answer came. */
const RECHECK_MS = 10_000

/** `useHashOf` for a page whose crew list is cut (a Rapport link): its own hash would never match,
 *  so the server puts the missing people back and answers with the hash a live signature was made
 *  for, or null ('' here: no signature matches). `undefined` until it has answered for this content. */
function useServerScope(incidentId: string | undefined, part: string): string | undefined {
  const [checked, setChecked] = useState<{ part: string; scope: string }>()
  useEffect(() => {
    if (!incidentId || !part) return
    let alive = true
    let timer: number | undefined
    const ask = () => {
      void apiPost<{ scope: string | null }>(`/api/incidents/${incidentId}/signature-check`, { signed_part: part }).then(
        ({ scope }) => { if (alive) setChecked({ part, scope: scope ?? '' }) },
        (e) => { if (alive && !isDenial(e)) timer = window.setTimeout(ask, RECHECK_MS) },
      )
    }
    ask()
    return () => { alive = false; window.clearTimeout(timer) }
  }, [incidentId, part])
  return checked?.part === part ? checked.scope : undefined
}

/**
 * The signatures' state against the signed part as it stands in THIS render (`signedPart`,
 * reportPdfDirect · signedPartOf – '' while there is no signature to check). The part is hashed
 * whenever it changes; a hash of an earlier content never answers for the current one, so between
 * an edit and its hash a signature is `pending` – shown as neither valid nor «ungültig», and
 * locking nothing. Closing or reopening the Einsatz does not touch a signature (owner,
 * 14.11.2026): only the hash decides. `cutFor` is the Einsatz of a page whose crew list is cut:
 * there the server checks (useServerScope).
 */
export function useSignatureLock(liveSigs: LiveSignatures, signedPart: string, closed: boolean, cutFor?: string) {
  const ownHash = useHashOf(cutFor ? '' : signedPart)
  const serverScope = useServerScope(cutFor, signedPart)
  const scopeHash = cutFor ? serverScope : ownHash
  const sigState = (r: SignatureRole): SignatureState | undefined => {
    const g = liveSigs[r]
    return g && signatureState(g, scopeHash)
  }
  const sigValid = (r: SignatureRole) => sigState(r) === 'valid'
  /** a signature still holds – the open form stays editable (an edit makes it «ungültig») */
  const anyValid = SIGNATURE_ROLES.some(sigValid)
  /** …on a closed Einsatz the Rapport is read-only anyway; a valid signature also stops what the
   *  signing and printing would still record (the Einsatzleiter written back, the stamps) */
  const signedLock = closed && anyValid
  return { sigState, anyValid, signedLock }
}

/** The signatures to print on a Rapport whose signed part is `signedPart` – hashed afresh at the
 *  moment of printing, so the paper never carries a signature the content no longer matches. */
export async function signaturesToPrint(liveSigs: LiveSignatures, signedPart: string): Promise<PrintedSignature[]> {
  if (!SIGNATURE_ROLES.some((r) => liveSigs[r])) return []
  const hash = await sha256Hex(signedPart)
  return printedSignatures(liveSigs, (r) => liveSigs[r]?.scope === hash)
}
