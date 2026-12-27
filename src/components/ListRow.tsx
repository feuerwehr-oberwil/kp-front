import type { HTMLAttributes, ReactNode } from 'react'
import { Icon } from '../lib/icons'
import { cx } from '../lib/cx'
import { smartHyphens } from '../lib/smartHyphens'

// THE list row, its card and its group, and THE back row (20.10.2026, Karte Haus round 3 · reuse
// audit `component-reuse-2026-10-19`). Four list rows were built in four weeks – the Karte's
// `.row`, the library's `Row`, Objektbesuche's `CardRow`, the devices' `dv-row`/`dv-chapter` –
// each glyph · title/sub · end · chevron with its own sizes, and two «‹ Label» back rows that
// called each other «the twin». A new list of things to open is these; a surface PLACES them
// (`className`, margins) and fills the lead slot, it never re-skins them.
//
// The look is global (13-incident · «THE LIST ROW»), so a `*.module.css` surface can reach it too:
// `.list-row`, `.list-card` (+ `.list-card-rail`, `.list-card-quiet`), `.list-group`, `.back-row`.
//
//   <ListGroup label="Checklisten" end="zum Lesen">
//     <ListRow lead={<Icon id="check" />} title="Aufgaben FU" end="3 Phasen" onClick={…} />
//   </ListGroup>
//   <BackRow label="TLF" onClick={…} />   →   «‹ TLF»

/** One row of a list: lead · title (+ a quiet sub line) · end · chevron. A `<button>` when it
 *  has `onClick` (with the chevron), a static `<div>` without (no chevron, no press). `on` = «where
 *  you are» (the document beside the list shows this row): the ink pill, aria-current. Density
 *  comes from the container: 56px with a 16px title on a `ListCard` (or on its own), the compact
 *  --tap row with a 12.5px title in a `look="rail"` card (a list column beside a document).
 *  `children` go under the text, inside its column – a progress bar (Objektbesuche's rounds).
 *  The title hyphenates only where that saves a line (`lib/smartHyphens`). */
export function ListRow({ lead, title, sub, end, endInTitle, chevron, on, disabled, onClick, className, children, ...rest }: {
  /** the leading slot: a 18px glyph, a hazard chip, a thumbnail, a number – sized by itself */
  lead?: ReactNode
  title: ReactNode
  /** the quiet second line – a device, a reason, a count in words */
  sub?: ReactNode
  /** a short read-out before the chevron – «3 Phasen», «40%», a distance */
  end?: ReactNode
  /** Place the read-out beside the title so details and progress can use the full text width. */
  endInTitle?: boolean
  /** the › at the end; default: shown when the row opens something */
  chevron?: boolean
  on?: boolean
  disabled?: boolean
  onClick?: () => void
  className?: string
  children?: ReactNode
} & Omit<HTMLAttributes<HTMLElement>, 'title' | 'onClick' | 'className' | 'children'>) {
  const heading = <span className="list-row-title" ref={smartHyphens}>{title}</span>
  const readout = end != null && end !== '' && <span className="list-row-end">{end}</span>
  const body = (
    <>
      {lead != null && <span className="list-row-lead">{lead}</span>}
      <span className="list-row-text">
        {endInTitle ? <span className="list-row-heading">{heading}{readout}</span> : heading}
        {sub != null && sub !== '' && <span className="list-row-sub">{sub}</span>}
        {children}
      </span>
      {!endInTitle && readout}
      {(chevron ?? !!onClick) && <Icon id="chevron" className="list-row-chev" />}
    </>
  )
  const cls = cx('list-row', on && 'on', className)
  return onClick
    ? <button type="button" className={cls} onClick={onClick} disabled={disabled} aria-current={on || undefined} {...rest}>{body}</button>
    : <div className={cls} {...rest}>{body}</div>
}

/** Rows on one white card with hairlines between them. `look="rail"`: a list column's rows on
 *  the column's own ground – no card, compact rows with the one corner (the tablet library column,
 *  the Einsatz Checkliste rail). `look="quiet"`: a SECONDARY list under the surface's main content
 *  – no card, no hairlines, the rows' words one step back (medium `--ink-dim` titles, `--ink-faint`
 *  subs and glyphs), the container's row height kept (the Karte panel's «In der Nähe», owner
 *  12.11.2026: it was the one lifted card and out-shouted the plans). */
export function ListCard({ look = 'card', className, children, ...rest }: {
  look?: 'card' | 'rail' | 'quiet'
  className?: string
  children: ReactNode
} & Omit<HTMLAttributes<HTMLDivElement>, 'className'>) {
  return <div className={cx('list-card', look !== 'card' && `list-card-${look}`, className)} {...rest}>{children}</div>
}

/** A labelled group: the eyebrow, then its rows on a `ListCard`. `bare` puts the children straight
 *  under the label (photo cards, a grid). A COUNT sits right after the label, the way the Trupps
 *  board heads read («DRIN 3», «ANLEITUNGEN 12»); `end` is a WORD at the right end («zum Lesen») –
 *  never a count there (duck sweep LISTS.12, 17.11.2026: the library put both in one slot). */
export function ListGroup({ label, count, end, look, bare, className, children }: {
  label: string
  /** how many rows the group shows */
  count?: number
  end?: ReactNode
  look?: 'card' | 'rail' | 'quiet'
  bare?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <section className={cx('list-group', className)} aria-label={label}>
      <div className="list-group-label"><span>{label}{count != null && <span className="list-group-count"> {count}</span>}</span>{end != null && <span className="list-group-end">{end}</span>}</div>
      {bare ? children : <ListCard look={look}>{children}</ListCard>}
    </section>
  )
}

/** THE way one level up: «‹ Label», naming where it goes («‹ TLF», «‹ Checkliste») – never a
 *  bare «Zurück». Quiet (ink-dim, no frame), --tap tall, at the top of the page it leaves. */
export function BackRow({ label, onClick, className, bar }: {
  label: ReactNode; onClick: () => void; className?: string
  /** it stands over the scrolled page: the iPhone app's swipe leaves it in place (lib/swipePicture) */
  bar?: boolean
}) {
  return (
    <button type="button" className={cx('back-row', className)} data-bar={bar ? '' : undefined} onClick={onClick}>
      <Icon id="chevron-left" />{label}
    </button>
  )
}
