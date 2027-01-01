import { useState } from 'react'
import { appConfig } from '../config/appConfig'
import { shortAddress } from '../lib/deploymentConfig'
import { fillTemplate, formatTime } from '../lib/format'
import type { KpRueckDetails } from '../lib/incidents'
import { toast } from '../lib/ui'
import { useMeldung } from '../lib/useMeldung'

/** «KP Rück meldet eine andere Adresse»: both addresses and one tap. Nothing changes before it, and
 *  a kept address is not asked about again until KP Rück has another one. */
export function KpRueckAddressMeldung({ id, own, offer, onAnswer }: {
  id: string
  own: string | null
  offer: NonNullable<KpRueckDetails['address']>
  onAnswer: (take: boolean) => Promise<void>
}) {
  const K = appConfig.copy.kpRueck
  const [busy, setBusy] = useState(false)
  const answer = async (take: boolean) => {
    setBusy(true)
    try {
      await onAnswer(take)
    } catch {
      toast(K.failed, { icon: 'warn', tone: 'fail' })
    } finally {
      setBusy(false)
    }
  }
  const here = shortAddress(own) ?? appConfig.copy.intake.addressUnknown
  useMeldung(!offer.ask ? null : {
    id: `kp-rueck-address:${id}`,
    kind: 'review',
    tone: 'warn',
    icon: 'warn',
    title: K.addressTitle,
    sub: fillTemplate(K.addressSub, { here, t: offer.at ? formatTime(new Date(offer.at)) : '–', there: offer.address }),
    subLines: 2,
    facts: [offer.address],
    actions: [
      { label: own ? fillTemplate(K.addressKeep, { here }) : K.keepEmpty, disabled: busy, onClick: () => void answer(false) },
      { label: K.take, primary: true, busy, disabled: busy, onClick: () => void answer(true) },
    ],
  })
  return null
}
