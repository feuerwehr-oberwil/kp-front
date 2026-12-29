import { appConfig } from '../config/appConfig'
import type { Trupp } from '../types'
import { foreignContactAgo } from './contactEcho'
import { fillTemplate } from './format'
import { serverNow } from './serverClock'
import { confirmDialog } from './ui'

/** A Kontakt another device confirmed under 60 s ago ASKS before a second one is written (rule:
 *  lib/contactEcho). True = go on; false = the operator said the first one stands. Every «Kontakt»
 *  door asks this. «OK» is the filled, focused answer, so a reflex tap or Return writes nothing.
 *  Answers `true` at once when there is nothing to ask: a Kontakt is written within its own tap. */
export function askContactEcho(t: Trupp): true | Promise<boolean> {
  const ago = foreignContactAgo(t, serverNow())
  if (ago == null) return true
  const az = appConfig.copy.atemschutz
  return confirmDialog({
    title: az.contactEchoTitle,
    message: fillTemplate(az.contactEchoMsg, { name: typeof t.no === 'number' ? fillTemplate(az.contactEchoWho, { n: t.no }) : t.name, s: ago }),
    confirmLabel: az.contactEchoAgain,
    cancelLabel: az.contactEchoOk,
    safeAnswer: 'cancel',
  })
}
