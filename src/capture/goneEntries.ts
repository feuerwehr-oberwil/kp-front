// The words and the day count of the poster's «hier nicht mehr erfassbar» (GoneNotice, CaptureApp).

import { appConfig } from '../config/appConfig'
import { getDeploymentConfig } from '../lib/deploymentConfig'
import type { TextField } from './AngabenSection'

/** the server's default (backend schemas · AlarmsConfig), for a server that does not send it yet */
const OPEN_DAYS = 14
/** how long an Einsatz without a finished Rapport stays on the poster, counted from its start */
export const captureOpenDays = (): number => getDeploymentConfig().alarms?.captureOpenDays ?? OPEN_DAYS

/** «Kurzbericht: Küche gelöscht» – a typed text with its field's name */
export const draftLine = (field: string, text: string): string => {
  const C = appConfig.copy.capture
  const labels: Record<TextField, string> = {
    kontaktperson: C.kontaktperson, kontaktpersonTelefon: C.kontaktpersonTelefon, summary: C.kurzberichtHead,
  }
  return field in labels ? `${labels[field as TextField]}: ${text}` : text
}
