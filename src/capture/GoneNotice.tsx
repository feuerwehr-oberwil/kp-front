// What the poster says about an Einsatz it no longer reaches (rapportiert, archiviert or older than
// `alarms.captureOpenDays`), and what this phone still holds for it.

import { appConfig } from '../config/appConfig'
import { getDeploymentConfig } from '../lib/deploymentConfig'
import { fillTemplate } from '../lib/format'
import { Button } from '../components/Button'
import { NoticePage } from '../components/NoticePage'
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

/** The entries that did not arrive, to be read off the phone or copied. */
export function LostEntries({ lines }: { lines: string[] }) {
  return (
    <>
      <p className="cv-lost-head">{appConfig.copy.capture.lostHead}</p>
      <ul className="cv-lost">{lines.map((line) => <li key={line}>{line}</li>)}</ul>
    </>
  )
}

/** In place of the form: why it is gone, what did not arrive, and the way back to the list. */
export function GoneNotice({ lines, onBack }: { lines: string[]; onBack: () => void }) {
  const C = appConfig.copy.capture
  return (
    <NoticePage title={C.goneTitle} hint={fillTemplate(C.goneHint, { days: captureOpenDays() })}>
      {lines.length > 0 && <LostEntries lines={lines} />}
      <Button onClick={onBack}>{C.goneBack}</Button>
    </NoticePage>
  )
}
