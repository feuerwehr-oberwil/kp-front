// The parts of the capture page's Rapport tab: one card each, always open.

import type { ReactNode } from 'react'
import { appConfig } from '../config/appConfig'

/** One part with its heading. `optional`: nothing in it is asked for before the Rapport is complete. */
export function RapportPart({ label, optional, children }: { label: string; optional?: boolean; children: ReactNode }) {
  return (
    <section className="cv-card cv-part">
      <h3>{label}{optional && <small>{appConfig.copy.capture.optional}</small>}</h3>
      {children}
    </section>
  )
}

/** A field's label, with «offen» while the Rapport still misses the field. */
export function FieldLabel({ open, children }: { open: boolean; children: ReactNode }) {
  return <span className="cv-label">{children}{open && <em className="cv-open">{appConfig.copy.capture.open}</em>}</span>
}
