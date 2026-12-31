// The handed-over Tafel's words to the phone that holds it. Mounted by AtemschutzView on both link
// boards; the start page belongs to the QR of one Einsatz, the note about the
// screen to both boards.
import type { ComponentProps } from 'react'
import { appConfig } from '../config/appConfig'
import { alarmSample, ensureNotifyPermission } from '../lib/alarm'
import { isDemoMode } from '../lib/deploymentConfig'
import { Icon } from '../lib/icons'
import { usePhoneHandover } from '../lib/useLinkHandover'
import { useMeldung } from '../lib/useMeldung'
import { LinkStart } from './LinkStart'
import s from './Atemschutz.module.css'

/** What the start page shows (LinkStart). */
type Start = Omit<ComponentProps<typeof LinkStart>, 'onStart'>

/** The start page until this phone has taken over (the server's receipt). It never comes over a board
 *  somebody already works on: after the first touch, and after a confirmation that failed, the same
 *  question stands in the strip instead, and the board stays in reach. */
function Handover({ incidentId, screenMaySleep, quiet, ...start }: Start & { incidentId: string; screenMaySleep: boolean; quiet: boolean }) {
  const az = appConfig.copy.atemschutz
  const { taken, known, failed, sending, working, setWorking, confirm } = usePhoneHandover(incidentId, quiet)
  const keepOpen = screenMaySleep ? az.screenMaySleep : undefined
  const asks = known && !taken
  const accept = () => {
    // often the first tap on this phone, and both the start page and the strip lie outside the board,
    // whose own first tap asks for the notifications (AtemschutzView · primeOnFirstTap)
    if (!isDemoMode()) void ensureNotifyPermission()
    void confirm()
  }
  const inStrip = !quiet && asks && working && (failed || !sending)
  useMeldung(inStrip ? {
    id: 'handover',
    kind: 'handover',
    tone: failed ? 'warn' : 'info',
    icon: failed ? 'warn' : undefined,
    // a confirmation that failed is one sentence beside its button: on a short phone every line more
    // pushes «Kontakt» out of view, and the start page has said the rest
    title: failed ? az.handoverFailed : az.handoverAsk,
    sub: failed ? undefined : keepOpen ?? az.handoverHint,
    short: true,
    wrap: true,
    actions: [{ label: az.handoverConfirm, primary: true, busy: sending, disabled: sending, onClick: accept }],
  } : null)
  if (quiet) return null
  if (asks && !working) {
    return <LinkStart {...start} onStart={() => {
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

/** `quiet`: a Notfall runs. Nothing is said, but what this phone already did is kept, so the start page
 *  does not come back over the board afterwards. */
export function LinkHandover({ incidentId, screenMaySleep = false, quiet = false, ...start }: Start & {
  incidentId?: string; screenMaySleep?: boolean; quiet?: boolean
}) {
  if (incidentId) return <Handover incidentId={incidentId} screenMaySleep={screenMaySleep} quiet={quiet} {...start} />
  return screenMaySleep && !quiet ? <SleepNote /> : null
}
