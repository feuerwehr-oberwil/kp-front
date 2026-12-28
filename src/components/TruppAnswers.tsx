// The Trupp form's answers as a list, on the phone: one line per field with what it says now. A line
// opens its field in place (`children`) or a number sheet (no `children`). Placed by TruppForm.
//
// Not a ListRow: that row leads with its title and puts the value at the end; here the VALUE is what
// is read, so every value starts on one edge beside a quiet name.

import { useId, type ReactNode, type Ref } from 'react'
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { cx } from '../lib/cx'
import s from './Atemschutz.module.css'

/** The frame around the lines, under a word that says what they are and that a tap changes them. */
export function AnswerList({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <section className={cx(s.field, s.answers, className)} aria-label={label}>
      <span className="field-label">{label}</span>
      <div className={s.answerList}>{children}</div>
    </section>
  )
}

/** One line. `value` empty = nobody has answered yet: the line says «wählen» in amber. `open` shows
 *  `children` under it. `rowRef` is what a blocked save rings. */
export function AnswerRow({ name, value, open = false, onToggle, dialog = false, label, className, rowRef, children }: {
  name: string
  value: ReactNode
  open?: boolean
  onToggle: () => void
  /** the line opens a sheet instead of a field under it */
  dialog?: boolean
  /** the line's spoken name, where the value on screen is not plain text */
  label?: string
  className?: string
  rowRef?: Ref<HTMLDivElement>
  children?: ReactNode
}) {
  const bodyId = useId()
  return (
    <div ref={rowRef} className={cx(s.answer, className)}>
      <button type="button" className={cx('row-go', s.answerRow)} onClick={onToggle} aria-label={label}
        {...(dialog ? { 'aria-haspopup': 'dialog' } : { 'aria-expanded': open, 'aria-controls': open ? bodyId : undefined })}>
        <span className={s.answerName}>{name}</span>{' '}
        <span className={cx('row-go-text', !value && s.answerOpen)}>{value || appConfig.copy.atemschutz.answerPick}</span>
        <span className="row-go-word"><Icon id={dialog ? 'chevron' : 'chevron-down'} className={cx(open && s.answerTurned)} /></span>
      </button>
      {open && <div id={bodyId} className={s.answerBody}>{children}</div>}
    </div>
  )
}
