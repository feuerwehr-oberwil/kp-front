import { useState } from 'react'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import type { KpRueckDetails } from '../lib/incidents'
import { toast } from '../lib/ui'
import { Button } from './Button'

/** The contact KP Rück has, above the Kontaktperson of the Rapport: it enters the record only with
 *  «Übernehmen». Amber with both answers when both apps changed it. */
export function KpRueckContactOffer({ contact, filled, onAnswer }: {
  contact: NonNullable<KpRueckDetails['contact']>
  /** the Rapport has a Kontaktperson of its own: it can be kept */
  filled: boolean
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
  return (
    <div className={cx('rz-kprueck', contact.conflict && 'is-conflict')} role="group" aria-label={K.contactFrom}>
      <span className="rz-kprueck-text">
        <b>{contact.name || contact.phone}</b>
        <small>{[contact.name && contact.phone, contact.conflict ? K.contactConflict : K.from].filter(Boolean).join(' · ')}</small>
      </span>
      {filled && <Button disabled={busy} onClick={() => void answer(false)}>{K.keepOwn}</Button>}
      <Button disabled={busy} onClick={() => void answer(true)}>{K.take}</Button>
    </div>
  )
}
