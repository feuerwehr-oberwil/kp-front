import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../lib/icons'
import { cx } from '../lib/cx'
import { useBackLayer } from '../lib/overlays/layer'
import s from './DockInfo.module.css'

// Info button for a tool dock — taps open a small popover with usage help (the
// instructions that used to live in the bottom hint bar: tap to place, lock to
// place several, etc.). Tap-toggle rather than hover so it works on a tablet.
// A menu that has the room for its help (the Ansichten popover) uses THE ⓘ, `InfoToggle`, and
// opens the sentence in place instead.
/**
 * THE card a map tool explains itself in: the dark message surface at the bottom-centre of the
 * viewport (on a phone, in the message lane), fixed to the viewport so no dock's transform can
 * drag it off-screen.
 *
 * Shared on purpose. Until review round 7 the ⓘ help below wore this card while «Punkt setzen»'s
 * own instruction was a thin dim pill of its own — two look-alikes a hand's width apart, and the
 * owner read the quiet one as the lesser message (20.10.2026: «different padding and coloration»).
 * One tool, one voice: whoever explains the map does it in here.
 *
 * While it stands, an open Gebäude card hides (not closes) and comes back when it goes: the two
 * share the phone's message lane (owner, sweep 30.10.2026 #7: the Linie tip lay over the card).
 */
export function MapHelpCard({ children, role }: { children: ReactNode; role: 'tooltip' | 'status' }) {
  // data-lane-msg: while it stands, the open Gebäude card steps aside – one thing in the lane at
  // a time (BuildingFloat.module · .pop, sweep 30.10.2026 #7)
  return <span className={s['wb-dock-tip']} role={role} data-lane-msg="" data-msg-lane="">{children}</span>
}

/**
 * `word`: the tile's word under the ⓘ, when the dock wears its words (ToolDock · `worded`).
 *
 * `open`: the card is the parent's, not the tap's. While it is true the card STANDS – no ⓘ tile is
 * drawn (there is nothing to tap open), a press elsewhere does not close it – and it goes when the
 * parent says so. For a tool whose use is a fixed sequence of steps (calibrating the plan's scale,
 * rare-user r4, 17.11.2026: the steps stand open by themselves). `text` may hold one step per line.
 */
export function DockInfo({ text, word, open: standing }: { text: string; word?: string; open?: boolean }) {
  const [tapped, setOpen] = useState(false)
  const open = standing ?? tapped
  // a tapped-open tip goes with the native back alone, as with Esc – the tool stays armed (a standing
  // card is the parent's, and goes when the parent says so)
  useBackLayer(open && standing === undefined, () => setOpen(false))
  const btnRef = useRef<HTMLButtonElement>(null)
  // The floating tip closes on a press anywhere else. `onBlur` alone never fired on an iPhone:
  // Safari does not focus a tapped button, so there was no focus to lose and the tip stayed up
  // until the ⓘ itself was tapped again (sweep 28.10.2026 #21). A press on the ⓘ is left to its
  // own click, which toggles.
  useEffect(() => {
    if (!open || standing !== undefined) return
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node && btnRef.current?.contains(e.target))) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open, standing])
  if (standing !== undefined) return standing ? createPortal(<MapHelpCard role="status">{text}</MapHelpCard>, document.body) : null
  const button = (
    <button
      ref={btnRef}
      className={cx(s['wb-dock-ibtn'], open && s.on, word && 'wb-dock-ibtn-worded')}
      aria-label={text}
      aria-expanded={open}
      onClick={() => setOpen((v) => !v)}
      onBlur={() => setOpen(false)}
      // Escape folds the help away and nothing else (S8, 20.10.2026): stopped here, so the
      // surface's own Escape does not also disarm the tool whose dock this is
      onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false) } }}
    >
      <Icon id="info" />
      {word && <span className="wb-dock-word">{word}</span>}
    </button>
  )
  return (
    <span className={s['wb-dock-info']}>
      {button}
      {/* portal to <body>: the tip is `position: fixed` (bottom-centre of the viewport), but the
          dock's own `transform` would otherwise become its containing block and pin it to the dock
          (off-screen, right edge). Rendering at the body root lets fixed resolve to the viewport. */}
      {open && createPortal(<MapHelpCard role="tooltip">{text}</MapHelpCard>, document.body)}
    </span>
  )
}
