import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { formatTime } from '../lib/format'
import type { KpRueckDetails } from '../lib/incidents'
import { useKpRueckAnswer } from '../lib/useKpRueckAnswer'
import { Button } from './Button'

/** The contact KP Rück has, above the Kontaktperson of the Rapport: it enters the record only with
 *  «Übernehmen». Amber with both answers when both apps changed it. Without `ask` it was decided that each app
 *  keeps its own: the other one stays to see and to take. Empty: it was cleared there. It says when it was set,
 *  if that is known, and is pale while KP Rück is not reachable. */
export function KpRueckContactOffer({ contact, filled, silent, onAnswer }: {
  contact: NonNullable<KpRueckDetails['contact']>
  /** the Rapport has a Kontaktperson of its own: it can be kept. Without one, a question
   *  (`conflict`) means that it was cleared here, and it can stay empty. */
  filled: boolean
  silent: boolean
  onAnswer: (take: boolean) => Promise<void>
}) {
  const K = appConfig.copy.kpRueck
  const { busy, answer } = useKpRueckAnswer(onAnswer)
  const cleared = !contact.name && !contact.phone
  const at = contact.at && formatTime(new Date(contact.at))
  return (
    <div className={cx('rz-kprueck', contact.conflict && 'is-conflict', silent && 'is-silent')} role="group" aria-label={K.contactFrom}>
      <span className="rz-kprueck-text">
        <b>{cleared ? K.contactCleared : contact.name || contact.phone}</b>
        <small>{[contact.name && contact.phone, contact.conflict ? (filled ? K.contactConflict : K.contactConflictEmpty) : K.from, at].filter(Boolean).join(' · ')}</small>
      </span>
      <span className="rz-kprueck-acts">
        {contact.ask && (filled || contact.conflict) && <Button disabled={busy} onClick={() => void answer(false)}>{filled ? K.keepOwn : K.contactKeepEmpty}</Button>}
        <Button disabled={busy} onClick={() => void answer(true)}>{cleared ? K.takeCleared : K.take}</Button>
      </span>
    </div>
  )
}
