import { Fragment, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { fillTemplate, formatSymbolName } from '../lib/format'
import { Icon } from '../lib/icons'
import { cardCell, useOnlyOpenCard, useOtherCells } from '../lib/floatCards'
import { readsStrip } from '../lib/laneVars'
import { useLayer } from '../lib/overlays/layer'
import { useScrollEdges } from '../lib/overlays/useScrollEdges'
import { useRailLabels } from '../lib/useDevicePrefs'
import { useWordsIfRoom } from '../lib/useWordsIfRoom'
import type { PersonsOverview, PersonsRow } from '../lib/personsOverview'
import { ListGroup, ListRow } from './ListRow'
import r from './ReadingsChip.module.css'
import s from './PersonsChip.module.css'

/**
 * «Personen» in the floating chip row – the Karte's and every plan's: the persons' cell of the ONE
 * card for the building (09-whiteboard · .wb-join, beside BuildingFloat's), so «2 nicht gerettet»
 * stays in view with the building's facts open or closed.
 * The chip wears the persons on a «Rettung» that is not «gerettet» – on a tablet or monitor in
 * words, «Personen · 1 nicht gerettet», and «1 nicht gerettet» in a tight row or with the words of
 * the bars off: a number alone does not say that somebody is still in there. A tap opens the
 * «Personenübersicht» (PersonsCard below). A row goes to its symbol and closes the card. Nothing here is typed, stored or printed.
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
  const worded = useRailLabels() === 'short'
  const counted = overview.groups.length + overview.points.length > 0
  // the last counted symbol went: the card is shut, so it does not open by itself when one returns
  if (open && !counted) setOpen(false)
  const shown = open && counted
  useOnlyOpenCard(shown, () => setOpen(false))
  const anchor = useRef<HTMLSpanElement>(null)
  const chip = useRef<HTMLButtonElement>(null)
  const others = useOtherCells(anchor)
  useLayer({ open: shown, onClose: () => setOpen(false), inside: [anchor, ...others], returnFocus: chip, throughBars: true })
  // a tablet always says what the number counts; «Personen ·» goes first
  useWordsIfRoom(anchor, !compact && worded && counted ? `${overview.open}·${open}` : '')
  if (!counted) return null
  const C = appConfig.copy.building
  const label = fillTemplate(C.personsChipLabel, { n: overview.open })
  // amber while somebody is not yet rescued, quiet at 0
  const badge = <span className={cx(s.badge, !overview.open && s.none)}>{overview.open}</span>
  return (
    <span className={cx(r.anchor, s.anchor)} ref={anchor} {...cardCell}>
      <button ref={chip} type="button" className={cx('wb-scale-chip wb-tile', open && 'arm', !worded && compact && 'wb-chip-bare')} aria-expanded={open}
        // bare, a hold names it and opens nothing (lib/holdTooltip · data-holdname)
        data-holdname={(!worded && compact) || undefined}
        title={label} aria-label={label} onClick={() => setOpen(!open)}>
        {/* the number leads a tile (over the word), the word leads a chip */}
        {compact ? <>{badge}{worded && <span>{C.personsChip}</span>}</>
          : <>{worded && <><span className={s.name}>{C.personsChip}</span><span className={s.name}>·</span></>}{badge}<span className={s.says}>{C.personsChipOpen}</span></>}
        {open && worded && <Icon id="chevron-down" className="wb-chip-chev" />}
      </button>
      {shown && <PersonsCard overview={overview} onGo={(row) => { setOpen(false); onGo(row) }} />}
    </span>
  )
}

/**
 * The «Personenübersicht»: the «Rettung» symbols under a head per Status with its sum, then the
 * counted collection points – two lists, never one sum (lib/personsOverview). A tap on a head
 * folds its rows. «gerettet» starts shut, and the fold is not kept: the card is mounted per
 * opening, so each one starts like that. The head stays, ONE body scrolls under it.
 */
function PersonsCard({ overview: { groups, points, open }, onGo }: { overview: PersonsOverview; onGo: (row: PersonsRow) => void }) {
  // the heads the operator folded or opened, by their Status
  const [folds, setFolds] = useState<Record<string, boolean>>({})
  const scroll = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(scroll)
  const C = appConfig.copy.building
  /** Fold or open the rows of `head`. Opened rows come into sight: without it a head at the
   *  card's foot only turned its ⌄. The head goes last, so it stays when its rows fill the card. */
  const fold = (key: string, shut: boolean, head: HTMLElement) => {
    // the rows stand before the scroll below looks for them
    flushSync(() => setFolds({ ...folds, [key]: !shut }))
    if (!shut) return
    let last: Element = head
    while (last.nextElementSibling && !last.nextElementSibling.hasAttribute('aria-expanded')) last = last.nextElementSibling
    last.scrollIntoView({ block: 'nearest' })
    head.scrollIntoView({ block: 'nearest' })
  }
  const place = (row: PersonsRow) => <span className={r.where}>{row.where}</span>
  return (
    <div className={cx(r.pop, s.card)} ref={readsStrip} role="dialog" aria-label={C.personsTitle}>
      <div className={s.title}><b>{C.personsTitle}</b><span>{C.personsSource}</span></div>
      <div className={cx(s.scroll, edges)} ref={scroll}>
        {groups.length > 0 && (
          <ListGroup label={C.personsRescues} end={fillTemplate(C.personsOpen, { n: open })} look="rail">
            {groups.map((g) => {
              const key = g.status.toLocaleLowerCase('de')
              const shut = folds[key] ?? g.rescued
              return (
                <Fragment key={key}>
                  {/* a Status head: its sum, the words on the symbols, how many symbols; a tap folds
                      its rows. Not a ListRow: it opens nothing, it folds what stands under it. */}
                  <button type="button" className={cx(s.head, g.rescued && s.done)} aria-expanded={!shut}
                    onClick={(e) => fold(key, shut, e.currentTarget)}>
                    <b className={s.n}>{g.n}</b>
                    <span className={s.status}>{g.status || C.personsNoStatus}</span>
                    <span className={s.symbols}>{g.rows.length === 1 ? C.personsSymbolsOne : fillTemplate(C.personsSymbols, { n: g.rows.length })}</span>
                    <Icon id={shut ? 'chevron-down' : 'chevron-up'} />
                  </button>
                  {!shut && g.rows.map((row) => (
                    // the Beschriftung names the row; without one it is the symbol's name, in grey
                    <ListRow key={row.id} onClick={() => onGo(row)} className={cx(g.rescued && s.done, !row.label && s.unnamed)}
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
              <ListRow key={row.id} onClick={() => onGo(row)} lead={<b className={s.n}>{row.n}</b>}
                title={formatSymbolName(row.symbol)} sub={row.label} end={place(row)} />
            ))}
          </ListGroup>
        )}
        {groups.length > 0 && points.length > 0 && <p className={s.foot}>{C.personsFoot}</p>}
      </div>
    </div>
  )
}
