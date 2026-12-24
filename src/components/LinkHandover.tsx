// The handed-over Tafel's two words to the phone that holds it. Mounted by AtemschutzView on both
// link boards while no Notfall runs; the question belongs to the QR of one Einsatz, the note about
// the screen to both boards.
import { appConfig } from '../config/appConfig'
import { ensureNotifyPermission } from '../lib/alarm'
import { isDemoMode } from '../lib/deploymentConfig'
import { Icon } from '../lib/icons'
import { usePhoneHandover } from '../lib/useLinkHandover'
import { useMeldung } from '../lib/useMeldung'
import s from './Atemschutz.module.css'

/** «Übernimmst du die Tafel?» as the strip's first message until the server has the receipt (owner
 *  pick 23.12.2026, «one question at a time»). The board under it works all the while. */
function Handover({ incidentId, screenMaySleep }: { incidentId: string; screenMaySleep: boolean }) {
  const az = appConfig.copy.atemschutz
  const { taken, known, failed, sending, confirm } = usePhoneHandover(incidentId)
  const keepOpen = screenMaySleep ? az.screenMaySleep : undefined
  const asks = known && !taken
  const accept = () => {
    // often the first tap on this phone, and the strip lies outside the board, whose own first tap
    // asks for the notifications (AtemschutzView · primeOnFirstTap)
    if (!isDemoMode()) void ensureNotifyPermission()
    void confirm()
  }
  useMeldung(asks ? {
    id: 'handover',
    kind: 'handover',
    tone: failed ? 'warn' : 'info',
    icon: failed ? 'warn' : undefined,
    title: az.handoverAsk,
    // one sentence under the question: what went wrong, else the screen, else what the tap does
    sub: failed ? az.handoverFailed : keepOpen ?? az.handoverHint,
    sub2: failed ? keepOpen : undefined,
    wrap: true,
    actions: [{ label: az.handoverConfirm, primary: true, busy: sending, disabled: sending, onClick: accept }],
  } : null)
  return screenMaySleep && !asks ? <SleepNote /> : null
}

/** One quiet line under the head whenever no open question says it. */
function SleepNote() {
  return <p className={s.sleepNote} role="note"><Icon id="warn" />{appConfig.copy.atemschutz.screenMaySleep}</p>
}

export function LinkHandover({ incidentId, screenMaySleep = false }: { incidentId?: string; screenMaySleep?: boolean }) {
  if (incidentId) return <Handover incidentId={incidentId} screenMaySleep={screenMaySleep} />
  return screenMaySleep ? <SleepNote /> : null
}
