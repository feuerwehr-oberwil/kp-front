import { forwardRef, type ReactNode } from 'react'
import { Icon } from '../lib/icons'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'

/**
 * THE search field — «type to narrow this list» (29.09.2026, sweep C1). Glyph · input · ✕ ·
 * an optional count, in ONE look: the grey pill that turns white on focus (`.ui-search`,
 * 13-incident.css), --tap tall, the one corner, the one field focus on the BOX.
 *
 * It was built ten times — a framed white box on Anwesenheit/Mittel/Trupp form, a grey pill on
 * Palette/PlanPicker/Verlauf, a veil with a shadow and no ✕ on Alle Einsätze, a ruled band on
 * Hilfe and the Combo list, a bare native `type=search` on SharePosition/Datenquellen — and its
 * ✕ came in five sizes, the smallest a ~23px glyph on the two busiest tablet lists. Every search
 * is this component now; a surface places it (`className` on the pill), never re-skins it.
 *
 * The ✕ empties the field and keeps the caret in it (`onMouseDown` preventDefault — a blur would
 * close the phone keyboard on the way to an empty field the user is about to type into). It is a
 * full 44px square at the pill's right end, shown only while there is something to clear.
 *
 * Escape is two steps, in every search (UX pattern sweep 29.11.2026 – the Verlauf's, which had its
 * own copy): with text it empties the field and goes no further (the list, the sheet stay); on an
 * empty field it leaves it and travels on, so the sheet or layer around it closes. A caller that
 * takes Escape itself (`preventDefault` in its own onKeyDown) keeps it.
 *
 * `noClear` (29.09.2026, owner: «one ✕ only»): no inner ✕, for a search whose own CLOSE ✕ stands
 * right beside it and already ends the search — the TruppFinder's head, the Karte's phone search
 * sheet. Two ✕ a thumb apart, one emptying and one closing, is a coin toss at 3am; there the close
 * is the one, and Escape closes too – it never empties first. A prop, not CSS hiding, so the button
 * is not in the tab order either.
 *
 * `trailing` (19.11.2026): one control at the pill's far end, after the ✕ – the Trupp form's «Scan»
 * (TruppTeam). A DOOR beside the query, not a second search: it never takes the field's focus.
 *
 * `variant="head"`: the ONE documented modifier — a card whose whole head IS the search
 * (TruppFinder): no pill of its own (the card is the surface), the query 18/700 because it is
 * what the overlay is for.
 *
 * The keyboard defaults (design pass A1, 18.11.2026): a query is not prose, so no autocorrect, no
 * spell check, no capital; the return key says «Suchen». They stand BEFORE `{...rest}`, so a field
 * whose Enter commits something else says so itself (a Gast name: `enterKeyHint="done"`,
 * `autoCapitalize="words"` – ComboMenu, TruppTeam, Anwesenheit).
 */
export const SearchField = forwardRef<HTMLInputElement, {
  value: string
  onChange: (v: string) => void
  /** what the ✕ says — «Suche leeren» by default */
  clearLabel?: string
  /** runs instead of `onChange('')` when the ✕ is pressed (a caller that also resets state) */
  onClear?: () => void
  /** a live read-out at the pill's end, e.g. «2 von 42» */
  count?: ReactNode
  /** the pill's class — for placement (flex, margin) and a surface's STATE, never its skin */
  className?: string
  variant?: 'head'
  /** the leading glyph — the lens unless a surface has a glyph of its own */
  icon?: string
  /** no inner ✕ — the caller's own close ✕ beside the field ends the search (see above) */
  noClear?: boolean
  /** one control at the pill's end (see above) */
  trailing?: ReactNode
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'className'>>(
  function SearchField({ value, onChange, clearLabel, onClear, count, className, variant, icon = 'search', noClear = false, trailing, ...rest }, ref) {
    const label = clearLabel ?? appConfig.copy.clearSearch
    const clear = () => (onClear ? onClear() : onChange(''))
    return (
      <label className={cx('ui-search', variant === 'head' && 'ui-search-head', className)}>
        <Icon id={icon} />
        <input
          ref={ref}
          className="ui-search-input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          autoCapitalize="none"
          {...rest}
          onKeyDown={(e) => {
            rest.onKeyDown?.(e)
            if (e.defaultPrevented || e.key !== 'Escape' || e.nativeEvent.isComposing) return
            if (value !== '' && !noClear) { e.preventDefault(); e.stopPropagation(); clear() } else e.currentTarget.blur()
          }}
        />
        {count != null && <span className="ui-search-count" aria-live="polite">{count}</span>}
        {value !== '' && !rest.disabled && !noClear && (
          <button
            type="button" className="ui-search-x" title={label} aria-label={label}
            onMouseDown={(e) => e.preventDefault()}
            onClick={clear}
          ><Icon id="close" /></button>
        )}
        {trailing}
      </label>
    )
  },
)
