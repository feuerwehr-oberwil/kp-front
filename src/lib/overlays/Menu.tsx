import { useCallback, useEffect, useRef, useState, type RefObject, type ReactElement, type ReactNode } from 'react'
import { Menu as BaseMenu } from '@base-ui/react/menu'
import { usePopoverGuard } from './popoverGuard'
import { useBackLayer } from './layer'
import { OVERLAY_EDGE, OVERLAY_GAP } from './Popover'
import { attachMenuSlide } from './menuSlide'

/**
 * Anchored action menu — wraps Base UI's Menu. Base UI's Positioner does the
 * collision-aware anchoring (auto flip-up near a viewport edge) that surfaces hand-roll today,
 * and adds real keyboard nav (↑/↓, typeahead, Home/End, Esc) + focus management for free.
 * On touch a finger slides through the rows the iOS way — highlight under the finger, lift to
 * press (`menuSlide`; a scrolling menu keeps its native scroll).
 *
 * The trigger keeps its own element/classes via `render`; Base UI wires aria-haspopup/expanded
 * and a `data-popup-open` attribute onto it (style the open trigger with `[data-popup-open]`).
 *
 * ⚠️ STACKING BELONGS ON THE POSITIONER, never on the popup. Base UI portals the popup to
 * <body> inside a Positioner it moves with a `transform` — and a transform makes that positioner
 * its own stacking context, so any `z-index` a caller puts on `popupClassName` is trapped inside
 * it and does nothing at all. That is not theory: on v0.6.0 every row action in the admin
 * (Bearbeiten, Rolle ändern, Deaktivieren, PIN zurücksetzen) opened INVISIBLE and unclickable
 * behind `.adm` (position:fixed, z-index:100), because `.adm-menu-portal { z-index: 1200 }` sat
 * on the popup. So the positioner carries a stable class — `.ui-menu-pos` — and the app's
 * stylesheet owns the one z-index (sibling to ContextMenu's `.ui-ctxmenu-pos`).
 */
/** A checkbox row INSIDE the menu — for settings you want to flip without leaving it. Base UI
 *  keeps the menu open on a checkbox click, which is the whole point: «what goes on the paper»
 *  is several decisions in a row, and a menu that closes after each one is a menu you reopen. */
export interface MenuCheckItem {
  kind: 'check'
  label: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}

/** A one-of-N choice INSIDE the menu. Real radio semantics rather than a column of checkboxes
 *  with one ticked, so it is announced as the single choice it is. It LOOKS like one too (r35,
 *  06.11.2026): the label, then a trailing ✓ on the chosen row – the Einsatzuhr's and «Seite
 *  wählen»'s mark – never the checkbox square the multi-pick rows wear.
 *  Base UI keeps the menu open on a pick, which suits a menu of several choices (the Verlauf's
 *  filter: Art, Einsatzart, «Rapport offen»). A menu that IS the one choice sets `closeOnPick`. */
export interface MenuRadioGroup<T extends string = string> {
  kind: 'radio'
  value: T
  onChange: (value: T) => void
  options: { value: T; label: ReactNode; disabled?: boolean }[]
  /** The menu closes on a pick – for a menu whose only job is this choice (Anwesenheit's «Vor Ort
   *  / Ins Magazin», owner note 26.11.2026: the menu stayed open over the row it had just moved). */
  closeOnPick?: boolean
}

/** A rule between groups of items. */
export interface MenuSeparator { kind: 'sep' }

/** A group label. A menu that mixes an action with a block of settings has to say which is
 *  which — a column of ticks under a print button, with nothing naming them, is a menu you have
 *  to experiment with. */
export interface MenuHeading { kind: 'head'; label: ReactNode }

/** A line that only SAYS something – a key under the rows it explains (the Verlauf's «Art» menu
 *  ends on what the Pendenz ring says). No row: it takes no focus, no highlight and no tap. */
export interface MenuNote { kind: 'note'; label: ReactNode }

export interface MenuActionItem {
  label: ReactNode
  onClick: () => void
  danger?: boolean
  disabled?: boolean
  /** Pin this row to the BOTTOM of a scrolling menu. For a list that is long AND has a row or two
   *  you nearly always want, the two ends of the scroll fight each other: showing the top hides
   *  the answer, showing the bottom hides the list. A pinned row ends that — it stays put whatever
   *  the list does, and the bottom is the end that works either way, because a menu near the
   *  screen's edge flips its side without telling the caller. Only meaningful on the LAST items. */
  sticky?: boolean
  /** shown as a small reason line under a disabled item (native title never shows when disabled) */
  reason?: ReactNode
  /** The menu stays open on this row's click – for a row that swaps what the menu lists (the
   *  Trupp marker's «Mehr › Atemschutz-Trupp», TwinTeamPill) rather than acting. */
  keepOpen?: boolean
  /** The row hands the focus to what it opens (an inline name field – the Trupp marker's «Mehr ›
   *  Bearbeiten»): on close the menu does not take it back to its trigger, whose focus would blur
   *  – and so commit and close – the field the row just opened. */
  keepsFocus?: boolean
}

/**
 * Every row this menu renders wears `ui-menu-item` on top of whatever skin the caller paints
 * (`itemClassName`), and the popup wears `ui-menu`. Those classes — and `ui-menu-danger` for the
 * destructive row — are where the app's ONE menu lives: the shell, the row's height, inset and
 * type (13-incident.css · «THE menu shell and row»), the hover wash, the `--press` wash and the
 * row radius («ONE menu row»).
 *
 * ⚠️ They are added HERE rather than asked of the call-site skins, because that is exactly what
 * went wrong: the print menus, the Trupp/Tafel pickers, the Surface filters and the admin's rows
 * were one control wearing several coats, drifted into three hover colours, four widths and two
 * row insets. A plain Menu passes neither class name; a caller's `popupClassName` sets only a
 * width or height, an `itemClassName` only what is its own (a grid, its glyphs).
 */
function rowClass(skin: string | undefined, danger?: boolean, sticky?: boolean) {
  return ['ui-menu-item', danger && 'ui-menu-danger', sticky && 'ui-menu-sticky', skin]
    .filter(Boolean).join(' ')
}

export function Menu({ trigger, items, popupClassName, itemClassName, reasonClassName, side = 'bottom', align = 'end', sideOffset = OVERLAY_GAP, alignOffset = 0, collisionPadding = OVERLAY_EDGE, scrollToEnd = false, keepFocusRef, onOpenChange }: {
  trigger: ReactElement
  items: (MenuActionItem | MenuCheckItem | MenuSeparator | MenuHeading | MenuNote | MenuRadioGroup)[]
  /** width / height constraints only – the shell is the Menu's (see `rowClass`) */
  popupClassName?: string
  /** class for each item, for what is the caller's own (a grid, its glyphs); receives whether the
   *  item is `danger`. */
  itemClassName?: (danger: boolean) => string
  reasonClassName?: string
  side?: 'top' | 'bottom' | 'left' | 'right'
  align?: 'start' | 'center' | 'end'
  sideOffset?: number
  /** Shift along the alignment axis. For a menu whose rows repeat an icon the TRIGGER
   *  also shows, this is what lets the two line up: the popup's own padding otherwise
   *  pushes its first column right of the control it came from, which reads as an
   *  alignment mistake even to someone who could not say what is off. */
  alignOffset?: number
  /** Open a scrollable menu at its END rather than its start. For a list whose most-used
   *  rows sit last — because it opens upwards and the nearest row to the trigger is the
   *  one being reached for — showing the top means the answer is below the fold, which is
   *  worse than not having ordered it at all. */
  scrollToEnd?: boolean
  /** Keep-off distance from the viewport edge (`OVERLAY_EDGE`, as Popover). Without it a wide menu on a control near the right
   *  edge is positioned flush to that edge and can render half off screen — which is exactly what
   *  the Rapport's print menu did on a tablet. Applies to every Menu in the app on purpose: this
   *  is a property of the surface being finite, not of any one call site. */
  collisionPadding?: number
  /** Pointer picks can keep a mobile composer's caret and keyboard in place. Such a menu is the
   *  one NON-modal kind: a modal backdrop and its focus management would take the caret, and the
   *  keyboard with it. It only ever opens over its own sheet's field, never over the map. */
  keepFocusRef?: RefObject<HTMLElement | null>
  /** told when the menu opens or closes – for a caller whose rows depend on how it was reached */
  onOpenChange?: (open: boolean) => void
}) {
  // A menu opened from inside a Sheet/Overlay must be the ONLY thing the dismissing tap or the
  // first Esc closes — the sheet stands down while this is open (see popoverGuard).
  const [open, setOpen] = useState(false)
  usePopoverGuard(open)
  // …and the native back closes it, like every layer (overlays/layer · useBackLayer)
  useBackLayer(open, () => setOpen(false))
  const keepFocus = useRef(false)
  /** the last row picked opened a field of its own (MenuActionItem · keepsFocus) */
  const rowKeepsFocus = useRef(false)
  useEffect(() => {
    if (!open || !keepFocusRef) return
    // A pointer-opened menu may next be reached with Tab/arrow keys from the retained field
    // or trigger. Release before Base UI moves focus into the portalled popup.
    const release = (e: KeyboardEvent) => {
      if (e.key === 'Tab' || e.target !== keepFocusRef.current) keepFocus.current = false
    }
    document.addEventListener('keydown', release, true)
    return () => document.removeEventListener('keydown', release, true)
  }, [open, keepFocusRef])

  // A trigger that LEAVES while its menu is open – a page head's «⋯ Mehr» hidden by the fit
  // ladder when an iPad rotates wide (lib/pageHeadFit) – takes the menu with it: anchored to a
  // box that is gone, the portalled popup sat open at the screen's top-left (Sol review, PR #702).
  // The focus goes to the nearest control still on screen around the trigger, not to the hidden one.
  const triggerRef = useRef<HTMLButtonElement>(null)
  const triggerGone = useRef(false)
  useEffect(() => {
    const el = triggerRef.current
    if (!open || !el || typeof ResizeObserver === 'undefined') return
    triggerGone.current = false
    const ro = new ResizeObserver(() => {
      if (el.getClientRects().length > 0) return
      triggerGone.current = true
      setOpen(false); onOpenChange?.(false)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [open, onOpenChange])
  /** the first visible control in the trigger's nearest ancestor that has one */
  const nearestShown = () => {
    for (let box = triggerRef.current?.parentElement; box; box = box.parentElement) {
      const hit = [...box.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input, [tabindex]:not([tabindex="-1"])')]
        .find((c) => c.getClientRects().length > 0)
      if (hit) return hit
    }
    return false
  }

  // The popup's one ref: open at the END (scrollToEnd) and the finger's slide-to-highlight
  // (menuSlide — not on a menu that keeps a field's focus, whose focus redirect would fight it).
  // ⚠️ rAF as well as the immediate set: the popup attaches before its own rows have wrapped to
  // their final heights, so a scrollTop written at that moment lands short.
  const slide = !keepFocusRef
  const popupRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    if (scrollToEnd) {
      const toEnd = () => { el.scrollTop = el.scrollHeight }
      toEnd()
      requestAnimationFrame(toEnd)
    }
    return slide ? attachMenuSlide(el) : undefined
  }, [scrollToEnd, slide])

  const renderItem = (it: MenuActionItem | MenuCheckItem | MenuRadioGroup, key: number) => {
    if ('kind' in it && it.kind === 'radio') {
      return (
        <BaseMenu.RadioGroup key={key} value={it.value} onValueChange={(v) => it.onChange(String(v))}>
          {it.options.map((o) => (
            <BaseMenu.RadioItem
              key={o.value}
              value={o.value}
              disabled={o.disabled}
              closeOnClick={it.closeOnPick}
              className={rowClass(itemClassName?.(false))}
            >
              {o.label}
              <BaseMenu.RadioItemIndicator className="ui-menu-radio" keepMounted>
                <svg viewBox="0 0 24 24" aria-hidden><path d="M5 13l4 4L19 7" /></svg>
              </BaseMenu.RadioItemIndicator>
            </BaseMenu.RadioItem>
          ))}
        </BaseMenu.RadioGroup>
      )
    }
    // `'kind' in it` alone: at this point the union is check|action and only the checkbox row
    // carries a `kind`, so the compound guard the old inline switch needed would leave TS unable
    // to narrow the fall-through to MenuActionItem.
    if ('kind' in it) {
      return (
        <BaseMenu.CheckboxItem
          key={key}
          className={rowClass(itemClassName?.(false))}
          checked={it.checked}
          disabled={it.disabled}
          onCheckedChange={it.onChange}
          closeOnClick={false}
        >
          <BaseMenu.CheckboxItemIndicator className="ui-menu-check" keepMounted>
            <svg viewBox="0 0 24 24" aria-hidden><path d="M5 13l4 4L19 7" /></svg>
          </BaseMenu.CheckboxItemIndicator>
          {it.label}
        </BaseMenu.CheckboxItem>
      )
    }
    return (
      <BaseMenu.Item
        key={key}
        className={rowClass(itemClassName?.(!!it.danger), it.danger, it.sticky)}
        disabled={it.disabled}
        closeOnClick={!it.keepOpen}
        onClick={() => { rowKeepsFocus.current = !!it.keepsFocus; it.onClick() }}
      >
        {it.label}
        {it.disabled && it.reason != null && <span className={reasonClassName}>{it.reason}</span>}
      </BaseMenu.Item>
    )
  }

  // A heading OPENS A GROUP, it is not a row that happens to look like one. Base UI's GroupLabel
  // reads the id it has to announce out of the group's context and THROWS when there is none
  // («MenuGroupContext is missing») — a bare label crashed the whole app the moment the print
  // menu was opened. Grouping it properly is also the only version worth anything: the label is
  // what a screen reader announces for every row under it, so «Abschnitte» has to OWN the ticks
  // rather than merely precede them.
  // A rule does NOT close a group — it divides one. «Abschnitte» names nine sections that come in
  // three runs, and a group that ended at the first rule would leave six of them unnamed again,
  // which is the thing the heading was added to fix. Only the next heading closes a group; rows
  // before the first heading stay ungrouped, which is what an unlabelled block is.
  type Row = { it: MenuActionItem | MenuCheckItem | MenuRadioGroup; key: number } | { sep: true; key: number } | { note: ReactNode; key: number }
  const blocks: { label?: ReactNode; rows: Row[] }[] = []
  items.forEach((it, i) => {
    if ('kind' in it && it.kind === 'head') { blocks.push({ label: it.label, rows: [] }); return }
    if (!blocks.length) blocks.push({ rows: [] })
    const row: Row = !('kind' in it) ? { it, key: i }
      : it.kind === 'sep' ? { sep: true, key: i }
      : it.kind === 'note' ? { note: it.label, key: i }
      : { it, key: i }
    blocks[blocks.length - 1].rows.push(row)
  })
  const renderRow = (r: Row) =>
    'sep' in r ? <BaseMenu.Separator key={r.key} className="ui-menu-sep" />
      : 'note' in r ? <div key={r.key} className="ui-menu-note">{r.note}</div>
      : renderItem(r.it, r.key)

  return (
    // MODAL: Base UI's invisible backdrop takes the dismissing tap and swallows it, so a tap beside
    // a menu only closes it – it never reaches the map (deselect a Trupp, drop a vertex, place a
    // symbol with a tool armed) or a list (press the row the finger landed on). The one rule for
    // every layer (overlays/layer, owner call 2, 17.11.2026): the two Anwesenheit filter menus and
    // the «Alle Einsätze» filter, which used to opt out for a one-tap switch between adjacent
    // triggers, follow it too – under them lies a list whose rows act on a tap. The one exception
    // is a menu that keeps a field's caret (`keepFocusRef`, see there).
    <BaseMenu.Root open={open} modal={!keepFocusRef} onOpenChange={(next) => {
      if (next) { rowKeepsFocus.current = false; keepFocus.current = !!keepFocusRef?.current && document.activeElement === keepFocusRef.current }
      setOpen(next); onOpenChange?.(next)
    }}>
      <BaseMenu.Trigger ref={triggerRef} render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner className="ui-menu-pos" side={side} align={align} sideOffset={sideOffset} alignOffset={alignOffset} collisionPadding={collisionPadding}>
          <BaseMenu.Popup
            finalFocus={() => triggerGone.current ? nearestShown() : keepFocus.current ? keepFocusRef?.current : !rowKeepsFocus.current}
            onFocusCapture={() => { if (keepFocus.current) keepFocusRef?.current?.focus({ preventScroll: true }) }}
            onMouseDownCapture={(e) => { if (keepFocus.current) e.preventDefault() }}
            onKeyDownCapture={() => { keepFocus.current = false }}
            // `ui-pop` is the exit hook: 13-incident.css fades every [data-ending-style] popup out;
            // `ui-menu` the shell (see `rowClass`)
            className={popupClassName ? `ui-pop ui-menu ${popupClassName}` : 'ui-pop ui-menu'}
            ref={popupRef}
          >
            {blocks.map((b, i) => (
              // no label = nothing to associate, so no wrapper either — an extra div around the
              // rows would only add a box for the popup's own layout to reason about
              b.label == null
                ? b.rows.map(renderRow)
                : (
                  <BaseMenu.Group key={`g${i}`}>
                    <BaseMenu.GroupLabel className="ui-menu-head">{b.label}</BaseMenu.GroupLabel>
                    {b.rows.map(renderRow)}
                  </BaseMenu.Group>
                )
            ))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  )
}
