// The handed-over Tafel's words to the phone that holds it. Mounted by AtemschutzView on both link
// boards while no Notfall runs; the start page belongs to the QR of one Einsatz, the note about the
// screen to both boards.
import { appConfig } from '../config/appConfig'
import { alarmSample, ensureNotifyPermission } from '../lib/alarm'
import { isDemoMode } from '../lib/deploymentConfig'
import { Icon } from '../lib/icons'
import type { GuideRules } from '../lib/linkGuide'
import { usePhoneHandover } from '../lib/useLinkHandover'
import { useMeldung } from '../lib/useMeldung'
import type { Trupp } from '../types'
import { LinkStart } from './LinkStart'
import s from './Atemschutz.module.css'

/** The start page until this phone has taken over (the server's receipt). It never comes over a board
 *  somebody already works on: after the first touch, and after a confirmation that failed, the same
 *  question stands in the strip instead, and the board stays in reach. */
function Handover({ incidentId, screenMaySleep, place, trupps, rules }: {
  incidentId: string; screenMaySleep: boolean; place: string; trupps: readonly Trupp[]; rules: GuideRules
}) {
  const az = appConfig.copy.atemschutz
  const { taken, known, failed, sending, working, setWorking, confirm } = usePhoneHandover(incidentId)
  const keepOpen = screenMaySleep ? az.screenMaySleep : undefined
  const asks = known && !taken
  const accept = () => {
    // often the first tap on this phone, and both the start page and the strip lie outside the board,
    // whose own first tap asks for the notifications (AtemschutzView · primeOnFirstTap)
    if (!isDemoMode()) void ensureNotifyPermission()
    void confirm()
  }
  const inStrip = asks && working && (failed || !sending)
  useMeldung(inStrip ? {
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
  if (asks && !working) {
    return <LinkStart place={place} trupps={trupps} rules={rules} onStart={() => {
      // the demo's alarm is silent, so its start page promises no tone
      if (!isDemoMode()) void alarmSample()
      setWorking(true)
      accept()
    }} />
  }
  return screenMaySleep && !inStrip ? <SleepNote /> : null
}

/** One quiet line under the head whenever no open question says it. */
function SleepNote() {
  return <p className={s.sleepNote} role="note"><Icon id="warn" />{appConfig.copy.atemschutz.screenMaySleep}</p>
}

export function LinkHandover({ incidentId, screenMaySleep = false, ...start }: {
  incidentId?: string; screenMaySleep?: boolean
  /** what the start page shows (LinkStart) */
  place: string; trupps: readonly Trupp[]; rules: GuideRules
}) {
  if (incidentId) return <Handover incidentId={incidentId} screenMaySleep={screenMaySleep} {...start} />
  return screenMaySleep ? <SleepNote /> : null
}
