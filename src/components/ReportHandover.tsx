// The Rapport's section «Übergabe Einsatzort» (24.12.2026, docs/rapport.md · Übergabe Einsatzort):
// to whom the site was handed over (with a phone), when, and ONE free text on its state and the
// dangers that stay. Rendered by ReportPreflight between «Zeiten» and «Nachbearbeitung». Optional:
// nothing asks for it. The parent owns the synced values and writes the blob (the ContactRow
// pattern); this only draws the fields.
// Under them the receiver's own line «Unterschrift» (lib/handover · HandoverSignature): the
// receiver signs alone, with a finger, in <HandoverSignSheet>. The line reads as a line of the
// Rapport's «Unterschriften» card does: the strokes with their time while the signature holds,
// «ungültig» once the handover changed – a tap signs anew. The fields stay open either way.

import { useState, type ComponentProps, type ReactNode } from 'react'
import { appConfig } from '../config/appConfig'
import { hhmm, stripUnprintable } from '../lib/format'
import type { HandoverSignature } from '../lib/handover'
import { Icon } from '../lib/icons'
import type { SignatureState } from '../lib/reportSignature'
import { serverNowIso } from '../lib/serverClock'
import { useGrowToText } from '../lib/useGrowToText'
import { Button } from './Button'
import { ClearableInput } from './ClearableInput'
import { HandoverSignSheet, type HandoverSignSubmit } from './HandoverSignSheet'
import { SignatureImage } from './SignaturePad'
import { DateTimeField } from './TimeField'

/** The receiver's line: who, and the strokes, a way to sign, or «ungültig». `onOpen` is absent for
 *  a session that does not take signatures – it reads a signature and is never asked for one. */
function ReceiverLine({ sig, state, name, onOpen }: {
  sig: HandoverSignature | undefined
  state: SignatureState | undefined
  /** the name an unsigned line offers: «Übergeben an» */
  name: string
  onOpen?: () => void
}) {
  const S = appConfig.copy.signature
  const who = (
    <span className="rp-sign-who">
      <span className="rp-sign-role">{S.roleReceiver}</span>
      <span className="rp-sign-name">{sig?.name || name || '–'}</span>
    </span>
  )
  const strokes = sig && <SignatureImage strokes={sig.strokes} className="rp-sign-img" />
  // valid shows its time; pending (the hash still on its way) only the strokes
  if (sig && state !== 'stale') return (
    <div className="rp-sign-row">
      {who}{strokes}
      {state === 'valid' && <span className="rp-sign-time">{hhmm(new Date(sig.at))}</span>}
    </div>
  )
  const bad = <span className="rp-sign-bad"><Icon id="warn" />{S.invalid}</span>
  if (sig && onOpen) return (
    <button type="button" className="rp-sign-row rp-sign-void" aria-label={`${S.roleReceiver} – ${S.resign}`} onClick={onOpen}>
      {who}{strokes}{bad}
      <Icon id="chevron" className="rp-sign-go" />
    </button>
  )
  if (sig) return <div className="rp-sign-row rp-sign-void">{who}{strokes}{bad}</div>
  return (
    <div className="rp-sign-row">
      {who}
      {onOpen && <Button onClick={onOpen}>{S.sign}</Button>}
    </div>
  )
}

/** A textarea as tall as its text (lib/useGrowToText) – the receiver and the handover text */
function GrowingTextarea(props: ComponentProps<'textarea'>) {
  const ref = useGrowToText()
  return <textarea ref={ref} {...props} />
}

/** The four handover fields and the receiver's line. `onAn` … `onZustand` get the value as typed
 *  (the parent trims for the blob); `readOut` draws a recorded value for a session that cannot
 *  change it; `whenOf` says a stored instant as the form's other times read. `onSign` makes the
 *  receiver's signature of the handover as it stands (absent = this session takes none). */
export function ReportHandover({ canEdit, an, tel, at, zustand, days, onAn, onTel, onAt, onZustand, readOut, whenOf, signature, signatureState, signedPart, placeDate, onSign }: {
  canEdit: boolean
  an: string
  tel: string
  at: string
  zustand: string
  /** the days the time control offers (the Einsatz's, as every time of the Rapport) */
  days: Date[]
  onAn: (v: string) => void
  onTel: (v: string) => void
  onAt: (iso: string) => void
  onZustand: (v: string) => void
  readOut: (value: string | undefined) => ReactNode
  whenOf: (iso?: string) => string | undefined
  /** the receiver's live signature, and whether it still holds for the handover on screen */
  signature: HandoverSignature | undefined
  signatureState: SignatureState | undefined
  /** the handover as a signature made now covers it (reportPdfDirect · handoverPartOf) */
  signedPart: string
  /** «Ort, Datum» under the pad, as the line will print it */
  placeDate: string
  onSign?: (v: HandoverSignSubmit) => Promise<boolean>
}) {
  const P = appConfig.copy.preflight
  const [signing, setSigning] = useState(false)
  // A line to sign needs a receiver to sign it; a signature that exists is always shown. A session
  // that takes no signature sees no empty line (as the «Unterschriften» card).
  const line = signature || (onSign && an.trim())
  return (
    <section className="report-pre-section report-pre-meta" data-tab="bericht">
      <h3>{P.sectionUebergabe}</h3>
      {/* a <div>, not a <label>: two controls stand under the one caption (the name, the phone) */}
      <div className="ip-field">
        <span>{P.uebergabeAnLabel}</span>
        {canEdit ? (
          <div className="rz-uebergabe-an">
            <div data-sync="uebergabeAn">
              {/* ONE value on several lines: a Return would be a line break the paper, the
                  Verlauf row and the signing line cannot say – it is a space */}
              <GrowingTextarea className="ip-textarea" rows={1} value={an} aria-label={P.uebergabeAnLabel}
                onChange={(e) => onAn(stripUnprintable(e.target.value).replace(/\n/g, ' '))} />
            </div>
            <div data-sync="uebergabeTel">
              <ClearableInput value={tel} placeholder={P.kontaktpersonTelefonPlaceholder} aria-label={P.uebergabeTelefon}
                clearLabel={P.kontaktpersonTelefonClear} inputMode="tel" autoComplete="off"
                onChange={(raw) => onTel(stripUnprintable(raw))} />
            </div>
          </div>
        ) : readOut([an.trim(), tel.trim()].filter(Boolean).join(' · '))}
      </div>
      <div className="ip-field" data-sync="uebergabeAt">
        <span>{P.uebergabeAtLabel}</span>
        {canEdit ? (
          <div className="report-meta-end dtrow">
            <DateTimeField ariaLabel={P.uebergabeAtLabel} value={at} days={days} onCommit={(iso) => onAt(iso ?? '')} />
            <button type="button" className="ip-btn" onClick={() => onAt(serverNowIso())}>{P.now}</button>
          </div>
        ) : readOut(whenOf(at))}
      </div>
      <label className="ip-field" data-sync="uebergabeZustand">
        <span>{P.uebergabeZustandLabel}</span>
        {canEdit ? (
          <GrowingTextarea className="ip-textarea" rows={3} value={zustand}
            onChange={(e) => onZustand(stripUnprintable(e.target.value))} />
        ) : readOut(zustand)}
      </label>
      {line && (
        <div className="ip-field">
          <span>{appConfig.copy.signature.handoverLine}</span>
          <div className="rp-sign">
            <ReceiverLine sig={signature} state={signatureState} name={an.trim()} onOpen={onSign && (() => setSigning(true))} />
          </div>
        </div>
      )}
      {/* a portalled sheet: where it sits in the tree changes nothing on screen */}
      {signing && onSign && (
        <HandoverSignSheet open onClose={() => setSigning(false)} part={signedPart} placeDate={placeDate} onSign={onSign} />
      )}
    </section>
  )
}
