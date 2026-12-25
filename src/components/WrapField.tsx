import type { ReactNode } from 'react'
import { cx } from '../lib/cx'

/**
 * Around THE one-line field (its `children`, a ClearableInput) for a text that may be longer than its
 * box: a symbol's text rows («Status») and a Linie's «Text». At rest the whole `value` stands in it, on as
 * many lines as it needs, and the box grows with it; while it is edited it is the plain one-line field,
 * with its own Return, blur and ✕. The text at rest is a layer over the input, which stays the control
 * (06-contextpanel · `.wf`). `className`: the input's own class, so both share one type and inset.
 */
export function WrapField({ value, className, children }: { value: string; className: string; children: ReactNode }) {
  return (
    <span className={cx('wf', value !== '' && 'wf-filled')}>
      {children}
      {value !== '' && <span className={cx('wf-text', className)} aria-hidden>{value}</span>}
    </span>
  )
}
