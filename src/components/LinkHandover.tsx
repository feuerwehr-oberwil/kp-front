// Only the QR for this Einsatz carries a receipt. Both link boards need the wake-lock warning.
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { usePhoneHandover } from '../lib/useLinkHandover'
import { Button } from './Button'
import s from './Atemschutz.module.css'

/** Keep the board usable while the receipt loads or a tap waits for its server timestamp. */
function Confirmation({ incidentId }: { incidentId: string }) {
  const az = appConfig.copy.atemschutz
  const { time, failed, sending, confirm } = usePhoneHandover(incidentId)
  if (time) return <p role="status" className={s.handoverAt}><Icon id="check" />{fillTemplate(az.handoverAt, { time })}</p>
  return (
    <div className={s.handoverAsk}>
      <strong>{az.handoverAsk}</strong>
      <span id="handover-hint">{az.handoverHint}</span>
      {failed && <span role="alert">{az.handoverFailed}</span>}
      <Button variant="primary" block disabled={sending} aria-busy={sending} aria-describedby="handover-hint" onClick={() => void confirm()}>
        {az.handoverConfirm}
      </Button>
    </div>
  )
}

export function LinkHandover({ incidentId, screenMaySleep }: { incidentId?: string; screenMaySleep?: boolean }) {
  const az = appConfig.copy.atemschutz
  if (!screenMaySleep && !incidentId) return null
  return (
    <div className={s.handover}>
      {screenMaySleep && (
        <div className={s.sleepNotice} role="status">
          <Icon id="warn" />
          <div><strong>{az.screenMaySleep}</strong>{az.screenMaySleepHint}</div>
        </div>
      )}
      {incidentId && <Confirmation incidentId={incidentId} />}
    </div>
  )
}
