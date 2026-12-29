// What the poster says about an Einsatz it no longer reaches (rapportiert, archiviert or older than
// `alarms.captureOpenDays`), and what this phone still holds for it.

import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import { Button } from '../components/Button'
import { NoticePage } from '../components/NoticePage'
import { captureOpenDays } from './goneEntries'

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
