import { Fragment, useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { fillTemplate, formatSymbolName } from '../lib/format'
import { Icon } from '../lib/icons'
import { useOnlyOpenCard } from '../lib/floatCards'
import { useLayer } from '../lib/overlays/layer'
import { useScrollEdges } from '../lib/overlays/useScrollEdges'
import { useRailLabels } from '../lib/useDevicePrefs'
import type { PersonsOverview, PersonsRow } from '../lib/personsOverview'
import { ListGroup, ListRow } from './ListRow'
import r from './ReadingsChip.module.css'
import s from './PersonsChip.module.css'

/**
 * «Personen» in the floating chip row – the Karte's and every plan's, beside «Messungen» (owner
 * picks, 24.12.2026). The chip wears the persons on a «Rettung» that is not «gerettet»; a tap
 * opens the «Personenübersicht»: the «Rettung» symbols under a head per Status with its sum, then
 * the counted collection points – two lists, never one sum (lib/personsOverview). A tap on a head
 * folds its rows; «gerettet» starts shut, and the fold is not kept: each opening starts like that.
 * A row goes to its symbol and closes the card. Nothing here is typed, stored or printed.
 * Rendered only while a counted symbol stands on the picture. Chip, dock and way out are the
 * «Messungen» list's (ReadingsChip): a tile on a phone, one card of the row at a time, Esc, the
 * chip, a tap beside it or the native back close it.
 */
export function PersonsChip({ overview, compact = false, onGo }: {
  overview: PersonsOverview
  /** a phone: the tile – the number over the word (09-whiteboard · .wb-tile) */
  compact?: boolean
  onGo: (row: PersonsRow) => void
}) {
  const [open, setOpen] = useState(false)
  // the heads the operator folded or opened since the card opened, by their Status
  const [folds, setFolds] = useState<Record<string, boolean>>({})
  const worded = useRailLabels() === 'short'
  const { groups, points } = overview
  const shown = open && groups.length + points.length > 0
  useOnlyOpenCard(shown, () => setOpen(false))
  const anchor = useRef<HTMLSpanElement>(null)
  const chip = useRef<HTMLButtonElement>(null)
  useLayer({ open: shown, onClose: () => setOpen(false), inside: [anchor], returnFocus: chip })
  const scroll = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(scroll)
  if (!groups.length && !points.length) return null
  const C = appConfig.copy.building
  const label = fillTemplate(C.personsChipLabel, { n: overview.open })
  // amber while somebody is not yet rescued, quiet at 0
  const badge = <span className={cx(s.badge, !overview.open && s.none)}>{overview.open}</span>
  const go = (row: PersonsRow) => { setOpen(false); onGo(row) }
  const place = (row: PersonsRow) => <span className={r.where}>{row.where}</span>
  return (
    <span className={cx(r.anchor, s.anchor)} ref={anchor}>
      <button ref={chip} type="button" className={cx('wb-scale-chip wb-tile', open && 'arm', !worded && 'wb-chip-bare')} aria-expanded={open}
        // bare, a hold names it and opens nothing (lib/holdTooltip · data-holdname)
        data-holdname={!worded || undefined}
        title={label} aria-label={label} onClick={() => { setFolds({}); setOpen(!open) }}>
        {/* the number leads a tile (over the word), the word leads a chip */}
        {compact ? <>{badge}{worded && <span>{C.personsChip}</span>}</> : <>{worded && <span>{C.personsChip}</span>}{badge}</>}
        {open && worded && <Icon id="chevron-down" className="wb-chip-chev" />}
      </button>
      {shown && (
        <div className={cx(r.pop, s.card)} role="dialog" aria-label={C.personsTitle}>
          {/* the head stays, ONE body scrolls under it (docs/ui-conventions · scroll body) */}
          <div className={s.title}><b>{C.personsTitle}</b><span>{C.personsSource}</span></div>
          <div className={cx(s.scroll, edges)} ref={scroll}>
            {groups.length > 0 && (
              <ListGroup label={C.personsRescues} end={fillTemplate(C.personsOpen, { n: overview.open })} look="rail">
                {groups.map((g) => {
                  const key = g.status.toLocaleLowerCase('de')
                  const shut = folds[key] ?? g.rescued
                  return (
                    <Fragment key={key}>
                      {/* a Status head: its sum, the words on the symbols, how many symbols; a tap folds
                          its rows. Not a ListRow: it opens nothing, it folds what stands under it. */}
                      <button type="button" className={cx(s.head, g.rescued && s.done)} aria-expanded={!shut}
                        onClick={() => setFolds({ ...folds, [key]: !shut })}>
                        <b className={s.n}>{g.n}</b>
                        <span className={s.status}>{g.status || C.personsNoStatus}</span>
                        <span className={s.symbols}>{g.rows.length === 1 ? C.personsSymbolsOne : fillTemplate(C.personsSymbols, { n: g.rows.length })}</span>
                        <Icon id={shut ? 'chevron-down' : 'chevron-up'} />
                      </button>
                      {!shut && g.rows.map((row) => (
                        // the Beschriftung names the row; without one it is the symbol's name, in grey
                        <ListRow key={row.id} onClick={() => go(row)} className={cx(g.rescued && s.done, !row.label && s.unnamed)}
                          lead={<b className={s.n}>{row.n}</b>} title={row.label || formatSymbolName(row.symbol)} end={place(row)} />
                      ))}
                    </Fragment>
                  )
                })}
              </ListGroup>
            )}
            {points.length > 0 && (
              <ListGroup label={C.personsPoints} look="rail">
                {points.map((row) => (
                  <ListRow key={row.id} onClick={() => go(row)} lead={<b className={s.n}>{row.n}</b>}
                    title={formatSymbolName(row.symbol)} sub={row.label} end={place(row)} />
                ))}
              </ListGroup>
            )}
            {groups.length > 0 && points.length > 0 && <p className={s.foot}>{C.personsFoot}</p>}
          </div>
        </div>
      )}
    </span>
  )
}
