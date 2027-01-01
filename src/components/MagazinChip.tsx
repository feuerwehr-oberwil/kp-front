import { useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { cardCell, useOnlyOpenCard, useOtherCells } from '../lib/floatCards'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { readsStrip } from '../lib/laneVars'
import { useLayer } from '../lib/overlays/layer'
import { useScrollEdges } from '../lib/overlays/useScrollEdges'
import { rankAbbr } from '../lib/rank'
import { useRailLabels } from '../lib/useDevicePrefs'
import type { MagazinPerson } from '../lib/attendanceOrt'
import { ListCard, ListRow } from './ListRow'
import r from './ReadingsChip.module.css'
import s from './PersonsChip.module.css'

/**
 * «Magazin» in the Karte's chip row: how many people the Anwesenheit has at the Magazin, and on a
 * tap their names (lib/attendanceOrt · magazinCrew). Only to read: nothing is picked, called or
 * logged. ⚠️ «Magazin», never «bereit» – the app knows where somebody is, not who is free.
 * The host draws it only while somebody is there. Chip, dock and way out are the «Personen» chip's.
 */
export function MagazinChip({ people, compact = false }: {
  people: MagazinPerson[]
  /** a phone: the tile – the number over the word, or under the glyph where the words are off: a
   *  bare number would read as the «Personen» tile beside it (09-whiteboard · .wb-tile) */
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const worded = useRailLabels() === 'short'
  useOnlyOpenCard(open, () => setOpen(false))
  const anchor = useRef<HTMLSpanElement>(null)
  const chip = useRef<HTMLButtonElement>(null)
  const others = useOtherCells(anchor)
  useLayer({ open, onClose: () => setOpen(false), inside: [anchor, ...others], returnFocus: chip })
  const A = appConfig.copy.anwesenheit
  const label = fillTemplate(A.magazinChipLabel, { n: people.length })
  const badge = <span className={cx(s.badge, s.none)}>{people.length}</span>
  const word = worded && <span>{A.ortStation}</span>
  return (
    <span className={cx(r.anchor, s.anchor)} ref={anchor} {...cardCell}>
      <button ref={chip} type="button" className={cx('wb-scale-chip wb-tile', open && 'arm', !worded && 'wb-chip-bare')} aria-expanded={open}
        data-holdname={!worded || undefined} title={label} aria-label={label} onClick={() => setOpen(!open)}>
        {compact ? <>{!worded && <Icon id="station" />}{badge}{word}</> : <><Icon id="station" />{word}{badge}</>}
        {open && worded && <Icon id="chevron-down" className="wb-chip-chev" />}
      </button>
      {open && <MagazinCard people={people} />}
    </span>
  )
}

function MagazinCard({ people }: { people: MagazinPerson[] }) {
  const scroll = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(scroll)
  const A = appConfig.copy.anwesenheit
  return (
    <div className={cx(r.pop, s.card)} ref={readsStrip} role="dialog" aria-label={A.magazinTitle}>
      <div className={s.title}><b>{A.magazinTitle}</b><span>{A.magazinSource}</span></div>
      {/* rows with nothing to press: the list itself takes the focus, so the arrow keys scroll it */}
      <div className={cx(s.scroll, edges)} ref={scroll} role="group" aria-label={A.magazinTitle} tabIndex={0}>
        <ListCard look="rail">
          {people.map((p) => <ListRow key={p.id} title={p.displayName} end={rankAbbr(p.rank)} />)}
        </ListCard>
      </div>
    </div>
  )
}
