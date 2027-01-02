import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import type { KpRueckDetails } from '../lib/incidents'
import { useKpRueckAnswer } from '../lib/useKpRueckAnswer'
import { Button } from './Button'

/** The other address or pin of KP Rück under the Ort of the Rapport, after it was decided that each app keeps
 *  its own. «Übernehmen» ends the difference in both. The open question is `KpRueckAddressMeldung`. */
export function KpRueckAddressLine({ address, silent, canEdit, onAnswer }: {
  address: NonNullable<KpRueckDetails['address']>
  silent: boolean
  canEdit: boolean
  onAnswer: (take: boolean) => Promise<void>
}) {
  const K = appConfig.copy.kpRueck
  const { busy, answer } = useKpRueckAnswer(onAnswer)
  return (
    <span className={cx('rz-kprueck', silent && 'is-silent')}>
      <small className="rz-kprueck-text">
        {fillTemplate(K.addressDiffers, { there: address.moved_m == null ? address.address : fillTemplate(K.pinSub, { m: String(address.moved_m) }) })}
      </small>
      {canEdit && <Button disabled={busy} onClick={() => void answer(true)}>{K.take}</Button>}
    </span>
  )
}
