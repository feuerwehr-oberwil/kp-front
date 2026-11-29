import { forwardRef, useRef } from 'react'
import { Icon } from '../lib/icons'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { leaveOnEnter } from '../lib/fieldKeys'

/**
 * THE one-line text field: a ✕ at its end empties it while it holds text.
 *
 * Every one-line typed field wears it (UX pattern sweep 29.11.2026, owner: «clarity and
 * consistency so that users can always expect the same») – the Trupp's Ziel, the Rapport's and the
 * QR-Bogen's lines, a Linie's «Text» and «Marker», an Abschnitt's «Auftrag», a symbol's text rows,
 * the Einstellungen' device name. Emptying a field by long-press, select-all and backspace, on a
 * phone, with a glove on, is what the ✕ replaces. It is safe everywhere: a live field's edit is one
 * ↶ step (a Rapport field, a map panel), a sheet with Speichern has «Abbrechen». A ✕ only ever
 * EMPTIES – it never removes the row or the thing (ui-conventions · «a ✕ that deletes is a bug»).
 * A textarea has none: what is typed there is prose, not a value to retype.
 *
 * Return is «done» (commit, keyboard down) and Esc keeps the text and leaves – lib/fieldKeys, once
 * here for every caller (ELEM.8, 17.11.2026: the Rapport's Kontaktperson kept the keys up).
 *
 * `onCommit` – for a field that writes its record when it is LEFT (a blur: the map panels, the
 * device name), so a word typed is one ↶ step and one Verlauf row, never one per letter. It runs on
 * blur, and on a ✕ pressed while the field does not have the focus (no blur will follow: the ✕
 * keeps the focus where it was). A ✕ inside the focused field only empties it, as backspace would –
 * leaving it commits.
 *
 * The field is THE typed field (`.ip-input`, 13-incident) unless `className` names the field's own
 * class (a map panel's recessed grey, `.de-input` / `.kv-val`); its ✕ is THE field ✕ (`.ci-clear`,
 * shared with the pick field).
 *
 * The ✕ appears only when there is something to clear, keeps ITS OWN focused input focused through
 * the tap (`onMouseDown` preventDefault — otherwise the field blurs and the phone keyboard closes on
 * the way to an empty field the user is about to type into), and is a full 44px target that
 * overlaps the field's right padding rather than shrinking it. Another field that has the focus
 * loses it first, as on any tap, so its own blur commit comes before this one.
 */
export const ClearableInput = forwardRef<HTMLInputElement, {
  value: string
  onChange: (v: string) => void
  /** what the ✕ says it clears — «Ziel leeren». Falls back to the generic «Leeren». */
  clearLabel?: string
  /** the record write of a field that commits when it is left (see above) */
  onCommit?: (v: string) => void
  /** the field's class – THE typed field (`ip-input`) by default */
  className?: string
  /** wrapper class, for callers that size the field from the outside (grid cells) */
  wrapClassName?: string
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'className'>>(
  function ClearableInput({ value, onChange, clearLabel, onCommit, className = 'ip-input', wrapClassName, ...rest }, ref) {
    const label = clearLabel ?? appConfig.copy.clear
    const field = useRef<HTMLInputElement | null>(null)
    return (
      <span className={cx('ci', wrapClassName)}>
        <input
          ref={(el) => { field.current = el; if (typeof ref === 'function') ref(el); else if (ref) ref.current = el }}
          className={cx('ci-input', className)}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          enterKeyHint="done"
          {...rest}
          onBlur={(e) => { rest.onBlur?.(e); onCommit?.(e.target.value) }}
          // Return commits and puts the keyboard down, Esc keeps the text and leaves (lib/fieldKeys)
          // – after the caller's own keys, which win where they take one (the partner row's add)
          onKeyDown={(e) => { rest.onKeyDown?.(e); if (!e.defaultPrevented) leaveOnEnter(e) }}
        />
        {value !== '' && !rest.disabled && !rest.readOnly && (
          <button
            type="button" className="ci-clear" title={label} aria-label={label}
            onMouseDown={(e) => { if (document.activeElement === field.current) e.preventDefault() }}
            onClick={() => {
              onChange('')
              // unfocused, no blur will come to commit it
              if (document.activeElement !== field.current) onCommit?.('')
            }}
          ><Icon id="close" /></button>
        )}
      </span>
    )
  },
)
