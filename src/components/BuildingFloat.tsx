import { useCallback, useEffect, useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { cx } from '../lib/cx'
import type { BuildingInfo } from '../lib/api/building'
import { buildingChipSummary } from '../lib/buildingCard'
import { cardCell, useOnlyOpenCard, useOtherCells } from '../lib/floatCards'
import { useLayer } from '../lib/overlays/layer'
import { useIsPhone } from '../lib/useIsPhone'
import { useRailLabels } from '../lib/useDevicePrefs'
import { BuildingCard } from './BuildingCard'
import s from './BuildingFloat.module.css'
import { readsStrip } from '../lib/laneVars'

/**
 * The Gebäude-Steckbrief ON the surface (owner, 09.10.2026: «on the map directly, not in the
 * dropdown»): one chip of the floating family in the bottom-left chip row — the Karte's own row,
 * and the plan's row beside the Objekt chip — that opens the card docked one row above it.
 *
 * ⚠️ In the ROW, not pinned to the building on the map. A geo-anchored chip lies exactly where the
 * Lage is drawn (Brandherd, Fahrzeuge, the first Trupp all stand at the Einsatzort), moves with every
 * pan, and has no plan-side twin. The row never covers a symbol, it is the same place on both
 * surfaces (Lage ↔ Plan), and the floating row already budgets for it (15-mobile · --float-row,
 * the message lane stands above it). The card is non-modal: no scrim, nothing trapped. ✕, the
 * chip, Esc, the native back and a tap beside it close it – a tap on the MAP beside it ONLY closes
 * it, it never pans, selects or places on the map under it (lib/overlays/layer, owner call 2,
 * 17.11.2026). A tap on a rail, the tool bar or the head closes it AND does what it says (owner
 * pick UX journeys M·2, 25.11.2026 – replaces call 2 for those bars: the card is open on every
 * first visit, and «Symbol» doing nothing on the first tap read as a frozen app).
 *
 * ONE card with «Personen» (09-whiteboard · .wb-join): this chip is the card's building cell, the
 * persons are the cell beside it (PersonsChip), and on a tablet what opens stands on the two
 * without a gap. So a hazard is said once: the cell names it with the PV's power («⚠ Gas · PV
 * 35.6 kW», open or closed) and the card above leaves the PV line out. Without a hazard the cell
 * reads «Gebäude-Info» – not «Gebäude» + the storey glyph: that is the rail's Gebäude tile, a
 * surface of its own. Open, only a phone's tile is lit: there the card stands apart from it.
 * Nothing to say → no cell (lib/buildingCard · hasBuildingContent).
 * With «Beschriftung der Werkzeugleisten» off (owner, Üben feedback 27.11.2026) the word goes, as
 * the bars' words do – ⓘ alone, or ⚠ + the hazard words, which are the fact and stay.
 *
 * ⚠️ On a PHONE it is a TILE, always (button round 17.11.2026, owner pick 12C + follow-up «the whole
 * phone floating row = tiles»; 09-whiteboard · .wb-tile): the 22px glyph over its 11/700 word, the
 * family's height, like the Eintrag FAB and the building / Objekt tile it shares a glass with. The
 * word is «Info» – the building tile beside it already says «Gebäude» or the street – or, with a
 * hazard, the hazard words in the hazard tone under the ⚠ («⚠ Heizöl»). The SHAPE never flips with
 * the content any more (12A / 16.11. switched chip ↔ tile on a hazard); a long hazard list
 * ellipsises inside the capped tile, and `aria-label` / `title` keep the full sentence. Beside the
 * street it is the tile that gives way first (round 18.11.2026 #2 – the street is spelt out).
 *
 * ⚠️ ONE action, so one glyph and one label (owner, 09.11.2026 – mock nov09-gebaeude-sofort, «do not
 * split»): the Objekt's Sofortmassnahmen are a count badge on the chip («Gebäude-Info ②»), the way
 * every count in the app is shown – no second glyph and word behind a divider, which read as a
 * second button. The same on a tablet, a phone and the plan's row; the label spells it out.
 *
 * The FIRST time this device shows the Karte of an Einsatz whose building has anything to show,
 * the card opens by itself (`autoOpen`, lib/buildingFirstOpen —
 * the workspace decides when); closing it marks it read (`onRead`). The plan's row never passes it.
 */
export function BuildingFloat({ info, autoOpen = false, waits = false, onRead }: {
  info: BuildingInfo | null
  /** the card's FIRST open on this device (lib/buildingFirstOpen): it opens by itself while this
   *  is true — still non-modal, the map stays live — and stays as the operator leaves it */
  autoOpen?: boolean
  /** something more urgent stands on a phone's screen: `autoOpen` is off for it */
  waits?: boolean
  /** the card was closed (✕, Esc, the chip): it has been read */
  onRead?: () => void
}) {
  const [open, setOpen] = useState(autoOpen)
  const [byHand, setByHand] = useState(false)
  // React's «adjust state while rendering»: the moment `autoOpen` turns on, the card opens
  const [auto, setAuto] = useState(autoOpen)
  if (autoOpen !== auto) { setAuto(autoOpen); if (autoOpen) setOpen(true) }
  // …and one that opened by itself steps aside unread when an alarm comes; `autoOpen` brings it back
  const [waited, setWaited] = useState(waits)
  if (waits !== waited) { setWaited(waits); if (waits && !byHand) setOpen(false) }
  const summary = buildingChipSummary(info)
  const phone = useIsPhone()
  const worded = useRailLabels() === 'short'
  const read = useRef(onRead)
  useEffect(() => { read.current = onRead })
  const close = useCallback(() => { setOpen(false); setByHand(false); read.current?.() }, [])
  // one card of the chip row at a time: another opening closes this one (lib/floatCards)
  useOnlyOpenCard(open, close)
  // the way out is every layer's (lib/overlays/layer, 17.11.2026): a tap beside the card only
  // closes it (it did nothing), Esc closes it ALONE – it used to also drop the Lage's selection or
  // put the Plan's placement down with the same press – the native back closes it, and focus goes
  // back to the chip. A rail / tool / head tile goes through (`throughBars`, owner pick M·2).
  const anchor = useRef<HTMLSpanElement>(null)
  const chip = useRef<HTMLButtonElement>(null)
  const others = useOtherCells(anchor)
  useLayer({ open, onClose: close, inside: [anchor, ...others], returnFocus: chip, throughBars: true })
  if (!summary) return null
  const C = appConfig.copy.building
  // a phone's tile is narrow: with a second hazard the power would be cut, so the card keeps it
  const words = phone && summary.words.length > 1 ? summary.words : summary.full
  return (
    <span className={s.anchor} ref={anchor} {...cardCell}>
      <button
        ref={chip}
        type="button"
        // the floating family's own chip (`.wb-scale-chip`), a tile on a phone (`.wb-tile`) — the
        // module only adds the hazard tone and the count badge
        className={cx('wb-scale-chip wb-tile', open && phone && 'arm', summary.hazard && s.hazard, !worded && !summary.hazard && 'wb-chip-bare')}
        aria-label={summary.label}
        title={summary.label}
        aria-expanded={open}
        // bare (words off, no hazard), a hold names it and opens nothing (lib/holdTooltip · data-holdname)
        data-holdname={(!worded && !summary.hazard) || undefined}
        onClick={() => { if (open) close(); else { setByHand(true); setOpen(true) } }}
      >
        <Icon id={summary.hazard ? 'warn' : 'info'} />
        {/* a KNOWN hazard is its words in the hazard tone: in ink the chip read as one more neutral
            control. The plate stays neutral – no fill, this is a fact to read, not an alarm. */}
        {/* «Beschriftung … Aus» (owner, Üben feedback 27.11.2026): the word «Gebäude-Info» / «Info»
            goes like the bars' words, the hazard words stay – they are the fact, not a name */}
        {summary.hazard ? <span><b className={s.words}>{words.join(' · ')}</b></span>
          : worded && <span>{phone ? C.chipTitleShort : C.chipTitle}</span>}
        {/* the Objekt's Sofortmassnahmen are inside: their count, in the one count-badge idiom –
            while the card is open it shows them. No chevron, open or closed: the card has its ✕ */}
        {summary.measures > 0 && !open && <span className={s.count} aria-hidden>{summary.measures}</span>}
      </button>
      {open && (
        <div className={s.pop} ref={readsStrip} data-msg-lane="" role="dialog" aria-label={C.title}>
          <BuildingCard info={info} onClose={close} pvSaid={words === summary.full} />
        </div>
      )}
    </span>
  )
}
