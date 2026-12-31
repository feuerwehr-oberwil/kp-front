import { LoadingStatus, ShellLoader } from '../components/ShellLoader'
import { Children, createContext, useCallback, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactElement, type ReactNode } from 'react'
import { apiDelete, apiGet, apiPost } from '../lib/api'
import { Icon } from '../lib/icons'
import { Menu } from '../lib/overlays'
import { InfoTip } from './InfoTip'
import { useCellLabels } from './useCellLabels'
import { appConfig } from './adminAppConfig'
import { fillTemplate, localeDate, localeDateTime } from '../lib/format'
import { FirstReads, useFirstRead, useFirstReads } from '../lib/firstReads'
import { apiErrorText } from './apiErrors'
import { isHexColor, pickerHex } from './hexColor'

// Shared admin presentational primitives. One source of truth for the card, field,
// status-badge, metric and usage-bar shapes that every admin surface reuses — they
// were previously copy-pasted into ConfigEditor / DataView / SystemView and could
// drift. All styles live on the global tokens in app.css via admin.css class names.

/** Short date for admin tables; null/invalid → "—". In the DEPLOYMENT's locale (lib/format ·
 *  formatLocale), like the Verwaltung's copy — never the browser's. (It was a fixed 'de-CH' while
 *  the Verwaltung was German-only; it is translated in all four locales now.) */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return localeDate(d)
}

/** Date AND time, for lists where several entries share a day.
 *  ⚠️ The config history is exactly that: a Verwaltung session writes one kept document per
 *  save, so «15.8.2026» five times over is not an answer to «which one do I put back». */
export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return localeDateTime(d, {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

/**
 * How long ago, in one short phrase («gerade eben», «vor 3 min», «vor 5 h»), falling back to the
 * date+time once it is older than a day; null/invalid → "—".
 *
 * ⚠️ Relative is the right unit for a HEALTH fact and the wrong one for a record: «vor 3 min»
 * answers «läuft das noch» without any arithmetic at 3am, which is what «Daten» reports for a
 * dataset's Stand and «Technik» for a connector's last successful run. A timestamp that
 * has to be diffed against the wall clock is the reason a dead poll goes unnoticed.
 */
export function fmtRelTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const C = appConfig.copy.admin.common
  const diffSec = Math.round((Date.now() - d.getTime()) / 1000)
  // A future timestamp is a clock skew, not an age — print it rather than «in -2 min».
  if (diffSec < 0) return localeDateTime(d)
  if (diffSec < 60) return C.justNow
  if (diffSec < 3600) return fillTemplate(C.relMin, { n: Math.floor(diffSec / 60) })
  if (diffSec < 86400) return fillTemplate(C.relHour, { n: Math.floor(diffSec / 3600) })
  return localeDateTime(d, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/** Section card — the single container used by every admin view. `title` is optional:
 *  a single-card page leans on the page head (h1 + lede + tip) and renders the card as a
 *  plain panel, so the title/caption aren't duplicated. Multi-card pages title each card. */
export function Card({ id, title, caption, tip, action, className, onSubmit, children }: {
  id?: string
  title?: string
  caption?: string
  tip?: string
  /** a control that belongs to the card as a whole, right-aligned in its header — a filter
   *  toggle, a single «Hinzufügen». Not for per-row actions, which live in their row. */
  action?: ReactNode
  className?: string
  /** Given, the card IS the form and Enter submits. Without it the root stays a `<section>`:
   *  a page full of stray `<form>`s makes Enter mean different things in neighbouring cards. */
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void
  children: ReactNode
}) {
  const head = (title || caption || action) && (
    <header className="adm-card-head">
      {title && (
        <h2 className="adm-card-title">
          {title}
          {tip && <InfoTip label={title} text={tip} />}
        </h2>
      )}
      {caption && <p className="adm-card-cap">{caption}</p>}
      {action && <div className="adm-card-act">{action}</div>}
    </header>
  )
  const cls = className ? `adm-card ${className}` : 'adm-card'
  const body = <div className="adm-card-body">{children}</div>
  return onSubmit
    ? <form className={cls} id={id} onSubmit={onSubmit}>{head}{body}</form>
    : <section className={cls} id={id}>{head}{body}</section>
}

/** Labelled form field (label + optional hint/tip over the control). */
export function Field({ label, hint, tip, children }: {
  label: string
  hint?: string
  tip?: string
  children: ReactNode
}) {
  return (
    <label className="adm-field">
      <span className="adm-field-label">
        {label}
        {hint && <span className="adm-field-hint">{hint}</span>}
        {tip && <InfoTip label={label} text={tip} />}
      </span>
      {children}
    </label>
  )
}

/* ── the settings table ──────────────────────────────────────────────────────────────────────
   The Station pages are a LIST OF SETTINGS, and they were laid out as a stack of two-up form
   rows where every field carried a paragraph of prose under it. Fourteen doctrine numbers came
   to nearly three screens, and «what is the Alarmdruck here» meant scrolling past the answer.

   These four primitives are that same page as one strict table: Einstellung ⓘ | Wert + Standard,
   one row per setting, uppercase group dividers, and the prose moved verbatim into the row's
   ⓘ (InfoTip — hover on a desktop, tap on an iPad, no layout shift either way).

   ⚠️ A GRID, NOT A <table>. Each row is a `display: contents` box whose two cells become the
   grid's own items, so the columns line up across every row without a <td> in sight. Its cells
   therefore carry the row's borders and hover themselves (a `display: contents` box paints
   nothing), and the grid STRETCHES them to the row's height — otherwise one wrapping label
   leaves its neighbours' hairlines halfway up the row (admin.css · .adm-settings).

   ⚠️ The row is a <div>, and only the label TEXT is the <label>. It used to be the row itself,
   which made the whole hover band a hit area: a click on the empty label column, on the Standard
   cell or on the slack beside the ⓘ focused the control — and on a checkbox row it toggled the
   setting. Association survives without the wrapping because `SettingRow` hands the Wert cell's
   first focusable element an id and points its label at it, so call sites still pass no id and
   `getByLabelText` still finds the control.                                                  */

/** One page's settings, as the strict table. `title`/`caption`/`tip` are the card head; a
 *  single-sheet page leans on the page head instead and passes none of them. */
export function SettingsSheet({ id, title, caption, tip, children }: {
  id?: string
  title?: string
  caption?: string
  tip?: string
  children: ReactNode
}) {
  return (
    <section className="adm-card adm-sheet" id={id}>
      {(title || caption) && (
        <header className="adm-card-head">
          {title && (
            <h2 className="adm-card-title">
              {title}
              {tip && <InfoTip label={title} text={tip} />}
            </h2>
          )}
          {caption && <p className="adm-card-cap">{caption}</p>}
        </header>
      )}
      {/* No column header (UI sweep 07.10.2026, E5): every card repeated EINSTELLUNG / WERT /
          STANDARD / ⓘ over rows that name themselves — label left, value right, the ⓘ at the end
          — and the Standard column was empty on almost every row. */}
      <div className="adm-settings">
        {children}
      </div>
    </section>
  )
}

/** A divider row inside a sheet — the uppercase group heading (Funk · Atemschutz – Druck …).
 *  `tip` is where a group's own explanation goes, which is most of the prose this table
 *  replaced: it explained the GROUP, not any one field in it. */
export function SettingsGroup({ title, tip, action }: {
  title: string
  tip?: string
  /** the row's own control, right-aligned in the divider — a list editor's delete bin. This is
   *  what lets ONE RECORD of a list editor (an Alarmgruppe, a Fahrzeug, ein Formular) be a
   *  divider plus its fields as rows, instead of a card floating inside a table. */
  action?: ReactNode
}) {
  return (
    <p className="adm-set-grp">
      {title}
      {tip && <InfoTip label={title} text={tip} />}
      {action && <span className="adm-set-grp-act">{action}</span>}
    </p>
  )
}

/** A full-width row for what is not a setting: a validation message, a worked example, an offer,
 *  or a list editor that owns its own shape (Alarmgruppen, Fahrzeuge, Formulare & Links).
 *  `tone='warn'` is the amber «noch nicht gespeichert» band. */
export function SettingsNote({ tone, children }: { tone?: 'warn'; children: ReactNode }) {
  return <div className={`adm-set-note${tone === 'warn' ? ' warn' : ''}`}>{children}</div>
}

/** Value + shipped default in the one form the Standard column prints them in. A boolean is a
 *  Ja/Nein there, because «true» is not a word anybody set. */
function readable(v: string | number | boolean): string {
  const C = appConfig.copy.admin.common
  return typeof v === 'boolean' ? (v ? C.standardOn : C.standardOff) : String(v)
}

/**
 * The Standard note after a control: «Standard 100», or null when there is nothing to say.
 *
 * ⚠️ The column is EMPTY on most rows on purpose. It answers one question — «is this still what
 * ships?» — so it speaks only when the answer is no. Printing «Standard 100» on every row would
 * put the wall of text back, one column to the right. Two cases are silence, not omission:
 * an unset value (the document stores nothing, so the setting IS running on the default), and a
 * setting with no default a reader could act on (a station's own map centre, its Kommandant).
 */
export function standardNote(
  current: string | number | boolean | null | undefined,
  standard: string | number | boolean | null | undefined,
): string | null {
  if (current == null || current === '' || standard == null) return null
  if (readable(current) === readable(standard)) return null
  return fillTemplate(appConfig.copy.admin.common.standardChanged, { value: readable(standard) })
}

/** What counts as «the control» of a row: the first thing in the Wert cell a click could land on.
 *  A row whose Wert cell holds none (a StatusBadge, a plain sentence) simply gets an inert label. */
const FOCUSABLE = 'input:not([type="hidden"]), textarea, select, button, [tabindex]'

/**
 * One setting: label + ⓘ (its hint under them) | control + its Standard, when it deviates.
 *
 * Every control wears the one height and the one width of the settings (admin.css · `--ctl-h`,
 * `--field`): a caller sizes nothing. Monospace is for keys and IDs only (`adm-input-mono`).
 *
 * ⚠️ The rule, so that two controls that look alike are not laid out differently: EVERY setting
 * reads label-left / value-right. A control that does not fit the Wert column on its own takes
 * `span` — the whole Wert column instead of the field width, wrapping inside it — and that is
 * the only exception there is. For swatch rows and chip lists, which used
 * to scroll sideways; for a long URL and its token chips; for a textarea.
 *
 * ⚠️ There used to be a third shape, `stack`, that put the control on its own full-width line
 * UNDER its label — the Textbausteine, «Einleitung in der Hilfe», the prefill-URL editors. With
 * a Wert column wide enough to type a URL in (admin.css · .adm-settings) it bought nothing and
 * cost the one thing the table exists for: a page where the eye finds every value in the same
 * place. It is gone; a multi-line control belongs in `span`, and several boxes in one cell stack
 * inside a `.adm-set-col` wrapper rather than by leaving the columns.
 */
export function SettingRow({ label, hint, tip, standard, span, children }: {
  label: string
  /** the rare qualifier that belongs ON the label rather than in the ⓘ */
  hint?: string
  /** the explanation, verbatim from the copy catalogue — this is where the prose went */
  tip?: string
  /** `standardNote(…)`, or null while the value is the shipped default */
  standard?: string | null
  span?: boolean
  children: ReactNode
}) {
  const fallbackId = useId()
  const ctl = useRef<HTMLSpanElement>(null)
  const name = useRef<HTMLLabelElement>(null)
  // Bind the label to the control the only way a caller-free row can: find the Wert cell's first
  // focusable element and point at it. Both sides are written imperatively — the control's id
  // because it is somebody else's element (and one that brought its own id keeps it), the `for`
  // because it is not a prop React would fight us over. Runs after EVERY render, since a row may
  // swap its control (the CRS switch does) and a stale `for` is a label that does nothing.
  useLayoutEffect(() => {
    const el = name.current
    if (!el) return
    const target = ctl.current?.querySelector<HTMLElement>(FOCUSABLE)
    if (!target) { el.removeAttribute('for'); return }
    if (!target.id) target.id = fallbackId
    el.htmlFor = target.id
  })
  // ⚠️ Source order IS column order: the cells are the grid's own items (the row is
  // `display: contents`), so they are placed in the order they are written here.
  return (
    <div className={`adm-set-row${span ? ' span' : ''}`}>
      <span className="adm-set-lbl">
        <label className="adm-set-name" ref={name}>{label}</label>
        {tip && <InfoTip label={label} text={tip} />}
        {hint && <span className="adm-field-hint">{hint}</span>}
      </span>
      {/* the shipped default stands INSIDE the value cell, after the control, and only when the
          value deviates from it — no column of its own that is empty on nine rows out of ten */}
      <span className="adm-set-ctl" ref={ctl}>
        {children}
        <span className="adm-set-std">{standard}</span>
      </span>
    </div>
  )
}

/* ── the record table ────────────────────────────────────────────────────────────────────────
   A list editor is not a list of settings: its rows belong to RECORDS (eine Kartenebene, ein
   Modul, eine Alarmgruppe, ein Fahrzeug). So the admin's grammar splits them: «Karten für
   Datensätze, Zeilen für Werte». A record is a COMPACT CARD inside the page card — a head line
   that says WHICH record this is (swatch, name, its key or meta, its own action at the right
   edge), and under it the record's values as rows of a two-column grid:
   Bezeichnung ⓘ | Wert.

   ⚠️ There is no column header above the list any more, and no cell spanning a record's rows.
   The head used to be a left cell with `grid-row: span N`, counted in React because CSS cannot
   count rows — one child that rendered two rows shifted every record below it. A card needs no
   count: the head is simply the first line in its own box.

   ⚠️ The record card IS the grid. `SettingRow` is `display: contents`, so its cells have to be
   items of the element that declares the columns — hence `.adm-rec` declares them and the head
   is a `1 / -1` item of it rather than a wrapper around the rows.

   ⚠️ It is still its OWN grid (`.adm-records` / `.adm-rec`), not `.adm-settings` with other
   tracks: the settings sheet's tracks were repaired once (admin.css · the Standard-column
   starvation note) and nothing here may reach into them.                                    */

/** One page's records, as a list of cards.
 *
 *  `recordLabel` is the surface's own word for what a record is («Ebene», «Modul»,
 *  «Alarmgruppe»). It named the left column while records were rows of one table; now it names
 *  the list itself, for a screen reader. `fieldLabel` named the attribute column and a card has
 *  no column headers — it is still accepted so callers compile, and renders nothing. */
export function RecordTable({ id, title, caption, tip, recordLabel, children }: {
  id?: string
  title?: string
  caption?: string
  tip?: string
  recordLabel: string
  /** @deprecated a record card writes no column headers — accepted, never rendered */
  fieldLabel?: string
  children: ReactNode
}) {
  return (
    <section className="adm-card adm-sheet" id={id}>
      {(title || caption) && (
        <header className="adm-card-head">
          {title && (
            <h2 className="adm-card-title">
              {title}
              {tip && <InfoTip label={title} text={tip} />}
            </h2>
          )}
          {caption && <p className="adm-card-cap">{caption}</p>}
        </header>
      )}
      <div className="adm-records" role="group" aria-label={recordLabel}>
        {children}
      </div>
    </section>
  )
}

/**
 * ONE record: its own card — the head line, then the rows it owns.
 *
 * `children` are the record's rows — `SettingRow`s, plus whatever `SettingsNote`s the record
 * itself has to say (a validation line, its own action row). They are the card's grid items, so
 * every value inside one record lines up; across records the columns are fixed tracks, so they
 * line up there too.
 */
export function RecordRows({ name, swatch, meta, action, children }: {
  name: string
  /** the record's colour, where it has one — a CSS colour string, drawn as the head's swatch */
  swatch?: string | null
  /** the one line that says what this record IS, not what it is set to: «Version 2 · 1264
   *  Features · Aktualisiert 18.7.2026» */
  meta?: ReactNode
  /** the record's own control — the bin that deletes it */
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="adm-rec">
      <div className="adm-rec-head">
        <span className="adm-rec-name">
          {swatch && <span className="adm-rec-swatch" style={{ background: swatch }} aria-hidden />}
          {name}
        </span>
        {meta && <span className="adm-rec-meta">{meta}</span>}
        {action && <span className="adm-rec-act">{action}</span>}
      </div>
      {children}
    </div>
  )
}

/* ── inline records ──────────────────────────────────────────────────────────────────────────
   (UI sweep 07.10.2026, E6.) A record with two or three short fields — a Fahrzeug (Bezeichnung,
   Kennung), an Alarmgruppe (+ Zusatz) — was a head card plus one full row per field, which
   repeated «Bezeichnung / Kennung» down the page and stood the record's name twice (head and
   first field): Fahrzeuge was ~7400px tall. Here the column names stand ONCE, over the list, with
   their ⓘ, and each record is ONE row of its controls and its bin. Nothing is dropped: every
   field keeps its input, every input keeps its name (the cell is a <label> whose caption is
   visually hidden in the grid and shown again on a phone, where the row stacks).
   Use it only where the fields are short and few; a record with a file, a colour and six fields
   (Kartenebenen) stays a `RecordRows` card. */

export interface InlineColumn {
  label: string
  tip?: string
  /** a grid track; without it the columns share the room equally */
  track?: string
  /** the cell holds several controls (a colour field, a segmented choice), so it is a group and
   *  not one control's `<label>` */
  group?: boolean
}
const InlineColumns = createContext<InlineColumn[]>([])

/** The list: its column header once, then `InlineRecord`s. Notes of the LIST go outside it. */
export function InlineRecords({ columns, recordLabel, children }: {
  columns: InlineColumn[]
  recordLabel: string
  children: ReactNode
}) {
  return (
    <InlineColumns.Provider value={columns}>
      <div className="adm-irecs" role="group" aria-label={recordLabel}
        style={{ '--irec-tracks': columns.map((c) => c.track ?? 'minmax(0, 1fr)').join(' ') } as CSSProperties}>
        <div className="adm-irec-head">
          {columns.map((c) => (
            <span className="adm-irec-h" key={c.label}>
              {c.label}
              {c.tip && <InfoTip label={c.label} text={c.tip} />}
            </span>
          ))}
          <span className="adm-irec-h" />
        </div>
        {children}
      </div>
    </InlineColumns.Provider>
  )
}

/** One record = one row: `children` are its controls, one per column, in column order; `action`
 *  is its bin; `note` is what the record has to say under itself (a warning, a preview). */
export function InlineRecord({ action, note, children }: {
  action?: ReactNode
  note?: ReactNode
  children: ReactNode
}) {
  const columns = useContext(InlineColumns)
  return (
    <div className="adm-irec">
      {Children.toArray(children).map((control, i) => (columns[i]?.group
        ? (
          <div className="adm-irec-cell" key={i}>
            <span className="adm-irec-lbl" aria-hidden>{columns[i].label}</span>
            {control}
          </div>
        )
        : (
          <label className="adm-irec-cell" key={i}>
            <span className="adm-irec-lbl">{columns[i]?.label}</span>
            {control}
          </label>
        )))}
      <span className="adm-irec-act">{action}</span>
      {note && <div className="adm-irec-note">{note}</div>}
    </div>
  )
}

/**
 * THE colour field: one box with the swatch in it – tap the swatch for the picker, or type the hex.
 * `value` is the text as typed; the caller decides what it stores. `usable` false (or an empty box)
 * paints `fallback`, the colour that is really live, never the unusable text.
 *
 * `preset` is a named colour beside the hex («Tinte»): a ▾ then offers it and the picker.
 */
export function ColorField({ value, onChange, fallback, usable = isHexColor(value), pickLabel, ariaLabel, preset }: {
  value: string
  onChange: (next: string) => void
  fallback: string
  usable?: boolean
  /** the swatch's name for a screen reader */
  pickLabel: string
  /** the text box's own name, where no `<label>` names it */
  ariaLabel?: string
  preset?: { label: string; title: string; swatch: string; active: boolean; pickerLabel: string; onPick: () => void }
}) {
  const picker = useRef<HTMLInputElement>(null)
  const colour = usable ? pickerHex(value) : fallback
  return (
    <span className="adm-input adm-colorfield">
      <span className="adm-color-swatch" style={{ background: preset?.active ? preset.swatch : colour }}>
        <input ref={picker} type="color" value={colour} aria-label={pickLabel} onChange={(e) => onChange(e.target.value)} />
      </span>
      <input
        className={`adm-color-text${preset?.active ? ' named' : ''}`} type="text" value={preset?.active ? '' : value} aria-label={ariaLabel}
        placeholder={preset?.active ? preset.label : fallback} aria-invalid={value.trim() !== '' && !usable && !preset?.active ? true : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {preset && (
        <Menu
          trigger={(
            <button type="button" className="adm-color-more" aria-label={preset.pickerLabel} title={preset.pickerLabel}>
              <Icon id="chevron-down" />
            </button>
          )}
          items={[
            { label: <span title={preset.title}>{preset.label}</span>, onClick: preset.onPick },
            { label: <span>{preset.pickerLabel}</span>, onClick: () => picker.current?.click() },
          ]}
          popupClassName="adm-menu-list"
          itemClassName={() => 'adm-menu-item'}
        />
      )}
    </span>
  )
}

/** Status pill: tone drives the dot + text colour. */
export function StatusBadge({ tone, label, state }: {
  tone: 'on' | 'off' | 'warn' | 'err'
  label: string
  state: string
}) {
  return (
    <span className={`adm-badge ${tone}`}>
      <span className="adm-badge-dot" aria-hidden />
      <span className="adm-badge-label">{label}</span>
      <span className="adm-badge-state">{state}</span>
    </span>
  )
}

/** One key/value metric row inside a card. */
export function Metric({ label, value, tip }: { label: string; value: string; tip?: string }) {
  return (
    <div className="adm-sys-metric">
      <span className="adm-sys-metric-label">
        {label}
        {tip && <InfoTip label={label} text={tip} />}
      </span>
      <span className="adm-sys-metric-value adm-mono">{value}</span>
    </div>
  )
}

/** A labelled usage bar: filled fraction = used/total.
 *
 *  ⚠️ Sized by `width`, not `transform: scaleX()`. Scaling collapsed the fill to nothing at
 *  0 % — where the CSS `min-width: 2px` is meant to leave a sliver saying «this bar is empty»,
 *  not «this bar is missing» — and it stretched the pill's `border-radius` with the element, so
 *  the cap came out squashed at every value in between. */
export function UsageBar({ pctFilled, tone = 'blue' }: { pctFilled: number; tone?: 'blue' | 'amber' }) {
  const pct = Math.max(0, Math.min(100, pctFilled))
  return (
    <div className="adm-sys-bar" role="img" aria-label={fillTemplate(appConfig.copy.admin.usageBar.aria, { pct: Math.round(pctFilled) })}>
      <span className={`adm-sys-bar-fill ${tone}`} style={{ width: `${pct}%` }} />
    </div>
  )
}

/**
 * A bar for work that is RUNNING, not for a level that is filling up (that is `UsageBar`).
 *
 * Determinate when the work can say how far it is, and Shell trail when it cannot —
 * which is honest for the moment before the first count arrives, and for a server that reports
 * nothing at all. The label is the sentence above it; `pct` is shown beside it when known.
 */
export function ProgressBar({ done, total, label }: { done?: number; total?: number; label?: string }) {
  const determinate = typeof done === 'number' && typeof total === 'number' && total > 0
  const pct = determinate ? Math.max(0, Math.min(100, (done / total) * 100)) : 0
  return (
    <div className="adm-progress">
      {(label || determinate) && (
        <p className="adm-progress-label">
          <span>{label}</span>
          {determinate && <b>{Math.round(pct)}&nbsp;%</b>}
        </p>
      )}
      <div
        className={determinate ? 'adm-sys-bar' : 'adm-progress-wait'}
        role="progressbar"
        aria-label={label}
        aria-valuemin={determinate ? 0 : undefined}
        aria-valuemax={determinate ? total : undefined}
        aria-valuenow={determinate ? done : undefined}
      >
        {determinate ? <span className="adm-sys-bar-fill blue" style={{ width: `${pct}%` }} /> : <ShellLoader />}
      </div>
    </div>
  )
}

/** Teaching empty / load / error state. `message` is the headline; `hint` teaches the
 *  next action (e.g. which CLI command populates this surface); `action` is an optional
 *  button/link. `tone='err'` colours it as a failure. Replaces the bare inline
 *  `<div className="adm-state">…` blocks that were copy-pasted across every view.
 *
 *  ⚠️ A dashed row, deliberately: «hier steht noch nichts» is a placeholder, and a centred
 *  36px block said it in a different voice on every second page. The action sits at the right edge of the row while it fits and drops
 *  under the text when it does not. */
export function EmptyState({ message, hint, action, tone, loading = false }: {
  message: string
  hint?: ReactNode
  action?: ReactNode
  tone?: 'err'
  loading?: boolean
}) {
  return (
    <div className={`adm-empty${tone === 'err' ? ' err' : ''}`}>
      <div className="adm-empty-txt">
        <p className="adm-empty-msg">{loading ? <LoadingStatus>{message}</LoadingStatus> : message}</p>
        {hint && <p className="adm-empty-hint">{hint}</p>}
      </div>
      {action && <div className="adm-empty-action">{action}</div>}
    </div>
  )
}

/** A card whose data is not there: still being read, or the read failed – then it says so and
 *  offers the read again, and the cards around it stay. Never «nicht gesetzt»: that is an answer. */
export function NotLoaded({ failed, message, onRetry, running }: { failed: boolean; message?: string; onRetry: () => Promise<void>; running?: boolean }) {
  const C = appConfig.copy.admin.common
  if (!failed) return <EmptyState loading message={C.configLoading} />
  return <EmptyState tone="err" message={message ?? C.loadFailed} action={<RetryButton onRetry={onRetry} running={running} />} />
}

/** «Erneut versuchen» for a failed read; waits on its own press, and on `running` where the
 *  read is shared or not the press's own promise. */
export function RetryButton({ onRetry, running = false }: { onRetry: () => Promise<void>; running?: boolean }) {
  const [pressed, setPressed] = useState(false)
  const busy = pressed || running
  return (
    <button type="button" className="btn adm-int-btn" disabled={busy} aria-busy={busy || undefined}
      onClick={() => { setPressed(true); void onRetry().finally(() => setPressed(false)) }}>
      {busy && <ShellLoader />}{appConfig.copy.admin.common.retry}
    </button>
  )
}

/**
 * A tinted inline panel that names a CONSEQUENCE and puts the fix right next to it.
 *
 * Two callers, deliberately one shape: «ohne Alarm-Webhook-Secret bleibt der Eingang zu» on the
 * Alarmierung page, and «Kartenmitte gesetzt — Suchbereich daraus übernehmen?» in the Adresssuche
 * card. Both are the same move: the page knows something the operator does not, and the button
 * that settles it belongs in the same box as the sentence rather than three cards away.
 *
 * `tone='blue'` is an OFFER (one tap and it is done), amber a consequence already in force.
 * Never red — nothing offered here is destructive. `preview` shows the value that WOULD be
 * written, because an offer nobody can read before accepting is a dice roll.
 */
export function Offer({ tone = 'amber', icon, title, body, preview, children }: {
  tone?: 'amber' | 'blue'
  icon: string
  title: string
  body: string
  preview?: string
  children?: ReactNode
}) {
  return (
    <div className={`adm-offer${tone === 'blue' ? ' blue' : ''}`}>
      <Icon id={icon} className="adm-offer-ic" />
      <div className="adm-offer-txt">
        <span className="adm-offer-t">{title}</span>
        <span className="adm-offer-b">{body}</span>
        {preview && <p className="adm-offer-preview">{preview}</p>}
        {children && <div className="adm-offer-acts">{children}</div>}
      </div>
    </div>
  )
}

export interface Column { key: string; label: string; num?: boolean }

/** Data table chrome — owns the scroll wrapper, the `.adm-table` element and the header
 *  row (built from `columns`, with right-alignment for numeric columns). The caller still
 *  renders the `<tr><td>…` body as `children`, so heterogeneous cells stay flexible; what
 *  was duplicated (wrapper + thead markup + alignment classes) now lives here once. */
export function Table({ columns, className, children }: { columns: Column[]; className?: string; children: ReactNode }) {
  const ref = useCellLabels()
  return (
    <div className="adm-table-wrap">
      <table ref={ref} className={`adm-table${className ? ` ${className}` : ''}`}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.num ? 'adm-num' : undefined}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

/** Transient async-result chip (the "OK" / "Fehler" / "geleert" pills). Announces itself
 *  to screen readers via `role="status"` (the bare spans before were silent), and—when
 *  `onExpire` is given—auto-clears after `clearAfterMs` so a stale result can't linger. A failure
 *  (`err`) stays until the next result: somebody who looked away has to find it.
 *  Parents that want the auto-clear must remount per result (pass a changing `key`), since
 *  the timer is armed on mount. */
export function ResultChip({ tone, children, onExpire, clearAfterMs = 6000 }: {
  tone: 'ok' | 'err' | 'off'
  children: ReactNode
  onExpire?: () => void
  clearAfterMs?: number
}) {
  useEffect(() => {
    if (!onExpire || tone === 'err') return
    const t = window.setTimeout(onExpire, clearAfterMs)
    return () => window.clearTimeout(t)
  }, [onExpire, clearAfterMs, tone])
  return (
    <span className={`adm-test-chip ${tone}`} role="status" aria-live="polite">{children}</span>
  )
}

/** Monospace copy area — tokens, URLs, curl examples. The whole surface is clickable. */
export function CopyChip({ value, display }: { value: string; display?: string }) {
  const C = appConfig.copy.admin.common
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch { /* clipboard blocked (http/permissions) — the text stays selectable */ }
  }
  return (
    <button type="button" className={`adm-copychip${copied ? ' copied' : ''}`}
      onClick={() => void copy()} title={copied ? C.copied : C.copy} aria-label={C.copy}>
      <code>{display ?? value}</code>
      <span className="adm-copy-btn" aria-hidden>
        <Icon id={copied ? 'check' : 'doc'} />
      </span>
    </button>
  )
}

/** What ConfirmButton shows before the question: its words, or an icon and the name it goes by. */
type ConfirmTrigger =
  | { label: string; ariaLabel?: undefined }
  | { label: ReactElement; ariaLabel: string }

/** Two-step inline confirm — replaces native window.confirm in the admin shell. First
 *  click swaps the button for the QUESTION plus the act by name («Löschen») and cancel;
 *  auto-reverts after 8 s untouched, so a stray click never leaves an armed destructive button
 *  behind. The act's name is the trigger's own words unless `confirmLabel` shortens them.
 *
 *  `className` + `ariaLabel` exist for the icon-only bins in the config editors
 *  (ConfigSections · `.adm-formlink-x`): same two-step, but the trigger has to keep the row's
 *  own shape and its accessible name, because there is no visible label to read. */
export function ConfirmButton({ confirmLabel, question, danger, primary, disabled, className, onConfirm, ...trigger }: ConfirmTrigger & {
  /** the act by name; without it the button says what the trigger said */
  confirmLabel?: string
  /** one short sentence naming the consequence (shown next to the pair of buttons) */
  question: string
  danger?: boolean
  primary?: boolean
  disabled?: boolean
  /** replaces the default button classes — for triggers that are not a `.btn` */
  className?: string
  onConfirm: () => void
}) {
  const [armed, setArmed] = useState(false)
  const { label, ariaLabel } = trigger
  if (!armed) {
    return (
      <button type="button" disabled={disabled} onClick={() => setArmed(true)}
        title={ariaLabel} aria-label={ariaLabel}
        className={className ?? `btn ${primary ? 'adm-save-btn' : danger ? 'adm-danger-btn' : 'adm-int-btn'}`}>
        {label}
      </button>
    )
  }
  return <ConfirmPrompt question={question} danger={danger}
    confirmLabel={confirmLabel ?? (trigger.ariaLabel === undefined ? trigger.label : trigger.ariaLabel)}
    onConfirm={() => { setArmed(false); onConfirm() }} onCancel={() => setArmed(false)} />
}

/** The armed half of ConfirmButton: the question, the act by name and Abbrechen, calling `onCancel`
 *  by itself after 8 s so a forgotten prompt does not sit there armed. Exported for the one
 *  caller whose trigger is not a button of its own – an action picked from a ⋯ menu, which has
 *  closed by the time the question is asked (LinksView). */
export function ConfirmPrompt({ question, confirmLabel, danger, onConfirm, onCancel }: {
  question: string
  /** the act by name, in the words of what was tapped («Deaktivieren») – never «Ja, …»
   *  (docs/copy-and-wording.md) */
  confirmLabel: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const C = appConfig.copy.admin.common
  // an Effect Event, so the timer starts once and does not restart on every parent render
  const timeout = useEffectEvent(onCancel)
  useEffect(() => {
    const t = window.setTimeout(timeout, 8000)
    return () => window.clearTimeout(t)
  }, [])
  return (
    <span className="adm-confirm" role="alertdialog" aria-label={question}>
      <span className="adm-confirm-q">{question}</span>
      <button type="button" className={`btn ${danger ? 'adm-danger-btn' : 'adm-save-btn'}`}
        onClick={onConfirm}>{confirmLabel}</button>
      <button type="button" className="btn adm-int-btn" onClick={onCancel}>{C.confirmNo}</button>
    </span>
  )
}

export interface MenuAction {
  label: string
  onClick: () => void
  /** off + non-clickable; `title` explains why (surfaced natively on the still-hoverable item). */
  disabled?: boolean
  title?: string
  /** destructive tint (e.g. Deaktivieren). */
  danger?: boolean
}

// «More» (⋯) action menu — one compact trigger that opens a themed dropdown of row actions,
// replacing a wide row of inline buttons. Click-away and Esc close it. Keeps the actions
// legible (full labels in the list) while decluttering dense tables.
export function ActionMenu({ actions, ariaLabel, disabled }: {
  actions: MenuAction[]
  ariaLabel: string
  disabled?: boolean
}) {
  // Base UI's Positioner handles the portal + collision-aware flip-up that this used to hand-roll
  // (getBoundingClientRect + a 260px threshold + scroll/resize close), and adds keyboard nav.
  // The .adm-menu wrapper stays for layout (.adm-members-actions-col .adm-menu); the open trigger
  // styles off [data-popup-open] (Base UI) instead of the old .adm-menu.open class.
  return (
    <span className="adm-menu">
      <Menu
        trigger={
          <button type="button" className="adm-menu-btn" aria-label={ariaLabel} disabled={disabled}>
            <Icon id="more" className="adm-menu-ic" />
          </button>
        }
        items={actions.map((a) => ({
          label: <span>{a.label}</span>,
          onClick: a.onClick,
          danger: a.danger,
          disabled: a.disabled,
          // a disabled item keeps its reason visible (native title never shows on a disabled control)
          reason: a.title,
        }))}
        popupClassName="adm-menu-list"
        itemClassName={() => 'adm-menu-item'}
        reasonClassName="adm-menu-reason"
      />
    </span>
  )
}

export interface SelectOption<V extends string = string> { value: V; label: string }

// Custom listbox dropdown — replaces the native <select> so the open list is themed
// (tokens, day/night) instead of the OS chrome. Keyboard-accessible: ↑/↓ move, Enter/␣
// open & choose, Esc closes; click-away dismisses. Same value/onChange contract as a
// native select, so it drops into existing controlled fields. `V` is the options' value type: a
// list of literal values hands `onChange` that literal union, not a bare string.
export function Select<V extends string>({ value, onChange, options, ariaLabel, mono }: {
  value: V
  onChange: (v: V) => void
  options: SelectOption<V>[]
  ariaLabel?: string
  mono?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const listId = useId()
  const current = options.find((o) => o.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    setActive(Math.max(0, options.findIndex((o) => o.value === value)))
    // 'pointerdown', not 'mousedown': touch synthesizes mousedown late or not at all,
    // so tapping outside would not reliably close the listbox
    const onDoc = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDoc)
    return () => document.removeEventListener('pointerdown', onDoc)
  }, [open, options, value])

  const choose = (v: V) => { onChange(v); setOpen(false) }

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) setOpen(true)
      else setActive((a) => Math.min(options.length - 1, a + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (open) setActive((a) => Math.max(0, a - 1))
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (open) choose(options[active].value)
      else setOpen(true)
    } else if (e.key === 'Escape' && open) {
      // the open list's Esc is its own: it must not also close the drawer or sheet around it
      e.stopPropagation()
      setOpen(false)
    }
  }

  return (
    <div className={`adm-select${open ? ' open' : ''}`} ref={ref}>
      <button
        type="button"
        className={`adm-select-btn${mono ? ' mono' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onKey}
      >
        <span className="adm-select-val">{current?.label ?? ''}</span>
        <Icon id="chevron-down" className="adm-select-chev chev" />
      </button>
      {open && (
        <ul className="adm-select-list" role="listbox" id={listId} aria-label={ariaLabel}>
          {options.map((o, i) => (
            <li
              key={o.value}
              role="option"
              aria-selected={o.value === value}
              className={`adm-select-opt${o.value === value ? ' sel' : ''}${i === active ? ' active' : ''}`}
              onMouseEnter={() => setActive(i)}
              // choose on pointerdown: same blur-guard as the old onMouseDown (preventDefault
              // keeps focus on the trigger), but it fires reliably for touch too
              onPointerDown={(e) => { e.preventDefault(); choose(o.value) }}
              // …and on click for drivers that never send pointerdown (jsdom's fireEvent).
              // No double-fire in a browser: choosing unmounts the row, so its click never lands.
              onClick={() => choose(o.value)}
            >
              <span className="adm-select-opt-label">{o.label}</span>
              {o.value === value && <Icon id="check" className="adm-select-tick" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * Type, or pick a name off a list — the combo the Kommandant field wears (04.09.).
 *
 * ⚠️ Why this and not `Select`. The 03.09. Rapport printed the Kommandant as «Paul Hauptmann»
 * beside an Einsatzleiter called «Hauptmann Paul» — the same person, written in two orders,
 * because this was a free text box while the whole Personalstamm is «Nachname Vorname». A plain
 * `Select` would fix the order but shut out the two cases a station really has: a config edited
 * before any roster exists, and a Kommandant who is not in this station's own list. So the
 * roster is the FIRST answer and free text is the last one, which is exactly how the Rapport
 * already asks for the Einsatzleiter.
 *
 * ⚠️ It never materialises a value on render. Empty is the honest starting state — this page
 * PUTs the whole config document, so a name that appeared by itself would be saved as a decision
 * nobody made (the same trap `resolveLocaleChoice` exists for one field up).
 */
export function NameCombo({ value, onChange, options, placeholder, ariaLabel }: {
  value: string
  onChange: (v: string) => void
  /** the roster, in ITS OWN order and spelling — empty means «no list», and the control is
   *  then a plain text field with no list to open */
  options: string[]
  placeholder?: string
  ariaLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const listId = useId()
  const q = value.trim().toLowerCase()
  // an exact hit is not a suggestion — once the field says what the list says, the popup has
  // nothing left to offer and would just sit over the next field
  const matches = options.filter((o) => o.toLowerCase() !== q && (!q || o.toLowerCase().includes(q))).slice(0, 8)
  const show = open && matches.length > 0

  useEffect(() => {
    if (!show) return
    const onDoc = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDoc)
    return () => document.removeEventListener('pointerdown', onDoc)
  }, [show])

  const choose = (v: string) => { onChange(v); setOpen(false) }

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(matches.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)) }
    // ⚠️ Enter only commits a HIGHLIGHTED suggestion. Otherwise it must leave the typed text
    // alone: the free-text case is the whole reason this is not a Select, and silently swapping
    // what somebody typed for the nearest roster name is the failure it exists to avoid.
    else if (e.key === 'Enter' && show && matches[active]) { e.preventDefault(); choose(matches[active]) }
    else if (e.key === 'Escape') setOpen(false)
  }

  return (
    <div className={`adm-select adm-combo${show ? ' open' : ''}`} ref={ref}>
      <input
        className="adm-input" type="text" value={value} placeholder={placeholder} aria-label={ariaLabel}
        role="combobox" aria-expanded={show} aria-controls={listId} aria-autocomplete="list"
        onChange={(e) => { onChange(e.target.value); setActive(0); setOpen(true) }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKey}
      />
      {show && (
        <ul className="adm-select-list" role="listbox" id={listId} aria-label={ariaLabel}>
          {matches.map((o, i) => (
            <li
              key={o} role="option" aria-selected={o === value}
              className={`adm-select-opt${i === active ? ' active' : ''}`}
              onMouseEnter={() => setActive(i)}
              onPointerDown={(e) => { e.preventDefault(); choose(o) }}
              onClick={() => choose(o)}
            >
              <span className="adm-select-opt-label">{o}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// --- Secret tokens -------------------------------------------------------------------
//
// Three admin surfaces manage a shared secret with the backend: the Statistik-Export token,
// the Einsatz-Link minting key and the Erfassungs-Poster secret. All three are the same
// object — one value the server holds, handed out ONCE when it is minted, rotated to cut off
// every consumer at a stroke, deleted as the off switch (fail-closed: no secret, no surface).
// They were three hand-written copies of the same hook and the same card, differing in an
// endpoint prefix, a copy namespace and one example string.

/** What the backend answers: whether a secret exists, plus the value itself — only in the
 *  reply to a rotation. A later GET says `configured: true` and no token, which is why the
 *  card shows the value once and never again. */
export interface SecretState { configured: boolean; token?: string | null }

export interface SecretApi {
  /** null until the server has answered; `failed` says whether it is still being asked */
  state: SecretState | null
  /** the last read did not get through: whether there is a secret is UNKNOWN. A card must not say
   *  «off» then, nor offer to enable it – that mints a new key over one that may be in use. */
  failed: boolean
  reload: () => Promise<void>
  busy: boolean
  result: { tone: 'ok' | 'err'; text: string } | null
  clearResult: () => void
  /** Say something on the card's own result chip. For the extra actions a surface hangs on a
   *  secret — «Poster konnte nicht erzeugt werden» belongs in the same slot, last one wins. */
  report: (tone: 'ok' | 'err', text: string) => void
  rotate: () => Promise<void>
  disable: () => Promise<void>
}

/**
 * For a page of independent cards that each read their own data and cannot say beforehand how
 * tall they will be. Shown as each answer landed, a card that filled up pushed every card under
 * it – and the button in it – down the page. Here the cards mount at once (so all reads run in
 * parallel) and stand together once each one's FIRST read is over (lib/firstReads – bounded, and
 * how a card registers its read); until then the page is one loading line. A later reload never
 * hides them again.
 */
export function ReadTogether({ children }: { children: ReactNode }) {
  const { ready, register } = useFirstReads()
  return (
    <FirstReads value={register}>
      {!ready && <Card><EmptyState loading message={appConfig.copy.admin.common.configLoading} /></Card>}
      <div className="adm-editor" hidden={!ready}>{children}</div>
    </FirstReads>
  )
}

/**
 * The get / rotate / disable trio behind a secret-token card.
 *
 * `basePath` is the backend resource — `/api/stats/secret`, with `POST <basePath>/rotate` and
 * `DELETE <basePath>`. `said` is the caller's own copy: a rotated poster and a rotated export
 * token are not the same sentence, so nothing here holds a string.
 *
 * A secret nobody has set yet is an ANSWER (`configured: false`, 200). A failed read is none, and
 * is kept apart (`failed`): until 22.12.2026 it read as «not configured» and offered «Aktivieren».
 */
export function useSecret(basePath: string, said: { rotated: string; disabled: string; failed: string }): SecretApi {
  const [state, setState] = useState<SecretState | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)

  const reload = useCallback(async () => {
    try { setState(await apiGet<SecretState>(basePath)); setFailed(false) } catch { setFailed(true) }
  }, [basePath])
  const firstRead = useFirstRead()
  useEffect(() => { firstRead(reload()) }, [firstRead, reload])

  const rotate = async () => {
    setBusy(true)
    try {
      setState(await apiPost<SecretState>(`${basePath}/rotate`, {}))
      setResult({ tone: 'ok', text: said.rotated })
    } catch (e) { setResult({ tone: 'err', text: apiErrorText(e, said.failed) }) } finally { setBusy(false) }
  }

  const disable = async () => {
    setBusy(true)
    try {
      await apiDelete(basePath)
      setState({ configured: false })
      setResult({ tone: 'ok', text: said.disabled })
    } catch (e) { setResult({ tone: 'err', text: apiErrorText(e, said.failed) }) } finally { setBusy(false) }
  }

  return {
    state, failed, reload, busy, result,
    clearResult: () => setResult(null),
    report: (tone, text) => setResult({ tone, text }),
    rotate,
    disable,
  }
}
