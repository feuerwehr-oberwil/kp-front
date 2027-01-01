// The parts of the capture page's Rapport tab: one card each, always open.

import type { ReactNode } from 'react'
import { appConfig } from '../config/appConfig'
import { Button } from '../components/Button'

/** One part with its heading. `optional`: nothing in it is asked for before the Rapport is complete. */
export function RapportPart({ label, optional, children }: { label: string; optional?: boolean; children: ReactNode }) {
  return (
    <section className="cv-card cv-part">
      <h3>{label}{optional && <small>{appConfig.copy.capture.optional}</small>}</h3>
      {children}
    </section>
  )
}

/** «Gibt es nicht», said on purpose – the tablet Rapport's model and words (docs/ui-conventions.md ·
 *  Editor sheets: «none»): a button that sets the answer, then the dashed read-out with «Ändern».
 *  The caller offers it only while the field is empty, and hides the field once it is answered. */
export function NoneAnswer({ none, label, answer = label, busy, onChange }: {
  none: boolean | undefined
  label: string
  /** the read-out, when it says more than the button */
  answer?: string
  busy?: boolean
  onChange: (none: boolean) => void
}) {
  if (!none) return <Button className="cv-none" disabled={busy} onClick={() => onChange(true)}>{label}</Button>
  return (
    <div className="rz-none cv-none">
      <span className="rz-none-val">{answer}</span>
      <Button disabled={busy} onClick={() => onChange(false)}>{appConfig.copy.preflight.entfaelltUndo}</Button>
    </div>
  )
}

/** A field's label, with «offen» while the Rapport still misses the field. */
export function FieldLabel({ open, children }: { open?: boolean; children: ReactNode }) {
  return <span className="cv-label">{children}{open && <em className="cv-open">{appConfig.copy.capture.open}</em>}</span>
}
