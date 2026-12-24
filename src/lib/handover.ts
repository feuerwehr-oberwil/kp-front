// «Übergabe Einsatzort» (24.12.2026, docs/rapport.md · Übergabe Einsatzort): the handover of the
// site to its receiver – to whom, when, in which state, which dangers stay – and the receiver's
// own signature under it.
//
// The four values are flat keys of the Rapport data (lib/workspace · ReportMeta; the form is
// components/ReportHandover), so they sync, undo and log as every Rapport field does, and they are
// part of what the Einsatzleiter and the Kommandant sign.
//
// The RECEIVER's signature is a record of its own (`Saved.handoverSignatures`), not a third role of
// the Rapport's signatures: the receiver is an outsider and signs another text – «I take the site
// back in this state» – so it covers the handover's own content and nothing else. It mirrors the
// Rapport signature (lib/reportSignature) in everything else: the same strokes, appended and only
// ever voided, a checksum over what it signed, validity COMPUTED and never stored. A changed
// handover shows it as «ungültig» on every device and the paper leaves its line empty.

import { formatDateTime } from './report'
import { canonicalJson, type SignatureStrokes } from './reportSignature'
import type { ReportMeta } from './workspace'

/** The handover as it prints – the receiver, their phone, the time as the paper writes it, the one
 *  text. Read by both papers' payloads (lib/reportPdfDirect), where it stands above the
 *  signatures. An absent value stays absent: an Einsatz without a handover sends none of the keys,
 *  so its signed part hashes as it did before the handover existed. */
export function handoverPrinted(meta: ReportMeta) {
  return {
    uebergabeAn: meta.uebergabeAn,
    uebergabeTelefon: meta.uebergabeTelefon,
    uebergabeAt: meta.uebergabeAt ? formatDateTime(meta.uebergabeAt) : undefined,
    uebergabeZustand: meta.uebergabeZustand,
  }
}

/** The payload keys (of `meta`) the receiver's signature covers.
 *  ⚠️ The server checks the signature by the same list before it prints one
 *  (backend/app/data/report_signed_part.json · handoverSigned) – change both together. */
export const HANDOVER_SIGNED = ['uebergabeAn', 'uebergabeTelefon', 'uebergabeAt', 'uebergabeZustand'] as const

/** What the receiver signs, as canonical JSON – from the `meta` of the SAME payload the papers are
 *  composed from, so «what is signed» is «what prints», formatted exactly as it prints. */
export function handoverScope(printedMeta: Record<string, unknown>): string {
  return canonicalJson(Object.fromEntries(HANDOVER_SIGNED.map((k) => [k, printedMeta[k]])))
}

/** The four values back out of a `handoverScope` – so the signing sheet shows the very string it
 *  signs, and nothing that could differ from it. */
export function handoverOfScope(scope: string): Partial<Record<(typeof HANDOVER_SIGNED)[number], string>> {
  return JSON.parse(scope) as Partial<Record<(typeof HANDOVER_SIGNED)[number], string>>
}

/** The receiver's signature: who signed for the receiver, where and when, the hash of the handover
 *  as it stood, and the SHAPE of the strokes (no timing, no pressure – PRIVACY.md). */
export interface HandoverSignature {
  id: string
  /** the person who signed, as written above the pad */
  name: string
  /** «Ort» of «Ort, Datum» — the station's town at the time of signing */
  place?: string
  /** when it was signed (the server-aligned clock) */
  at: string
  /** SHA-256 hex of `handoverScope` at the moment of signing */
  scope: string
  strokes: SignatureStrokes
  voidedAt?: string
  /** a newer signature took its place – the only way one is voided */
  voidReason?: 'replaced'
}

/** The live signature: the newest one that was not voided. Older ones stay in the list (history). */
export function liveHandoverSignature(list: readonly HandoverSignature[] | undefined): HandoverSignature | undefined {
  let out: HandoverSignature | undefined
  for (const s of list ?? []) {
    if (s.voidedAt) continue
    if (!out || s.at > out.at || (s.at === out.at && s.id > out.id)) out = s
  }
  return out
}

/** append a new signature; an older live one is marked `replaced` – one handover, one receiver */
export function addHandoverSignature(list: readonly HandoverSignature[] | undefined, sig: HandoverSignature): HandoverSignature[] {
  return [...(list ?? []).map((s) => (s.voidedAt ? s : { ...s, voidedAt: sig.at, voidReason: 'replaced' as const })), sig]
}
