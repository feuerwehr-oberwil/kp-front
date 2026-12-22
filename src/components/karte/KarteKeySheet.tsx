// «Karte & Objekte» on a PHONE — the slide-up sheet a field lives in: the search and Gefahrgut
// (owner, review round 3, 17.10.2026: «just another slide-up», the same as Ebenen). The frame IS
// Ebenen's (`.layers-card`: flush with the bottom edge and both sides, over the bar, hugging its
// content up to the cap, pushed down to close); its FIRST line is the field with the ✕ beside it,
// and what the field finds scrolls under it.
//
// With the keyboard up the sheet keeps that height but stands ON the keyboard's top edge, never
// taller than the room under the top bar less a strip of map (lib/iosKeyboard · useKeySheet →
// `data-kb`, `--ks-bottom`, `--ks-max`); the field stays the sheet's top line, so it is always in
// sight and iOS has no reason to move the page. When the keyboard goes (✓ or a tap elsewhere) the
// sheet drops back to its normal place with the result, until a pick or the ✕.
//
// ONLY THE BODY SCROLLS (owner, review round 4, 17.10.2026: «scrolling in the main search bar is
// rather ugly and moves everything. ensure it only scrolls the listed objects»): with the keyboard
// up the grab bar and the field line are the sheet's handle, the body is the list's alone — a drag
// over it never pulls the sheet (useSwipeDismiss · headOnly). With the keyboard DOWN the sheet
// closes like Ebenen (owner, 01.12.2026: the search «doesn't close properly with pulling down»):
// a pull anywhere — the resting field included, the list at its top — takes it down; a push up
// scrolls the list. The body never bounces or hands its scroll on to the
// page (Karte.module.css · .keyBody), and the search sheet (`fill`) stands at its full height from
// the start, so a growing or shrinking result list never moves the field. A body with NOTHING to
// scroll moves nothing either (review round 6, owner: the empty search «fails» — its featured
// rows were shorter than the sheet, and iOS hands a drag over a box that does not overflow on to the
// page): a touchmove there is cancelled when nothing under the finger can scroll at all, keyboard or
// not (overlays/useMobileScrollLock · useScrollOnlyIn) — a list with room is never cancelled.
//
// A DRAG ON THE BODY CLOSES THE KEYBOARD (owner's pick, review round 11 — iOS Mail's search): past
// a few px of vertical travel the field loses the caret, the sheet drops to its normal place and the
// list scrolls without keys (lib/iosKeyboard · useDragClosesKeyboard). A tap on a row still opens
// it; the grab bar still moves and closes the sheet; a tap on the field brings the keys back.

import { useRef, type ReactNode } from 'react'
import { appConfig } from '../../config/appConfig'
import { Icon } from '../../lib/icons'
import { cx } from '../../lib/cx'
import { isTypingTarget } from '../../lib/hotkeys'
import { useDragClosesKeyboard, useKeySheet } from '../../lib/iosKeyboard'
import { SheetGrab, useSwipeDismiss } from '../../lib/overlays'
import { useScrollOnlyIn } from '../../lib/overlays/useMobileScrollLock'
import { useFieldFirst } from '../../lib/overlays/fieldFirst'
import s from './Karte.module.css'

export function KarteKeySheet({ label, field, onClose, children, className, fill = false }: {
  /** what the sheet is (aria-label — it has no title row: the field is its first line) */
  label: string
  /** the first line: the field */
  field: ReactNode
  onClose: () => void
  children?: ReactNode
  className?: string
  /** the sheet's full height from the start, whatever the body holds (the search's result list) */
  fill?: boolean
}) {
  const ref = useRef<HTMLElement>(null)
  useKeySheet(ref)
  useScrollOnlyIn(ref, '.lc-body')
  useDragClosesKeyboard(ref, '.lc-body')
  // the keys are up while the sheet's field has the caret: then a drag on the list closes the
  // keyboard (useDragClosesKeyboard), never the sheet
  const swipe = useSwipeDismiss({ onClose, headOnly: () => !!ref.current?.contains(document.activeElement) && isTypingTarget(document.activeElement) })
  // the keyboard goes first, as on every sheet with a field (overlays/fieldFirst, CONT.5): with the
  // caret in the field the first ✕ only puts the keys away, the second closes
  const { onFocusCapture, onClickCapture } = useFieldFirst(true)
  return (
    <section ref={ref} className={cx('layers-card', s.sheet, s.keySheet, fill && s.fill, className)} aria-label={label} data-karte-keysheet="" {...swipe}
      onFocusCapture={onFocusCapture} onClickCapture={onClickCapture}>
      <SheetGrab />
      <div className={s.keyLine} data-sheet-head="">
        {field}
        <button type="button" className="ip-x lc-x" aria-label={appConfig.copy.closeDialog} onClick={onClose}><Icon id="close" /></button>
      </div>
      {children != null && <div className={cx('lc-body', s.keyBody)} data-drag-closes-keys="">{children}</div>}
    </section>
  )
}
