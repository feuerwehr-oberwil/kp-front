// The four groups of fields on the capture page's Rapport tab share this accordion.

import type { ReactNode } from 'react'
import { Icon } from '../lib/icons'

function AccHead({ open, label, sub, onToggle }: { open: boolean; label: string; sub: string; onToggle: () => void }) {
  return (
    <button type="button" className={`cv-acc-head${open ? ' on' : ''}`} aria-expanded={open} onClick={onToggle}>
      <span className="cv-acc-label">{label}</span>
      <span className="cv-acc-sub">{sub}</span>
      {/* the one fold grammar: the global `.chev`, turned by aria-expanded (29.09.2026) */}
      <Icon id="chevron-down" className="chev" />
    </button>
  )
}

/** Keep the heading in view when a taller group above it closes. */
export function AccSection({ open, label, sub, onToggle, sectionRef, children }: {
  open: boolean
  label: string
  sub: string
  onToggle: () => void
  sectionRef: (el: HTMLElement | null) => void
  children: ReactNode
}) {
  return (
    <section className="cv-card cv-acc-card" ref={sectionRef}>
      <AccHead open={open} label={label} sub={sub} onToggle={onToggle} />
      {open && <div className="cv-acc-body">{children}</div>}
    </section>
  )
}
