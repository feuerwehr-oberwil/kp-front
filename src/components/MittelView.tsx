import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { clearDraft, keepDraft, readDraft } from '../lib/draftKeep'
import { scrollBehavior } from '../lib/reducedMotion'
import { matchesQuery, searchQuery } from '../lib/search'
import { pointAtField } from '../lib/pointAtField'
import { Icon } from '../lib/icons'
import { SearchField } from './SearchField'
import { appConfig } from '../config/appConfig'
import { deploymentName, getDeploymentConfig, reportLinks, type DeploymentMittelItem, type DeploymentMittelSource } from '../lib/deploymentConfig'
import { fillTemplate, stripUnprintable, unitLabel } from '../lib/format'
import { linkTokenValues, resolveLinkUrl, type ReportLinkFacts } from '../lib/reportLinks'
import { cx } from '../lib/cx'
import { caretToEnd } from '../lib/ui'
import { Menu, Overlay, Sheet, SheetFoot } from '../lib/overlays'
import { Combo } from './Combo'
import { Stepper } from './Stepper'
import { Button, IconButton } from './Button'
import { EmptyState } from './EmptyState'
import type { MittelEntry } from '../types'
import {
  visibleMittel, groupBySource, currentLineFor, currentMengeFor, availableFor, mittelListGroups, groupCatalogue,
  mittelRecommendations, defaultSourceFor,
  type CurrentMittel, type MittelListCell, type MittelListRow, type MittelRecommendation, type SymbolMatch,
  type TruppForMittel,
  type MittelDraft,
} from '../lib/mittel'
import { CaptureUsageChip, type CaptureUsage } from './CaptureUsageChip'
import s from './Mittel.module.css'
import { readsStrip } from '../lib/laneVars'
import { useIsPhone } from '../lib/useIsPhone'
import { usePageQuery } from '../lib/pageWidth'
import { EXTRA_WIDE_QUERY, WIDE_QUERY } from '../lib/breakpoints'
import { balanceColumns } from '../lib/balanceColumns'
import { usePageHeadFit } from '../lib/pageHeadFit'
import c from './SurfaceControls.module.css'
import { FilterStrip } from './FilterStrip'
import { MAX_TOOL_HITS, ToolHits } from './inventory/ToolHits'
import { findTools, useInventory, type VehicleInventory } from '../lib/inventory'

/** (the draft type lives with the Mittel rules, lib/mittel; re-exported for the view's callers) */
export type { MittelDraft }

/** The identity of one recorded line: material + unit + source (see lib/mittel · mittelKey). */
type MatProbe = Pick<MittelEntry, 'materialId' | 'label' | 'unit' | 'sourceId' | 'sourceLabel'>

/** What the pencil opened on: the line's identity, its current count, and whether it is a
 *  hand-added one — only those can be renamed, re-united, re-sourced, given a Bestand or
 *  removed. A catalogue row's name and unit ARE the config; the pencil only writes its remark. */
interface EditTarget {
  probe: MatProbe
  menge: number
  label: string
  note: string
  custom: boolean
  stock?: number
}

/** Remaining stock in WORDS: «0 von 1 übrig», red only past what is there – «1 mehr als vorhanden»
 *  (owner pick UX journeys B2·31, 25.11.2026). Until then dots: filled = still there, empty =
 *  used, red = none left, the meaning in the tooltip only – after «+» on the one Wärmebildkamera
 *  both walkers read the red ring as «defekt» or «Fahrzeug fehlt». */
function StockLeft({ remaining, total }: { remaining: number; total: number }) {
  const M = appConfig.copy.mittel
  return remaining < 0
    ? <span className={cx(s.noch, s.over)}>{fillTemplate(M.stockOver, { n: -remaining })}</span>
    : <span className={s.noch}>{fillTemplate(M.stockLeft, { n: remaining, total })}</span>
}

/** One group of the list, as `GroupColumns` places it. */
interface ListGroup { key: string; rows: number; node: ReactNode }

/** The groups of the list. On a wide screen in columns without holes: 3 from Full HD, 4 on a 27-inch
 *  monitor, read (and tabbed) down one column, then the next. A group's height counts its rows at
 *  rest, so a row that opens never sends a group to another column. Below, the groups are the list's
 *  own children and its grid places them. */
function GroupColumns({ groups }: { groups: ListGroup[] }) {
  const wide = usePageQuery(WIDE_QUERY)
  const extraWide = usePageQuery(EXTRA_WIDE_QUERY)
  if (!wide) return groups.map((g) => g.node)
  return (
    <div className={s.columns}>
      {/* the group's head and the gap under it take about a row */}
      {balanceColumns(groups, extraWide ? 4 : 3, (g) => g.rows + 1).map((col) => (
        <div key={col[0].key}>{col.map((g) => g.node)}</div>
      ))}
    </div>
  )
}

// The Mittel surface: a deliberately lean material-use log. ONE primary list (decision
// 2026-07-09): the whole catalogue grouped by category, every row directly editable with a
// ±stepper — the stepper value IS «verwendet», remaining stock reads in words («0 von 1 übrig»,
// StockLeft) and a booked row names its vehicle (UX pick B2·31, 25.11.2026). Materials
// stocked on several vehicles expand to per-source stepper sub-rows. Free-typed lines live
// in a trailing «Weitere» group (the composer exists only for those). «nach Quelle» stays as
// the second view — the Nachschub question (what does the TLF need back).
// A row that carries no count renders COMPACT (05.09.): Bezeichnung + Restbestand + one «+»,
// no ±stepper — a full catalogue is otherwise a screen of zeroes, and on a phone every one of
// those zeroes costs a second, wrapped line. The «+» books 1 AND opens the full row in the same
// tap; the row folds back to the «+» the moment its count is 0 again (`touched`).
export function MittelView({ entries, canEdit, onSave, captureUsage, placedSymbols, trupps, linkFacts }: {
  entries: MittelEntry[]
  canEdit: boolean
  onSave: (d: MittelDraft) => void
  /** QR self-reporting in use — «QR: N Einträge · zuletzt HH:MM» chip (informational) */
  captureUsage?: CaptureUsage | null
  /** every symbol standing on Lage + all plans — feeds the «Gesetzt, aber nicht erfasst»
   *  reconciliation strip (lib/mittel · mittelRecommendations) */
  placedSymbols?: readonly SymbolMatch[]
  /** the Trupps on the Atemschutz-Tafel — what a `perAtemschutz` / `equipment` catalogue entry
   *  counts (lib/mittel · truppPlacedCount) */
  trupps?: readonly TruppForMittel[]
  /** the Einsatz, for the placeholders of the station's own links (config `report.links`) */
  linkFacts?: ReportLinkFacts
}) {
  const M = appConfig.copy.mittel
  // the head's controls carry their word on a wide screen, the bare glyph on a phone (22.09.2026)
  const phone = useIsPhone()
  const cfg = getDeploymentConfig().mittel
  const catalogue = cfg?.catalogue ?? appConfig.mittel.catalogue
  const sources = cfg?.sources ?? appConfig.mittel.sources
  const units = cfg?.units?.length ? cfg.units : appConfig.mittel.units
  const categorised = catalogue.some((c) => c.category)

  const [view, setView] = useState<'list' | 'source'>('list')
  /* The composer, and what it opens WITH. `{}` is the bare «+» (nothing typed yet); a `seed`
   * carries the search query straight into the Bezeichnung — see `createRow` below. Null is
   * closed. It was a boolean until 11.09., when «suchen heisst erfassen» made the query the
   * first field's value rather than something to type a second time. */
  const [composer, setComposer] = useState<{ seed?: string; source?: string } | null>(null)
  // multi-source rows expanded to their per-source stepper sub-rows
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  // Row keys whose full ±form is standing. A row at 0 renders COMPACT (see the `compact` flags
  // below); this set is what keeps the form up across the write round trip, so the stepper the
  // «+» just opened is there before the new entry has come back as a prop.
  // ⚠️ It follows the count BOTH ways (05.09., product owner): a write that lands the row back
  // at 0 drops the key, so the «+» returns on that very tap instead of after leaving Material
  // and coming back. The stepper does go out from under the thumb on the tap that reaches 0 —
  // that is the asked-for trade, and the «−» it was on sits nowhere near the «+» it leaves.
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set())
  /** @param total what the row's own total will read after this write — 0 folds it back up */
  const mark = (key: string, total: number) => setTouched((cur) => {
    if (total > 0) return cur.has(key) ? cur : new Set(cur).add(key)
    if (!cur.has(key)) return cur
    const next = new Set(cur)
    next.delete(key)
    return next
  })
  // free-text search + category quick filter, built like the Anwesenheit's search line: one row
  // of chrome over the list, never two. A full catalogue is a long scroll on a phone, and
  // «wo war nochmal der Ölbinder» is the question this surface gets asked under pressure.
  const [q, setQ] = useState('')
  // a SET: several categories OR together («Schläuche + Geräte»), an empty set means «alle»
  const [categorySel, setCategorySel] = useState<ReadonlySet<string>>(() => new Set())

  const current = useMemo(() => visibleMittel(entries), [entries])
  const lines = current.length
  // the one search fold (lib/search): umlauts both ways, one typo
  const needle = useMemo(() => searchQuery(q), [q])
  const bySource = useMemo(() => groupBySource(current, M.noSource), [current, M.noSource])
  const allGroups = useMemo(
    () => mittelListGroups(entries, catalogue, sources, { other: M.categoryOther, custom: M.customGroup }),
    [entries, catalogue, sources, M.categoryOther, M.customGroup],
  )
  // the menu lists every category the catalogue actually has — computed off the UNFILTERED
  // groups, or picking one would remove every other row from the menu along with the list
  const categories = useMemo(() => allGroups.map((g) => g.category), [allGroups])
  /** what the filter has on, for the button's tooltip and the strip under the line — never
   *  printed on the button itself */
  const categoryOn = categories.filter((c) => categorySel.has(c)).join(' · ')
  const groups = useMemo(() => allGroups
    .filter((g) => categorySel.size === 0 || categorySel.has(g.category))
    .map((g) => ({ ...g, rows: needle ? g.rows.filter((r) => matchesQuery(needle, r.label)) : g.rows }))
    .filter((g) => g.rows.length), [allGroups, categorySel, needle])
  // the source view is grouped by Fahrzeug, so the category filter does not apply there — but
  // the search does: it is the same question asked of a shorter list.
  const bySourceShown = useMemo(() => (needle
    ? bySource.map((g) => ({ ...g, items: g.items.filter((c) => matchesQuery(needle, c.label)) })).filter((g) => g.items.length)
    : bySource), [bySource, needle])

  // «Auf den Fahrzeugen» (owner pick 1A, 22.12.2026): the same search also says where a tool lies –
  // everything the vehicles carry, not only what the catalogue records
  const inventory = useInventory()
  const toolHits = useMemo(() => findTools(inventory, q), [inventory, q])
  const recordTool = (label: string, vehicle: VehicleInventory) => {
    const source = sources.find((x) => x.id === vehicle.id || x.label === vehicle.label)
    setComposer({ seed: label, source: source?.label ?? vehicle.label })
  }

  // expanding a multi-source row opens its sub-rows BELOW it, which on a full catalogue is
  // regularly below the fold — so the row that was just opened scrolls itself into view.
  // `nearest` never moves an already-visible row. (Optional call: jsdom has no scrollIntoView.)
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const toggleExpand = (key: string) => setExpanded((cur) => {
    const next = new Set(cur)
    if (next.has(key)) next.delete(key)
    else {
      next.add(key)
      requestAnimationFrame(() => rowRefs.current[key]?.scrollIntoView?.({ block: 'nearest', behavior: scrollBehavior() }))
    }
    return next
  })

  // stepper / status change on a list cell. EVERY row treats 0 as a normal value — a catalogue
  // row because it IS the catalogue, a hand-added one because it can now be corrected, renamed
  // and removed from the pencil dialog, and a line that disappears under your thumb takes those
  // handles with it. Removal is explicit and lives in that dialog (it used to be «step to 0» plus
  // an undo toast, which put a destructive act one mis-tap from «−» at 1).
  /** A PENCIL, not a field in the row: an input beside the ±stepper squeezed the material name
   *  down to «Auff…», and the name is what the row is for. The pencil carries a dot when a
   *  remark exists and opens a small dialog, where a sentence has room to be written — and, on a
   *  hand-added line, where its Bezeichnung, Einheit, Quelle and Bestand can still be corrected.
   *  A catalogue row has none of those to offer: its name and unit ARE the config. */
  const noteField = (probe: MatProbe, menge: number, label: string, custom = false) => {
    const line = currentLineFor(entries, probe)
    const note = line?.note ?? ''
    if (!canEdit) return note ? <div className={s.rowNoteRo}>{note}</div> : null
    return (
      <button
        type="button" className={cx(s.rowNoteBtn, note && s.hasNote)}
        title={note || (custom ? M.editLabel : M.noteLabel)}
        aria-label={`${label} – ${custom ? M.editLabel : M.noteLabel}`}
        onClick={() => setNoteFor({ probe, menge, label, note, custom, stock: line?.stock })}
      ><Icon id="pen" /></button>
    )
  }


  const [noteFor, setNoteFor] = useState<EditTarget | null>(null)
  const saveCell = (row: MittelListRow, cell: MittelListCell, menge: number) => {
    onSave({
      materialId: row.materialId, label: row.label, unit: row.unit,
      sourceId: cell.sourceId, sourceLabel: cell.sourceLabel, menge,
    })
  }

  // per-row stepper change in the source view appends a new total for that exact line
  const editRow = (c: CurrentMittel, menge: number) => {
    onSave({ materialId: c.materialId, label: c.label, unit: c.unit, sourceId: c.sourceId, sourceLabel: c.sourceLabel, menge })
  }

  /** Remove a hand-added line at once, no toast (the delete rule, lib/removal): the save lays its
   *  own ↶ step (the Mittel slice joins the Einsatz timeline, useRecordSlices), and ↶ brings it back. */
  const deleteLine = (probe: MatProbe, menge: number) => {
    onSave({ ...probe, menge, deleted: true })
  }

  /** Apply the pencil dialog. A hand-added line is KEYED by label + unit + source, so renaming it
   *  is not an edit but a move: the old key is tombstoned and a new one opened carrying the count,
   *  the remark and the Bestand across. Both events stay in the log, which is what the Verlauf and
   *  the audit trail are for — the sheet just stops showing the old name. */
  const applyEdit = (t: EditTarget, next: { label: string; unit: string; sourceLabel?: string; stock: number | null; note: string }) => {
    const source = sources.find((x) => x.label === (next.sourceLabel ?? '').trim())
    const moved = t.custom && (
      next.label.trim() !== t.probe.label
      || next.unit.trim() !== t.probe.unit
      || (next.sourceLabel ?? '').trim() !== (t.probe.sourceLabel ?? '')
    )
    if (moved) {
      onSave({ ...t.probe, menge: t.menge, deleted: true })
      onSave({
        materialId: t.probe.materialId, label: next.label.trim(), unit: next.unit.trim(),
        sourceId: source?.id, sourceLabel: source?.label ?? (next.sourceLabel?.trim() || undefined),
        menge: t.menge, note: next.note.trim() || null, stock: next.stock,
      })
      return
    }
    onSave({ ...t.probe, menge: t.menge, note: next.note.trim() || null, ...(t.custom ? { stock: next.stock } : {}) })
  }

  const empty = catalogue.length === 0 && lines === 0
  // «nach Quelle» has nothing to group while nothing is recorded — it falls back to the list
  const sourceView = view === 'source' && lines > 0

  // ── «Gesetzt, aber nicht erfasst» — the symbol→Mittel reconciliation strip ──
  // The offer's third home (28.08.): as a toast it was missed, as a row in the symbol's card it
  // was only seen by whoever re-opened the symbol. The sheet itself now says what stands on
  // Lage/Plan and is missing here; recording the material ANY way makes its line disappear
  // (mittelRecommendations counts every source and label-equal hand-typed lines).
  const recommended = useMemo(
    () => (canEdit && (placedSymbols?.length || trupps?.length)
      ? mittelRecommendations(placedSymbols ?? [], entries, catalogue, trupps)
      : []),
    [canEdit, placedSymbols, trupps, entries, catalogue],
  )
  // ✕ hides the CURRENT suggestion set («something isn't right» — a symbol that only plans).
  // Keyed by content, not a boolean: a new placement changes the signature and the strip is
  // back, because it is then talking about a new fact, not the dismissed one.
  const [recHiddenSig, setRecHiddenSig] = useState('')
  const recSig = recommended.map((r) => `${r.item.id}:${r.missing}`).join('|')
  const showRecs = recommended.length > 0 && recSig !== recHiddenSig
  /** append a missing count onto ONE material+source line, as the running total that line would
   *  then show — the same write path as the steppers, so the Verlauf rows read the same */
  const book = (item: DeploymentMittelItem, sourceId: string | undefined, missing: number) => {
    const src = sources.find((x) => x.id === sourceId)
    const unit = item.unit || appConfig.mittel.defaultUnit
    const key = { materialId: item.id, label: item.label, unit, sourceId: src?.id, sourceLabel: src?.label }
    onSave({ ...key, menge: currentMengeFor(entries, key) + missing })
  }
  /** the fully unambiguous one-tap: book everything onto its Bestand's default source */
  const takeRecommended = () => {
    for (const r of recommended) book(r.item, defaultSourceFor(r.item), r.missing)
  }
  // ANY recommendation ambiguous (several candidate materials for a symbol, and/or several
  // stocked sources)? Then one-tap would book a guess — the button reads «Erfassen …» and opens
  // the picker sheet, which asks all open questions in one go (decision 29.08., mockup 2).
  const recAmbiguous = recommended.some((r) => r.ambiguous)
  const [picking, setPicking] = useState(false)

  /* SUCHEN HEISST ERFASSEN (11.09.) — the app-wide search-to-create door, in the shape the
   * Trupp picker and every Combo already use: the search row IS the entry field, and one row
   * under the matches carries the typed text and says what pressing it will do.
   * ⚠️ It stands beside PARTIAL matches too, not only on «Keine Treffer» (same gate as
   * TruppTeam's Gast row): «Schlauch» finds four catalogue Schläuche and still is not the one
   * that was used, and a door that only opens once the list is empty is a door found by
   * deleting characters. LAST, under the matches, so it is under the thumb exactly when the
   * list could not answer.
   * The composer still asks for Menge/Einheit/Quelle — what is saved here is the retyping of
   * the name, which is the part the operator had already done. */
  const typedMaterial = q.trim()
  const createRow = canEdit && typedMaterial && !composer ? (
    <button type="button" className={s.createRow} onClick={() => setComposer({ seed: typedMaterial })}>
      <Icon id="type" /><span>{fillTemplate(M.composerFromQuery, { name: typedMaterial })}</span>
    </button>
  ) : null

  // …also under «In Verwendung»: that narrows the catalogue, not the question where a tool lies
  const toolRows = toolHits.length > 0
    ? <ToolHits hits={toolHits} label={appConfig.copy.inventory.onVehicles} onRecord={canEdit ? recordTool : undefined} />
    : null

  /** the tools as one more group of the list, as high as it is drawn: the hits past the cap are one row */
  const toolGroup: ListGroup[] = toolRows ? [{ key: 'tools', rows: Math.min(toolHits.length, MAX_TOOL_HITS + 1), node: <Fragment key="tools">{toolRows}</Fragment> }] : []

  // ONE ROW (lib/pageHeadFit)
  const headRef = useRef<HTMLElement>(null)
  const hasSearch = !empty || inventory.length > 0
  const searchInHead = usePageHeadFit(headRef, [lines, captureUsage?.writes, captureUsage?.lastAt, canEdit, hasSearch, categories.length > 1].join('|'))

  /* the search line — the search and its filters, nothing else (pick 2A, 18.11.2026: «+ Anderes
      Material» went up into the head). «ich suche X – X gibt es nicht – also erfasse ich X»
      stays one motion through the create row under the list, which carries the typed name. */
  const searchLine = (
    <>
      <SearchField className={c.search} value={q} onChange={setQ} placeholder={M.searchPlaceholder}
        aria-label={M.searchPlaceholder} inputMode="search" />
      {/* «In Verwendung» is a FILTER, not a second way of reading the surface — it narrows
          the same catalogue to what was actually used, grouped by Fahrzeug. As a tab beside
          «Alle» it claimed a whole segmented track in the header to say one bit. Always
          rendered (disabled while nothing is recorded) so recording the first position does
          not shift the line under the thumb. */}
      <button
        type="button"
        className={cx(c.iconBtn, view === 'source' && c.iconBtnOn)}
        aria-pressed={view === 'source'} disabled={lines === 0}
        title={M.viewBySource} aria-label={M.viewBySource}
        onClick={() => setView((v) => (v === 'source' ? 'list' : 'source'))}
      >
        {/* a TICK, not a truck: what the filter does is «show only the Positionen that have
            a number on them». Grouping those by Fahrzeug is a consequence of that, not the
            point, and a truck in a row of filters reads as a vehicle list. */}
        {/* worded on every device (SurfaceControls · `.word`, ELEM.13): the long word beside
            the glyph on a tablet, the short one under it on a phone */}
        <Icon id="check" /><span className={c.word} aria-hidden="true">{phone ? M.viewBySourceWord : M.viewBySource}</span>
      </button>
      {/* ONE filter button, not a row of chips — the same control the Anwesenheit uses. A
          category row is only worth its space if it is used often, and in the field it is
          not: you search for the thing. What is picked is in the tooltip and ticked in the
          menu; it is never printed on the button, because a label that comes and goes
          changes the button's width and re-anchors the dropdown. Off in the source view, which has
          no categories, but still THERE: without it «In Verwendung» slid 132px to the right
          under the finger that had just pressed it (22.12.2026). */}
      {categories.length > 1 && (
        <Menu
          trigger={
            <button className={cx(c.iconBtn, view === 'list' && categorySel.size > 0 && c.iconBtnOn)} disabled={view !== 'list'}
              aria-label={categoryOn ? `${M.categoryFilterLabel} – ${categoryOn}` : M.categoryFilterLabel}
              title={categoryOn ? `${M.categoryFilterLabel} – ${categoryOn}` : M.categoryFilterLabel}>
              <Icon id="filter" /><span className={c.word} aria-hidden="true">{M.categoryFilterWord}</span>
            </button>
          }
          // headed and multi-select, like the Anwesenheit's: «Schläuche + Geräte» is a real
          // question, and Base UI keeps the menu open on a checkbox so a set can be composed
          // in one visit. «Alle» stays as the readable «nothing is filtered» row.
          items={[
            { kind: 'head' as const, label: M.categoryFilterLabel },
            { kind: 'check' as const, label: M.categoryAll, checked: categorySel.size === 0, onChange: () => setCategorySel(new Set()) },
            ...categories.map((c) => ({
              kind: 'check' as const,
              label: c,
              checked: categorySel.has(c),
              onChange: () => setCategorySel((sel) => { const next = new Set(sel); if (!next.delete(c)) next.add(c); return next }),
            })),
          ]}
        />
      )}
    </>
  )

  return (
    <>
      {/* opaque backdrop so the Mittel surface reads as its own screen, not a card over the map */}
      <div className={s.backdrop} aria-hidden />
      <div className={s.surface} ref={readsStrip}>
      <header ref={headRef} className={s.head}>
        <div className={s.headTitles}>
          <h2>{M.title}</h2>
          <p data-fit-check>{lines ? M.summary(lines) : M.summaryEmpty}</p>
        </div>
        {hasSearch && <div className={s.headSearch} data-search-slot data-search-line={searchInHead || undefined}>{searchInHead && searchLine}</div>}
        <div className={s.headActions}>
          {/* the poster read-out: a footnote, so the first (and only) thing the head's ladder takes
              away when the one row runs out (lib/pageHeadFit) */}
          <span className={s.headQr} data-fold={1}>
            <span className="fold-long"><CaptureUsageChip usage={captureUsage} /></span>
          </span>
          {/* «+ Anderes Material» – an ACT, so it stands in the head (round 18.11.2026 evening, owner
              pick 2A «Acts up»: every action of a page in its head, the row below holds the search
              and its filters only). It stays the EMPTY-query door: with something typed, the row
              under the list is the one that carries the name. Not on an empty catalogue: the empty
              state's own button is the door there. A page-head tile, folding with the ladder to
              + over «Anderes» (`.fold-short`). It stays MOUNTED while its sheet is open (Sol review,
              PR #702): unmounted, Enter → Escape left the focus on <body>; mounted, the sheet hands
              it back here. */}
          {canEdit && !empty && (
            <button type="button" className="head-tile" data-fold={2} onClick={() => setComposer({})}
              title={M.customMaterial} aria-label={M.customMaterial}>
              <Icon id="plus" /><span className="fold-long">{M.customMaterial}</span>
              <span className="fold-short">{M.customMaterialWord}</span>
            </button>
          )}
        </div>
      </header>

      {hasSearch && !searchInHead && <div className={cx(c.controls, s.searchLine)} data-search-line>{searchLine}</div>}
      {/* WHAT narrows the list, and the way back (button sweep HEADS.3, 17.11.2026): «In
          Verwendung», or the categories – they do not combine, the source view has no categories.
          The count only for the categories and while nothing is typed: the source view is grouped
          by Fahrzeug, so its rows are not the catalogue's. */}
      {!empty && (view === 'source' ? lines > 0 : categoryOn) && (
        <FilterStrip className={cx(c.strip, s.filterStrip)} what={view === 'source' ? M.viewBySource : categoryOn}
          count={view === 'source' || q.trim() ? undefined
            : { n: groups.reduce((k, g) => k + g.rows.length, 0), m: allGroups.reduce((k, g) => k + g.rows.length, 0) }}
          onClear={() => { setView('list'); setCategorySel(new Set()) }} />
      )}

      {showRecs && (
        <div className={s.recStrip} role="status">
          <span className={s.recText}>
            {fillTemplate(M.lageStrip, {
              list: recommended.map((r) => (r.missing > 1 ? `${r.missing}× ${r.item.label}` : r.item.label)).join(' · '),
            })}
          </span>
          <Button variant="primary" className={s.recTake} onClick={recAmbiguous ? () => setPicking(true) : takeRecommended}>
            {recAmbiguous ? M.lageStripCapture : M.lageStripTake}
          </Button>
          <IconButton label={M.lageStripHide} className={s.recHide} onClick={() => setRecHiddenSig(recSig)}>
            <Icon id="close" />
          </IconButton>
        </div>
      )}

      {composer && canEdit && (
        <MittelComposer
          M={M} catalogue={catalogue} sources={sources} units={units} entries={entries} categorised={categorised}
          seed={composer.seed} seedSource={composer.source}
          onCancel={() => setComposer(null)}
          onSubmit={(d) => { onSave(d); setComposer(null) }}
        />
      )}

      {empty && !needle ? (
        canEdit ? (
          // the taught action right where the teaching text is (recognition over recall)
          <EmptyState className="empty-fill" icon="box" title={M.emptyTitle} sub={M.emptyHint}
            action={
              <button type="button" className="ip-btn primary" onClick={() => setComposer({})}>
                <Icon id="plus" /><span>{M.add}</span>
              </button>
            } />
        ) : (
          <EmptyState className="empty-fill" icon="box" title={M.emptyReadonly} />
        )
      ) : !(sourceView ? bySourceShown : groups).length ? (
        <div className={cx(s.noHits, toolRows && s.toolsOnly)}>
          {toolRows ?? <div className="no-hits">{fillTemplate(appConfig.copy.noHits, { q: q.trim() })}</div>}
          {createRow}
        </div>
      ) : sourceView ? (
        <div className={s.list}>
          <GroupColumns groups={[...bySourceShown.map((g) => ({ key: g.sourceKey, rows: g.items.length, node: (
            <section key={g.sourceKey} className={s.group}>
              <h3 className={cx(s.groupHead, !g.hasSource && s.muted)}>{g.sourceLabel}</h3>
              {g.items.map((c) => {
                const avail = availableFor(catalogue, c.materialId, c.sourceId)
                const over = avail !== undefined && c.menge > avail
                return (
                  <div key={c.key} className={s.row}>
                    <div className={s.rowMain}>
                      <span className={s.rowLabel}>{c.label}</span>
                      {/* ⚠️ Same row shape as «Alle», in the same order: Bestand as dots BEFORE
                          the ±stepper, so the counting buttons sit on one right edge whichever
                          view is open. «In Verwendung» used to write the stock as a «/ 4» chip
                          AFTER the stepper — a different notation for the same fact, and it
                          pushed every ± one chip-width off the alignment of the other view. */}
                      {avail !== undefined && <StockLeft remaining={avail - c.menge} total={avail} />}
                      {/* the remark: what a number alone can never say — «an Werkhof übergeben»,
                          «Flasche defekt». It rides beside the count, not out at the row's edge. */}
                      {noteField({ materialId: c.materialId, label: c.label, unit: c.unit, sourceId: c.sourceId, sourceLabel: c.sourceLabel }, c.menge, c.label, !c.materialId)}
                      {/* qty and unit read as one value («3 Stk») — unit trails the number */}
                      {canEdit ? (
                        <div className={s.rowEdit}>
                          <Stepper value={c.menge} min={0} max={9999} over={over} ariaLabel={`${c.label} ${unitLabel(c.unit)}`} onChange={(v) => editRow(c, v)} />
                          <span className={s.rowUnit}>{unitLabel(c.unit)}</span>
                        </div>
                      ) : (
                        <>
                          <span className={cx(s.rowQty, over && s.over)}>{c.menge}</span>
                          <span className={s.rowUnit}>{unitLabel(c.unit)}</span>
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
            </section>
          ) })), ...toolGroup]} />
          {createRow}
        </div>
      ) : (
        // the unified stepper list — catalogue by category, then the free-typed «Weitere»
        <div className={s.list}>
          <GroupColumns groups={[...groups.map((g) => ({ key: g.category, rows: g.rows.length, node: (
            <section key={g.category} className={s.group}>
              <h3 className={cx(s.groupHead, g.custom && s.muted)}>{g.category}</h3>
              {g.rows.map((row) => {
                const multi = row.cells.length > 1
                if (!multi) {
                  const cell = row.cells[0]
                  const over = row.totalStock != null && cell.used > row.totalStock
                  // A catalogue row standing at 0 says one thing — «da, nicht gebraucht»
                  // — and spent a whole ±stepper (plus, on a phone, a second wrapped line) saying
                  // it. Compact: Bezeichnung + Restbestand + one «+». A hand-added line is never
                  // compact: its pencil at 0 is the ONLY way back to its Bezeichnung, Einheit,
                  // Bestand and to removing it, and the compact row carries no pencil.
                  const compact = canEdit && !row.custom && cell.used === 0 && !touched.has(row.key)
                  return (
                    <div key={row.key} className={cx(s.row, compact && s.rowCompact)}>
                      <div className={s.rowMain}>
                        {/* the vehicle it was booked from, beside the name (UX pick B2·31) – the
                            row said «1 Stk» and nothing about the TLF the card had named */}
                        <span className={s.rowLabel}>
                          {row.label}
                          {cell.used > 0 && cell.sourceLabel && <span className={s.srcTag}>{cell.sourceLabel}</span>}
                        </span>
                        {/* remaining-stock indicator sits BEFORE the ±stepper so the counting
                            buttons line up on a consistent right edge across rows */}
                        {row.totalStock != null && <StockLeft remaining={row.totalStock - row.totalUsed} total={row.totalStock} />}
                        {compact ? (
                          // ONE tap, not two: it books the 1 and opens the row's full form in the
                          // same beat, so «noch eine» lands on the ±stepper that is already there.
                          <IconButton
                            variant="secondary" className={s.addOne} label={fillTemplate(M.addOne, { label: row.label })}
                            onClick={() => { mark(row.key, 1); saveCell(row, cell, 1) }}
                          ><Icon id="plus" /></IconButton>
                        ) : (
                          <>
                            {/* the remark pencil travels WITH the count, not at the row's far edge —
                                it annotates the number, and the eye is already there after a ±tap.
                                Saved as its own append-only event (lib/useMittelActions · saveMittel). */}
                            {/* a hand-added line keeps its pencil at 0 — that dialog is the only way
                                back to its name, unit, Bestand and to removing it on purpose */}
                            {(cell.used > 0 || row.custom) && noteField(
                              { materialId: row.materialId, label: row.label, unit: row.unit, sourceId: cell.sourceId, sourceLabel: cell.sourceLabel },
                              cell.used, row.label, row.custom,
                            )}
                            {canEdit ? (
                              <div className={s.rowEdit}>
                                <Stepper value={cell.used} min={0} max={9999} over={over} ariaLabel={`${row.label} ${unitLabel(row.unit)}`} onChange={(v) => { mark(row.key, v); saveCell(row, cell, v) }} />
                                <span className={s.rowUnit}>{unitLabel(row.unit)}</span>
                              </div>
                            ) : (
                              <>
                                <span className={cx(s.rowQty, over && s.over)}>{cell.used}</span>
                                <span className={s.rowUnit}>{unitLabel(row.unit)}</span>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )
                }
                const open = expanded.has(row.key)
                // the same compact idle row on the COLLAPSED parent: it already shows no stepper,
                // so what it drops here is the bare «0 Stk» and what it gains is the one tap.
                const compact = canEdit && !open && row.totalUsed === 0 && !touched.has(row.key)
                // Which Quelle would that tap book from? An untouched row's cells ARE the item's
                // stock config, biggest first (lib/mittel · mittelListGroups sorts them so), which
                // makes this the same answer as defaultSourceFor/stockedSourcesFor without a
                // catalogue lookup per row. Exactly one Fahrzeug carries it ⇒ no question to ask;
                // none or several ⇒ the tap must not guess, so it opens the sources instead.
                const stocked = row.cells.filter((c) => (c.stock ?? 0) > 0)
                const addTo = stocked.length === 1 ? stocked[0] : undefined
                const addLabel = fillTemplate(addTo ? M.addOne : M.addPickSource, { label: row.label })
                return (
                  <div key={row.key} ref={(el) => { rowRefs.current[row.key] = el }} className={cx(s.row, s.rowMulti)}>
                    {/* the head line is the expand toggle PLUS, while compact, the «+» beside it —
                        a button cannot live inside a button, so the two are siblings in a row */}
                    <div className={s.rowMultiHead}>
                      <button type="button" className={s.rowExpand} aria-expanded={open} onClick={() => toggleExpand(row.key)}>
                        <Icon id="chevron-down" className="chev" />
                        <span className={s.rowLabel}>{row.label}</span>
                        {/* stock indicator before the count, matching the single rows */}
                        {row.totalStock != null && <StockLeft remaining={row.totalStock - row.totalUsed} total={row.totalStock} />}
                        {!compact && <>
                          {/* #8: allow over-use but flag it — count turns red past the available stock */}
                          <span className={cx(s.rowQty, row.totalStock != null && row.totalUsed > row.totalStock && s.over)}>{row.totalUsed}</span>
                          <span className={s.rowUnit}>{unitLabel(row.unit)}</span>
                        </>}
                      </button>
                      {compact && (
                        <IconButton
                          variant="secondary" className={s.addOne} label={addLabel}
                          onClick={() => {
                            if (!addTo) { toggleExpand(row.key); return }
                            mark(row.key, 1)
                            saveCell(row, addTo, 1)
                          }}
                        ><Icon id="plus" /></IconButton>
                      )}
                    </div>
                    {open && row.cells.map((cell) => {
                          const cellOver = cell.stock != null && cell.used > cell.stock
                          return (
                        <div key={cell.sourceId ?? cell.sourceLabel ?? ''} className={s.subRow}>
                          <div className={s.rowMain}>
                            <span className={s.subLabel}>{cell.sourceLabel ?? M.noSource}</span>
                            {cell.stock != null && <StockLeft remaining={cell.stock - cell.used} total={cell.stock} />}
                            {cell.used > 0 && noteField(
                              { materialId: row.materialId, label: row.label, unit: row.unit, sourceId: cell.sourceId, sourceLabel: cell.sourceLabel },
                              cell.used, `${row.label} · ${cell.sourceLabel ?? M.noSource}`,
                            )}
                            {/* the unit trails the sub-row's count exactly as it does on a single
                                row — without it the sub-rows ended on a right edge 28px further
                                out than every other row, which moved the stock dots with it */}
                            {canEdit ? (
                              <div className={s.rowEdit}>
                                {/* a sub-row's write is marked with the ROW's new total, not the
                                    cell's: what folds the head back up is every Quelle at 0 */}
                                <Stepper value={cell.used} min={0} max={9999} over={cellOver} ariaLabel={`${row.label} · ${cell.sourceLabel ?? M.noSource}`} onChange={(v) => { mark(row.key, row.totalUsed - cell.used + v); saveCell(row, cell, v) }} />
                                <span className={s.rowUnit}>{unitLabel(row.unit)}</span>
                              </div>
                            ) : (
                              <>
                                <span className={cx(s.rowQty, cellOver && s.over)}>{cell.used}</span>
                                <span className={s.rowUnit}>{unitLabel(row.unit)}</span>
                              </>
                            )}
                          </div>
                            </div>
                      )
                    })}
                  </div>
                )
              })}
            </section>
          ) })), ...toolGroup]} />
          {createRow}
        </div>
      )}
      </div>

      {picking && (
        <MittelPickSheet
          M={M} recommendations={recommended} sources={sources} catalogue={catalogue} entries={entries}
          onCancel={() => setPicking(false)}
          onConfirm={(picks) => { for (const p of picks) book(p.item, p.sourceId, p.missing); setPicking(false) }}
        />
      )}

      {noteFor && (
        <MittelLineDialog
          M={M} target={noteFor} sources={sources} units={units} linkFacts={linkFacts}
          onClose={() => setNoteFor(null)}
          onSave={(next) => { applyEdit(noteFor, next); setNoteFor(null) }}
          onDelete={() => { deleteLine(noteFor.probe, noteFor.menge); setNoteFor(null) }}
        />
      )}
    </>
  )
}

/** The «Gesetzt, aber nicht erfasst» picker sheet — opened by the strip's «Erfassen …» whenever
 *  ANY recommendation is ambiguous (several candidate materials for one symbol — a Lüfter can be
 *  the Elektrolüfter, the Hochleistungslüfter or the Exhauster — and/or several stocked sources).
 *  One group per open symbol: big radio rows carrying Typ + Quelle + Restbestand. The unambiguous
 *  rest stands pre-ticked below — a glance, not a decision. The footer counts the open questions
 *  and books everything in one go through the same write path as the one-tap «Übernehmen»
 *  (MittelView · book), just with the chosen targets instead of defaultSourceFor. */
function MittelPickSheet({ M, recommendations, sources, catalogue, entries, onCancel, onConfirm }: {
  M: typeof appConfig.copy.mittel
  recommendations: MittelRecommendation[]
  sources: DeploymentMittelSource[]
  catalogue: DeploymentMittelItem[]
  entries: MittelEntry[]
  onCancel: () => void
  onConfirm: (picks: { item: DeploymentMittelItem; sourceId?: string; missing: number }[]) => void
}) {
  const srcLabel = (id: string | undefined) => sources.find((x) => x.id === id)?.label
  // one radio option = one way to book a symbol: a candidate material AT one stocked source.
  // A candidate stocked nowhere still books — just without a Quelle, like the one-tap would.
  const optionsFor = (r: MittelRecommendation) => r.candidates.flatMap((c) =>
    (c.sources.length ? c.sources : [undefined]).map((sourceId) => ({
      item: c.item, sourceId, key: `${c.item.id}|${sourceId ?? ''}`,
    })))
  /** what «noch N» would still stand at this source if the option is picked from it: configured
   *  stock minus what the sheet already carries on that exact line (display-only arithmetic,
   *  the same as the list's StockLeft) */
  const remainingFor = (item: DeploymentMittelItem, sourceId: string | undefined) => {
    const avail = availableFor(catalogue, item.id, sourceId)
    if (avail === undefined) return undefined
    const unit = item.unit || appConfig.mittel.defaultUnit
    const used = currentMengeFor(entries, { materialId: item.id, label: item.label, unit, sourceId, sourceLabel: srcLabel(sourceId) })
    return Math.max(0, avail - used)
  }
  const ambiguous = recommendations.filter((r) => r.ambiguous)
  const settled = recommendations.filter((r) => !r.ambiguous)
  // the picked option per ambiguous recommendation (keyed by its lead item), starting EMPTY —
  // the strip could not answer these questions, so the sheet must not pre-answer them either
  const [picked, setPicked] = useState<Record<string, string>>({})
  const openCount = ambiguous.filter((r) => !picked[r.item.id]).length
  const confirm = () => {
    onConfirm(recommendations.map((r) => {
      const opt = r.ambiguous ? optionsFor(r).find((o) => o.key === picked[r.item.id]) : undefined
      return opt
        ? { item: opt.item, sourceId: opt.sourceId, missing: r.missing }
        : { item: r.item, sourceId: defaultSourceFor(r.item), missing: r.missing }
    }))
  }
  // group heading = the strip's wording for the same fact («2× Lüfter» when two are missing)
  const groupLabel = (r: MittelRecommendation) => (r.missing > 1 ? `${r.missing}× ${r.item.label}` : r.item.label)
  const missingTotal = recommendations.reduce((sum, r) => sum + r.missing, 0)
  return (
    <Sheet open fit title={M.lagePickTitle} onClose={onCancel}
      footer={<>
        <button type="button" className="ip-btn" onClick={onCancel}>{M.cancel}</button>
        {/* the counting footer: while questions are open it SAYS so instead of greying out
            mutely; answered, it counts what one tap will book (3am tenet — no surprises) */}
        <button type="button" className="ip-btn primary" disabled={openCount > 0} onClick={confirm}>
          {openCount > 0
            ? (openCount === 1 ? M.lagePickOpenOne : fillTemplate(M.lagePickOpen, { n: openCount }))
            : (recommendations.length === 1 ? M.lagePickConfirmOne : fillTemplate(M.lagePickConfirm, { n: recommendations.length }))}
        </button>
      </>}
    >
      <p className={s.pickSub}>{missingTotal === 1 ? M.lagePickSubOne : fillTemplate(M.lagePickSub, { n: missingTotal })}</p>
      {ambiguous.map((r) => (
        <div key={r.item.id} className={s.pickGroup} role="radiogroup" aria-label={groupLabel(r)}>
          <h3 className={s.pickGroupHead}>
            {groupLabel(r)}
            {/* several candidates → the question is «which one»; one candidate on several
                sources → the question is only «from where» */}
            <small>{r.candidates.length > 1 ? M.lagePickGroupHint : `${M.lagePickGroupHint} · ${M.lagePickGroupSourceHint}`}</small>
          </h3>
          {optionsFor(r).map((o) => {
            const on = picked[r.item.id] === o.key
            const remaining = remainingFor(o.item, o.sourceId)
            return (
              <button
                key={o.key} type="button" role="radio" aria-checked={on}
                className={cx(s.pickOpt, on && s.pickOptOn)}
                onClick={() => setPicked((cur) => ({ ...cur, [r.item.id]: o.key }))}
              >
                <span className={s.pickRadio} aria-hidden />
                <span className={s.pickTxt}><b>{o.item.label}</b><small>{srcLabel(o.sourceId) ?? M.noSource}</small></span>
                {remaining !== undefined && <span className={s.pickStk}>{fillTemplate(M.noch, { n: remaining })}</span>}
              </button>
            )
          })}
        </div>
      ))}
      {settled.length > 0 && (
        <div className={s.pickGroup}>
          <h3 className={s.pickGroupHead}>{M.lagePickUnambiguous} <small>{M.lagePickUnambiguousSub}</small></h3>
          {settled.map((r) => (
            <div key={r.item.id} className={cx(s.pickOpt, s.pickFixed)}>
              <span className={s.pickTick} aria-hidden><Icon id="check" /></span>
              <span className={s.pickTxt}><b>{r.item.label}</b><small>{srcLabel(defaultSourceFor(r.item)) ?? M.noSource}</small></span>
              <span className={s.pickStk}>{r.missing} {unitLabel(r.item.unit || appConfig.mittel.defaultUnit)}</span>
            </div>
          ))}
        </div>
      )}
    </Sheet>
  )
}

/** The pencil dialog. On a catalogue row it is what it always was — a remark with room to write
 *  it («an Werkhof übergeben», «Flasche defekt»). On a hand-added line it is also the ONLY place
 *  that line can still be corrected: it was typed once in the composer and then frozen, so a
 *  typo, a wrong Einheit or a forgotten Quelle meant recording the whole thing a second time.
 *  Bestand is here too, because a free-typed material has nowhere else to say how many there
 *  were — without it «noch N» can never appear on a «Weitere» row.
 *
 *  Under the remark stand the station's own links for material (config `report.links`, `place:
 *  'material'`) – the «Schadensmeldung» that goes to the Feldweibel. None configured, none drawn. */
function MittelLineDialog({ M, target, sources, units, linkFacts, onClose, onSave, onDelete }: {
  M: typeof appConfig.copy.mittel
  target: EditTarget
  sources: DeploymentMittelSource[]
  units: string[]
  linkFacts?: ReportLinkFacts
  onClose: () => void
  onSave: (next: { label: string; unit: string; sourceLabel?: string; stock: number | null; note: string }) => void
  onDelete: () => void
}) {
  const [label, setLabel] = useState(target.probe.label)
  const [unit, setUnit] = useState(target.probe.unit)
  const [sourceLabel, setSourceLabel] = useState(target.probe.sourceLabel ?? '')
  // null, not 0 — «kein Bestand erfasst» and «Bestand 0» are different statements
  const [stock, setStock] = useState<number | null>(target.stock ?? null)
  const [note, setNote] = useState(target.note)

  const valid = !target.custom || (!!label.trim() && !!unit.trim())
  const labelRef = useRef<HTMLLabelElement>(null)
  const unitRef = useRef<HTMLDivElement>(null)
  // a blocked Speichern points at what it waits for (lib/pointAtField) instead of going grey
  const submit = () => {
    if (valid) { onSave({ label, unit, sourceLabel, stock, note }); return }
    const field = !label.trim() ? labelRef.current : unitRef.current
    pointAtField(field, { focus: field?.querySelector<HTMLElement>('input, button') })
  }
  // Any close but «Abbrechen» – ✕, the swipe, a tap beside it, Esc, the back – SAVES a change
  // (owner, 17.11.2026 – duck sweep CONT.3); one that cannot be saved (an emptied Material or
  // Einheit) leaves the line as it was rather than holding the dialog shut
  const changed = label !== target.probe.label || unit !== target.probe.unit
    || sourceLabel !== (target.probe.sourceLabel ?? '') || stock !== (target.stock ?? null) || note !== target.note
  const dismiss = () => { if (changed && valid) onSave({ label, unit, sourceLabel, stock, note }); else onClose() }

  return (
    // the standard sheet chrome (.ip-head/.ip-body/.ip-actions each bring their own gutter) —
    // a hand-rolled padding on the popup stacked on top of theirs and the title sat further
    // in than the field under it. `mp-backdrop` because this opens OVER the Mittel sheet.
    <Overlay
      open onClose={dismiss} backdropClassName="mp-backdrop"
      className="ip-sheet ip-fit ui-dialog mv-note-dialog" ariaLabel={target.custom ? M.editLabel : M.noteLabel} grab
    >
      <div className="ip-head"><h2>{target.label}</h2>
        <button className="ip-x" onClick={dismiss} aria-label={appConfig.copy.closeDialog}><Icon id="close" /></button>
      </div>
      <div className="ip-body">
        {target.custom && (
          <>
            <label ref={labelRef} className="ip-field">
              <span>{M.materialLabel}</span>
              <input className="ip-input" autoFocus onFocus={caretToEnd} value={label} maxLength={80} onChange={(e) => setLabel(stripUnprintable(e.target.value))} />
            </label>
            <div className={s.dialogRow}>
              <div ref={unitRef} className="ip-field">
                <span>{M.unitLabel}</span>
                {/* the picker SHOWS «L» (unitLabel) but stores the catalogue's «l»: a picked «L» saved as-is
                    would be a different unit to mittelKey and split the line in two */}
                <Combo value={unitLabel(unit)} options={units.map(unitLabel)} placeholder={M.unitPlaceholder} searchPlaceholder={M.unitSearchPlaceholder} allowCustom clearable={false} onChange={(v) => setUnit(v.trim() === 'L' ? 'l' : v)} />
              </div>
              {/* the shared Stepper, as «Menge» beside it in the list (UX sweep F3): one number
                  control per feature, not an OS spinner here and hold-to-repeat there. Optional:
                  «–» until set, the first + lands on 1, its ✕ back to «kein Bestand erfasst».
                  A <div>, not a <label>: a label around three buttons hands a tap on the caption
                  to the «−». */}
              <div className="ip-field">
                <span>{M.stockLabel}</span>
                <Stepper value={stock} min={0} max={9999} seed={1} ariaLabel={M.stockLabel}
                  onChange={setStock} onClear={() => setStock(null)} canClear={stock != null} />
              </div>
            </div>
            <div className="ip-field">
              <span>{M.sourceLabel}</span>
              <Combo
                value={sourceLabel} options={sources.map((x) => x.label)} placeholder={M.sourcePlaceholder}
                searchPlaceholder={M.sourceSearchPlaceholder}
                allowCustom onChange={setSourceLabel}
              />
            </div>
          </>
        )}
        <label className="ip-field">
          <span>{M.noteLabel}</span>
          <textarea
            className="ip-textarea" autoFocus={!target.custom} onFocus={caretToEnd} value={note} placeholder={M.notePlaceholder}
            // the Rapport joins every source line's remark into one cell, so keep each short —
            // an over-long cell cannot be split across pages and used to fail the whole compose
            maxLength={240}
            onChange={(e) => setNote(stripUnprintable(e.target.value))}
          />
        </label>
        {reportLinks('material').map((link) => (
          <div key={link.id} className="ip-field">
            <a className="ip-btn block" target="_blank" rel="noopener noreferrer"
              href={resolveLinkUrl(link.url, linkTokenValues({ ...linkFacts, wehr: deploymentName() }))}>
              <Icon id="external" /> {link.title}
            </a>
            {link.note?.trim() && <p className="ip-hint">{link.note.trim()}</p>}
          </div>
        ))}
      </div>
      <SheetFoot className="ip-actions">
        {/* destructive action to the left, away from Speichern (the one footer rule, 13-incident ·
            `.ui-sheet-foot > .danger`) — and only where there is something the operator actually
            put there by hand */}
        {target.custom && (
          <button type="button" className="ip-btn danger" onClick={onDelete}>
            <Icon id="trash" /> {M.deleteLine}
          </button>
        )}
        <button type="button" className="ip-btn" onClick={onClose}>{M.cancel}</button>
        <button type="button" className="ip-btn primary" aria-disabled={!valid} onClick={submit}>{M.save}</button>
      </SheetFoot>
    </Overlay>
  )
}

// The composer: free-typed entries (or a catalogue material with special unit/source) — the
// catalogue itself edits inline via the list steppers, so this is the «Anderes Mittel» path.
/** The composer's kept draft. ✕, the swipe, a tap beside it, Esc and the back keep it – the
 *  next «erfassen» gives it back; «Abbrechen» is the deliberate discard and drops it (owner,
 *  17.11.2026 – «Abbrechen» means discard everywhere, as in the Einsatz wizard and the Trupp form;
 *  it used to keep the draft here too). */
const DRAFT_KEY = 'mittel:composer'
const EMPTY_DRAFT = {
  label: '', materialId: undefined as string | undefined, unit: '',
  sourceId: undefined as string | undefined, sourceLabel: undefined as string | undefined, menge: null as number | null,
}

function MittelComposer({ M, catalogue, sources, units, entries, categorised, seed, seedSource, onCancel, onSubmit }: {
  M: typeof appConfig.copy.mittel
  catalogue: DeploymentMittelItem[]
  sources: DeploymentMittelSource[]
  units: string[]
  entries: MittelEntry[]
  categorised: boolean
  /** the search query this was opened FROM (MittelView · createRow) — it becomes the
   *  Bezeichnung, resolved against the catalogue exactly as picking it would have been.
   *  It outranks a kept draft: the operator has just said what they are recording. */
  seed?: string
  /** …and the vehicle it lies on, when it came from the vehicles' tool lists */
  seedSource?: string
  onCancel: () => void
  onSubmit: (d: MittelDraft) => void
}) {
  // ⚠️ The half-filled entry survives this component being UNMOUNTED — which is what happens the
  // moment somebody hops to the Verlauf mid-typing (see lib/draftKeep). Seeded from the keeper,
  // written back on every change; dropped once the Mittel is actually recorded.
  const kept = readDraft(DRAFT_KEY, EMPTY_DRAFT)
  const seeded = seed?.trim()
  const seedItem = seeded ? catalogue.find((x) => x.label === seeded) : undefined
  const [label, setLabel] = useState(seeded || kept.label)
  const [materialId, setMaterialId] = useState<string | undefined>(seeded ? seedItem?.id : kept.materialId)
  // same fallback chain as `pickMaterial` below, so a seeded name and a picked one land on the
  // same Einheit — the catalogue's, else whatever the draft carried, else the first configured
  const [unit, setUnit] = useState(unitLabel(seeded ? (seedItem?.unit || kept.unit || units[0] || appConfig.mittel.defaultUnit) : kept.unit))
  const [sourceId, setSourceId] = useState<string | undefined>(seedSource ? sources.find((x) => x.label === seedSource)?.id : kept.sourceId)
  const [sourceLabel, setSourceLabel] = useState<string | undefined>(seedSource ?? kept.sourceLabel)
  // the amount set here; null = untouched, and then the field shows what is recorded for this
  // material, also when another device records some. Another material, unit or source ends it; the
  // same one picked again does not.
  const [typedMenge, setTypedMenge] = useState(seeded ? null : kept.menge)
  const menge = typedMenge ?? (currentMengeFor(entries, { materialId, label, unit, sourceId, sourceLabel }) || 1)
  useEffect(() => {
    keepDraft(DRAFT_KEY, { label, materialId, unit, sourceId, sourceLabel, menge: typedMenge })
  }, [label, materialId, unit, sourceId, sourceLabel, typedMenge])

  const pickMaterial = (val: string) => {
    const item = catalogue.find((c) => c.label === val)
    const nextUnit = unitLabel(item?.unit || unit || units[0] || appConfig.mittel.defaultUnit)
    if (val !== label || item?.id !== materialId || nextUnit !== unitLabel(unit)) setTypedMenge(null)
    setMaterialId(item?.id)
    setLabel(val)
    setUnit(nextUnit)
  }
  const pickSource = (val: string) => {
    if (val !== (sourceLabel ?? '')) setTypedMenge(null)
    if (!val) { setSourceId(undefined); setSourceLabel(undefined); return }
    const item = sources.find((x) => x.label === val)
    setSourceId(item?.id)
    setSourceLabel(val)
  }

  // seed the quantity from the existing running total when this exact material+unit+source is
  // already recorded, so re-adding a line shows/adjusts its total; otherwise default to 1.
  const matGroups = useMemo(
    () => categorised ? groupCatalogue(catalogue, M.categoryOther).map((g) => ({ label: g.category, options: g.items.map((i) => i.label) })) : undefined,
    [catalogue, categorised, M.categoryOther],
  )

  const valid = !!label.trim() && !!unit.trim() && menge >= 1
  const materialRef = useRef<HTMLDivElement>(null)
  const unitRef = useRef<HTMLDivElement>(null)
  const submit = () => {
    // blocked: ring the empty field and focus its picker (lib/pointAtField) — the Menge cannot
    // fall below 1, so it is always one of these two
    if (!valid) {
      const field = !label.trim() ? materialRef.current : unitRef.current
      pointAtField(field, { focus: field?.querySelector<HTMLElement>('input, button') })
      return
    }
    onSubmit({ materialId, label: label.trim(), unit: unit.trim(), sourceId, sourceLabel, menge })
    clearDraft(DRAFT_KEY) // recorded — the next «erfassen» starts empty
  }

  return (
    /* A MODAL, like every other «… erfassen» in the app. It was an inline band under the header —
       and a band is genuinely better at keeping the list you are adding to visible — but one
       «erfassen» that behaves differently from the others is worse than either pattern applied
       everywhere, and the two forms that could not be bands (Trupp anlegen is seven fields, the
       Gast needs its explanatory line) settled which way «everywhere» had to go. The draft still
       survives leaving the surface, so the one thing the band was protecting is kept. */
    <Sheet open fit title={M.composerTitle} onClose={onCancel} ariaLabel={M.composerTitle}
      footer={<>
        <button type="button" className="ip-btn" onClick={() => { clearDraft(DRAFT_KEY); onCancel() }}>{M.cancel}</button>
        <button type="button" className="ip-btn primary" aria-disabled={!valid} onClick={submit}>{M.save}</button>
      </>}
    >
      <div className={s.composerFields}>
        <div ref={materialRef} className={s.field}>
          <label className="field-label">{M.materialLabel}</label>
          {/* clearable: this is the «Anderes Mittel» path, so the value here is often a name
              somebody typed and then wants to type differently. Clearing it used to mean
              reopening the picker and hunting for the free-type row again. */}
          <Combo value={label} options={catalogue.map((c) => c.label)} groups={matGroups} placeholder={M.materialPlaceholder}
            searchPlaceholder={M.materialSearchPlaceholder}
            allowCustom onChange={pickMaterial} />
        </div>
        <div ref={unitRef} className={cx(s.field, s.fieldNarrow)}>
          <label className="field-label">{M.unitLabel}</label>
          {/* the picker SHOWS «L» (unitLabel) but stores the catalogue's «l»: a picked «L» saved as-is
                    would be a different unit to mittelKey and split the line in two */}
                <Combo value={unitLabel(unit)} options={units.map(unitLabel)} placeholder={M.unitPlaceholder} searchPlaceholder={M.unitSearchPlaceholder} allowCustom clearable={false} onChange={(v) => { if (unitLabel(v) !== unitLabel(unit)) setTypedMenge(null); setUnit(v.trim() === 'L' ? 'l' : v) }} />
        </div>
        {/* shown even where the station configured NO sources: with the free-text escape there
            is still something to pick, and «woher kam das» is worth recording either way */}
        <div className={s.field}>
          <label className="field-label">{M.sourceLabel}</label>
          {/* free text allowed: the configured Fahrzeuge are the usual Bezugsquelle, never the
              whole set — a Nachbarwehr's TLF, the Depot, the Werkhof. `pickSource` already copes
              with a label that matches no configured source (it keeps the label and leaves
              sourceId unset), so only the escape hatch was missing. */}
          <Combo
            value={sourceLabel ?? ''} options={sources.map((x) => x.label)} placeholder={M.sourcePlaceholder}
            searchPlaceholder={M.sourceSearchPlaceholder}
            allowCustom onChange={pickSource}
          />
        </div>
        <div className={cx(s.field, s.fieldNarrow)}>
          <label className="field-label">{M.qtyLabel}</label>
          <Stepper value={menge} min={1} max={9999} ariaLabel={M.qtyLabel} onChange={setTypedMenge} />
        </div>
      </div>
    </Sheet>
  )
}
