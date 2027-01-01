import { useState } from 'react'
import { appConfig } from '../../config/appConfig'
import { fillTemplate, formatTime, timeOfDay } from '../../lib/format'
import { decideKpRueckLink, type KpRueckLink } from '../../lib/incidents'
import { confirmDialog, toast } from '../../lib/ui'
import { Button } from '../Button'

/** «Mit KP Rück verbunden · Einsatz 14 · Stand 14:32 Uhr» in the Einsatzdaten, with the one place
 *  to separate the two and to join them again. Pale with its last time while KP Rück is silent.
 *  The list brings the new state within its poll; until then the tap's own answer shows. */
export function KpRueckLine({ id, link }: { id: string; link: KpRueckLink }) {
  const C = appConfig.copy.intake.kpRueckLink
  const [decided, setDecided] = useState<{ over: KpRueckLink; released: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const released = decided && decided.over === link ? decided.released : link.status === 'released'
  const decide = async () => {
    if (!released && !(await confirmDialog({
      title: C.releaseTitle, message: C.releaseMsg, confirmLabel: C.release, cancelLabel: appConfig.copy.cancel,
    }))) return
    setBusy(true)
    try {
      await decideKpRueckLink(id, !released)
      setDecided({ over: link, released: !released })
    } catch {
      toast(C.failed, { icon: 'warn', tone: 'fail' })
    } finally {
      setBusy(false)
    }
  }
  const words = [
    released ? C.released : link.silent ? C.silent : C.linked,
    link.number != null && fillTemplate(C.number, { n: String(link.number) }),
    !released && link.as_of && fillTemplate(C.asOf, { t: timeOfDay(formatTime(new Date(link.as_of))) }),
  ].filter(Boolean).join(' · ')
  return (
    <div className={`ip-kp-rueck${released || link.silent ? ' is-pale' : ''}`}>
      <span>{words}</span>
      <Button disabled={busy} onClick={() => void decide()}>{released ? C.reconnect : C.release}</Button>
    </div>
  )
}
