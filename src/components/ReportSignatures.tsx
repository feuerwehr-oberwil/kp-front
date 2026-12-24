// The Rapport's «Unterschriften» card and the sheet a line is signed in (15.10.2026,
// docs/rapport.md · Unterschriften). Rendered by ReportPreflight in its right-hand column, after
// the Partnerorganisationen — where the Visum sits on the paper. Optional: nothing asks for it,
// nothing waits for it. Signed on an open Einsatz or a closed one alike (owner, 14.11.2026): a
// signature holds while the signed part is unchanged; one that no longer holds says «ungültig» and
// a tap signs anew (owner: no explanation box). Validity is decided above the form
// (useReportSignatures · useSignatureLock).

import { useState, type ComponentProps } from 'react'
import { appConfig } from '../config/appConfig'
import { fillTemplate, hhmm } from '../lib/format'
import { Icon } from '../lib/icons'
import { SIGNATURE_ROLES, type SignatureRole, type SignatureState } from '../lib/reportSignature'
import { CheckRow } from './ReportCheckRow'
import { SignatureRow } from './SignatureRow'
import { SignatureSheet } from './SignatureSheet'
import type { LiveSignatures } from './useReportSignatures'

/** what the signing sheet needs beyond the card's own state */
type SheetProps = Omit<ComponentProps<typeof SignatureSheet>, 'open' | 'onClose' | 'initialRole' | 'signedRoles' | 'elName' | 'kdtName'>

export function ReportSignatures({ maySign, signedLock, liveSigs, sigState, elName, kdtName, sheet }: {
  /** this session signs the Rapport (not a viewer, a link, an archived view) – open or closed */
  maySign: boolean
  /** a closed Rapport with a signature that holds: the footer says «Rapport gesperrt» */
  signedLock: boolean
  liveSigs: LiveSignatures
  /** per line: valid, «ungültig» (stale), or not yet checked against the content (pending) */
  sigState: (r: SignatureRole) => SignatureState | undefined
  /** the names an empty line offers: the Rapport's Einsatzleiter, the station's Kommandant */
  elName: string
  kdtName: string
  sheet: SheetProps
}) {
  // «Rapport unterschreiben»: which line the sheet is open for (null = shut)
  const [signFor, setSignFor] = useState<SignatureRole | null>(null)
  const S = appConfig.copy.signature
  const stale = SIGNATURE_ROLES.filter((r) => sigState(r) === 'stale')
  const valid = SIGNATURE_ROLES.filter((r) => sigState(r) === 'valid')
  const sub = stale.length ? S.invalid
    : valid.length ? fillTemplate(S.count, { n: valid.length }) : S.optional
  const nameOf = (r: SignatureRole) => (r === 'el' ? elName : kdtName)
  const roleLabel = (r: SignatureRole) => (r === 'el' ? S.roleEl : S.roleKdt)
  // A session that never signs reads signatures, it is not asked for them: no card at
  // all until one exists – two empty lines were an instruction to a driver (RBAC audit
  // 22.10.2026).
  if (!maySign && !SIGNATURE_ROLES.some((r) => liveSigs[r])) return null
  return (
    <>
      <CheckRow tab="werwas" done={valid.length > 0 && !stale.length} label={S.cardTitle} sub={sub}>
        <div className="rp-check-extra rp-sign">
          {SIGNATURE_ROLES.map((r) => (
            <SignatureRow key={r} role={roleLabel(r)} name={nameOf(r)} sig={liveSigs[r]} state={sigState(r)}
              onSign={maySign ? () => setSignFor(r) : undefined} />
          ))}
          {signedLock && (
            <div className="rp-sign-foot">
              <span className="rp-sign-locked"><Icon id="signature-lock" />{S.locked}</span>
            </div>
          )}
        </div>
      </CheckRow>
      {/* a portalled sheet (lib/overlays · Sheet): where it sits in the tree changes nothing on screen */}
      {signFor && (
        <SignatureSheet
          {...sheet}
          open onClose={() => setSignFor(null)}
          initialRole={signFor}
          signedRoles={Object.fromEntries(valid.map((r) => [r, hhmm(new Date(liveSigs[r]!.at))]))}
          elName={{ name: elName }}
          kdtName={{ name: kdtName }}
        />
      )}
    </>
  )
}
