// THE signature line (24.12.2026): who signs, then the strokes with their time, a way to sign, or
// «ungültig». Used by the Rapport's «Unterschriften» card (ReportSignatures) and by the receiver's
// line of «Übergabe Einsatzort» (ReportHandover). The look is global (13-incident · `.rp-sign-*`);
// the parent brings the `.rp-sign` box.

import { appConfig } from '../config/appConfig'
import { hhmm } from '../lib/format'
import { Icon } from '../lib/icons'
import type { SignatureState, SignatureStrokes } from '../lib/reportSignature'
import { Button } from './Button'
import { SignatureImage } from './SignaturePad'

/** One line. `onSign` opens the signing sheet; absent for a session that takes no signatures – it
 *  reads a signature and is never asked for one. */
export function SignatureRow({ role, name, sig, state, onSign }: {
  /** the line's label: «Einsatzleiter», «Empfänger» … */
  role: string
  /** the name an unsigned line offers */
  name: string
  sig: { name: string; strokes: SignatureStrokes; at: string } | undefined
  /** valid, «ungültig» (stale), or not yet checked against the content (pending) */
  state: SignatureState | undefined
  onSign?: () => void
}) {
  const S = appConfig.copy.signature
  const who = (
    <span className="rp-sign-who">
      <span className="rp-sign-role">{role}</span>
      <span className="rp-sign-name">{sig?.name || name || '–'}</span>
    </span>
  )
  if (!sig) return (
    <div className="rp-sign-row">
      {who}
      {onSign && <Button onClick={onSign}>{S.sign}</Button>}
    </div>
  )
  const strokes = <SignatureImage strokes={sig.strokes} className="rp-sign-img" />
  // valid shows its time; pending (the content's hash still on its way, a moment) only the strokes –
  // never a time that would read as «holds»
  if (state !== 'stale') return (
    <div className="rp-sign-row">
      {who}{strokes}
      {state === 'valid' && <span className="rp-sign-time">{hhmm(new Date(sig.at))}</span>}
    </div>
  )
  const bad = <span className="rp-sign-bad"><Icon id="warn" />{S.invalid}</span>
  // a signature that no longer holds: a tap signs anew – for a session that cannot sign, the same
  // row as a read-out (no dead button, no chevron). Not a ListRow: the strokes stand between the
  // name and the state, and the row is the unsigned line's twin.
  return onSign ? (
    <button type="button" className="rp-sign-row rp-sign-void" aria-label={`${role} – ${S.resign}`} onClick={onSign}>
      {who}{strokes}{bad}
      <Icon id="chevron" className="rp-sign-go" />
    </button>
  ) : <div className="rp-sign-row rp-sign-void">{who}{strokes}{bad}</div>
}
