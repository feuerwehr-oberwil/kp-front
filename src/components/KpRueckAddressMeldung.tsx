import { useState } from 'react'
import { appConfig } from '../config/appConfig'
import { shortAddress } from '../lib/deploymentConfig'
import { fillTemplate, formatTime } from '../lib/format'
import type { KpRueckDetails } from '../lib/incidents'
import { toast } from '../lib/ui'
import { useMeldung } from '../lib/useMeldung'

/** «KP Rück meldet eine andere Adresse», or the same one with the pin somewhere else: both and one tap. Nothing changes before it, and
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
  const at = offer.at ? formatTime(new Date(offer.at)) : ''
  const moved = offer.moved_m != null
  useMeldung(!offer.ask ? null : {
    id: `kp-rueck-address:${id}`,
    kind: 'review',
    tone: 'warn',
    icon: 'warn',
    title: moved ? K.pinTitle : K.addressTitle,
    sub: moved
      ? [fillTemplate(K.pinSub, { m: String(offer.moved_m) }), at].filter(Boolean).join(' · ')
      : fillTemplate(at ? K.addressSub : K.addressSubNoTime, { here, t: at, there: offer.address }),
    subLines: 2,
    facts: [offer.address],
    actions: [
      { label: moved ? K.pinKeep : own ? fillTemplate(K.addressKeep, { here }) : K.keepEmpty, disabled: busy, onClick: () => void answer(false) },
      { label: K.take, primary: true, busy, disabled: busy, onClick: () => void answer(true) },
    ],
  })
  return null
}
