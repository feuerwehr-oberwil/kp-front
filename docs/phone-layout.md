# Phone layout

How the app fits a phone: the two bottom bars, the page heads and the pages. Module rules live in
`lib/toolFold`, `lib/whiteboard · containFit`, `lib/useHoldEntry`, `lib/pageHeadFit`,
`lib/shifts`, `lib/journalFilter`, `components/GroupChooser`,
`components/ZeitplanView` and `lib/abschluss`. Moved here from AGENTS.md on 2026-10-08, wording
unchanged.

## The two bottom bars

- **The phone's two bottom bars hold what 360px holds without scrolling** (18.09.2026) — five wide tiles at most, never a scrolling lane whose only cue is a fade.

- *Every tile of a bar is ONE equal share* (03.10.2026, owner: «auswahl and messen is way
  bigger than ansichten»). On a folded phone bar the tool lane and the pinned footer step aside
  (`display: contents`, 15-mobile.css) so all tiles are items of the bar's own row, `flex: 1 1
  0`, on its one 2px gap — never a percentage per wrapper: the old 60/40 split assumed three
  tools, and the read-only set (Auswahl · Messen) stretched two tiles over 60%. A word longer
  than its share ends in «…» inside its tile. The compass needle turns with the finger
  (`lib/liveBearing`, like the wind arrow), not on release.
- *The compass lives in the BAR, beside Ebenen* (05.08.2026). It floated top-right on the map
  for one day (18.09.) and came back: up there its menu opened half a screen from the thumb that
  asked for it. «Mein Standort» is a row of that menu, not a tile of its own (also tried 18.09.).
- *Words under the glyphs by default* – on a phone since 29.09.2026 (owner: «at least on mobile
  default to "Wörter" so that all toolbars and views are always labelled»), on the tablet too
  since 13.11.2026 (owner pick M8 A: «by default, have it activated everywhere, so on both
  sides»). The Einstellungen «Beschriftung der Werkzeugleisten» (`lib/prefs · railLabels`) reads
  ON on every device (`railLabelsFor`); it stays a switch for those who want the map width back.
  It covers the nav bar (Karte · Pläne · Checkliste · Trupps · Einsatz) and the tool bar of the
  Karte and of every Plan, and the tool DOCK over them (a tool's options, round 15.11.2026 #2, owner
  pick 2A: every item glyph over word, the bar's 46px tiles, the row scrolling with the ✕ sticky).
  Since 27.11.2026 (owner, Üben feedback) it also covers the top bar's actions (↶ ↷ Verlauf
  Eintrag Standort) and the floating row (Gebäude-Info, Messungen, the Eintrag FAB): off, each is
  its glyph; the hazard words on the Gebäude-Info stay, and a name (the Objekt's street) is data,
  not a word, and stays. Sheets and modals keep their words. A
  hand choice is marked (`railLabelsChosen`) and always wins; a stored 'off' without the mark is
  the old default the app saved for everybody, not a choice. «Gerät auf Standard zurücksetzen»
  clears the mark, so it lands on the words.
- *«Einpassen» on a Plan is the bar's tile*; the top bar's twin (`TopBar · mapNav`) survives only
  where there is no bar at all (viewer-only Modul, Gebäude pick surface, replay — 20.09.2026).

- *Centred cards and questions stand on the bars' edge*: the login card, every question and every small
  centred card are `--phone-card` wide (01-tokens), one `--float-gap` from the edge. Bottom sheets keep
  the full width.
- *The tool stack keeps ONE gap* (sweep 30.10.2026 #7, owner's iPhone with Linie armed: «the
  unequal spacing between the toolrail, tool specific rail, "linie" info, and info» – it was 6, 6,
  8 and 16px): nav bar → tool bar → a tool's dock (led by the armed tool's name) → Messen's
  readout → the message lane, each `--float-gap` (8px) above the one below (15-mobile · `--tools-bottom`,
  `--dock-bottom`). The floating row keeps the same 8px from the bars, from each other and from the
  edge. The other bars over the nav bar (`.rp-tabs`, the page in `Surface.module.css`) still
  keep their 6px channel (`--rail-h + 14px`).
- *Messen's readout is a bar when folded* (round 16.11.2026 #8, owner: «match the other toolbars
  when collapsed»): `--rail-h` tall, the 44px readout row 7px from its edges (it was 78px), in
  the bars' corner `--r-bar`; its 16px inline pad puts «Distanz» on the dock's word column. Open
  (Höhenprofil, Wassertransport) it ends one `--float-gap` under the top bar (`--under-bar`), lies
  over the wind chip like the Gebäude card (`--z-map-card`) and scrolls inside itself – it grew up
  behind the Einsatz header. Its foot is `--mp-bottom` (MeasurePanel.module), which the Karte
  sets one bar lower, so the cap follows the foot. It never scrolls sideways, and a chart's
  read-out tag slides by its own width to stay inside the plot (round 18.11.2026 #3: a tag at the
  chart's right end ran past the phone's panel and the Wassertransport scrolled 80px left).
- *While a tool is out the message lane is measured* (`lib/floatRow · stackLane` → `--msg-lane-bottom`
  written inline on each piece in the lane, `data-msg-lane` – never on `<html>`, where it restyled the
  whole page on every tool armed or put away):
  one gap above the highest piece of the stack, so a tip or the Gebäude card stands 8px over the
  dock whether the floating row sits beside it or had to rise above it. And ONE thing in
  the lane at a time: while a map tool explains itself (DockInfo · MapHelpCard) the open Gebäude
  card steps aside – hidden, not closed – and returns when the tip goes.
- *The floating row stands on the lowest FREE line, measured* (27.10.2026, owner screenshot: the
  Gebäude ⓘ a whole row above a short Mehrfach dock): `.wb-botleft` (the Karte's and the plan's)
  and the Eintrag FAB stand on the bars (`--float-floor`), each placed on its own by
  `lib/floatRow`, which lifts a piece only past a dock, the ✥ ⟳ bar or Messen's panel that overlaps
  it sideways. `--float-base` keeps the worst case (a dock as wide as the screen) until measured.
  It places at mount, then at most once a frame, and only for DOM that can move a row: a piece,
  an obstacle, the Meldeleiste, or a subject of a `:has()` rule that moves one (`floatRow ·
  MOVED_BY` – a new such rule names its subject there), and when the Meldeleiste changes size
  with no DOM change (its cap moves with the lane, Messen's panel hangs under it). Typing
  elsewhere measures nothing.
- *Every bottom row is ONE bar, and a short one shares its line* (B+, owner picks 13 + 14,
  17.11.2026): the armed tool's name is the dock's first tile, not a pill of its own, and the dock
  HUGS its tiles, centred, 4px apart. Where it leaves room – [Unfall · Mehrere · Abbrechen], Mehrfach's
  [Mehrfach · Info · Abbrechen] at 390px – the row's tiles stand left of it and the FAB right of it
  on its line: one line, one height, one baseline. A long dock (Form) – or a narrower
  phone – leaves them a line above. Measured, not a tile count (`floatRow · rowLift`).
- *ONE tool row while a line or an area is drawn* (15-mobile · «ONE tool row»): the options of Linie and
  Fläche stand in the tool bar's place, upright and sideways, on the Karte and on a Plan, so the map
  keeps a row more and the line's tip stays visible. «Fertig» joins the row once there is something to
  keep, «Abbrechen» stays at its end, and a Freihand line is finished when the finger lifts. The tool
  bar is back with either. Six tiles fit from 360px. Every other tool keeps its dock over the tool bar,
  and the tablet keeps its column.
- *ONE height on the bottom line* (owner pick 21, 17.11.2026): every floating piece is the bars'
  `--rail-h` tall, beside a bar or on a line of its own (01-tokens · `--line-h`, set to `--rail-h`
  in 15-mobile) – the tiles, the FAB, «Zurück zum Rapport», the Karte's squares. B+ gave them the
  bar's height only beside a bar (52 elsewhere), so a tile grew when a symbol was armed. The
  Karte's squares stand one `--float-gap` over the bar like every piece (they stood 16px). The FAB no longer yields to a dock (it
  did from 08.2026, when the full-width dock owned its corner); a georef dock and a detail sheet
  still take its place.
- *The Eintrag FAB is on every page, the Trupps board too* (27.10.2026, owner): the board
  runs to the phone edge like every page and its LIST ends above the FAB (28.10.2026, owner: the
  card may wrap around it) – the shared `--fab-safe` foot on `.body`, plus the opened card's
  `data-az-fab-foot` guard on its foot row (Atemschutz.module). The rows' name/clock line keeps no
  reserve (owner pick A4/C10, 05.11.2026): clock and chevron sit at the row's right edge and the
  FAB floats over whichever row rests under it. A RUNNING recording never yields — not to a panel or a detail sheet
  (it rides on the sheet's top edge). Only «Karte verknüpfen» still hides it.
- *While ✥ / ⟳ is armed the tool bar and the chip row step aside* (round 14.11.2026 #7, owner
  screenshot: the bar over a peeked Linie sheet lay on «Auswahl» and the Gebäude chip):
  `body.sel-transforming` (lib/transformChrome) hides `.tool-rail` / `.wb-tools` / `.wb-botleft`
  by `visibility` for the mode or the grip drag, and the selection bar stands one `--float-gap`
  above the sheet – half, full or peeked (76px). With no sheet it stands in the TOOL BAR's slot
  (`--tools-bottom`, owner pick 21, 17.11.2026 – in the dock's slot it floated a bar's height over
  the empty gap the tool bar left) and IS the dock row's twin (button sweep CHROME.2): `--rail-h` tall,
  4px 8px inset, 46px tiles, the glyph 22 over its word under «Beschriftung» – one spot, one
  anatomy. The nav bar stays; the peeked sheet covers it.
  The same bars step aside for the length of ANY drag on an object's geometry – a vertex, a «+»,
  Verlängern, a Form's grip, a symbol (round 15.11.2026 #4): `body.geom-dragging`, set with the
  sheet's peek (lib/sheetPeek · `beginSheetPeek('object')`; a map pan is `'view'` and keeps them).
  The grips stay for that one – the finger is on one.
- *A selected Trupp's card and bar DOCK at the foot* (round 18.11.2026, owner pick M1 A, owner
  screenshot: beside the marker the card ran off the right edge and «Zum Trupp · Markieren · Mehr»
  hung under it while the stepped-aside bars left an empty band): the card – name, state word,
  storey, time and a ✕ – stands in the floating row's slot left of the Eintrag FAB (pick M1b: the
  FAB keeps its corner, `--dock-bottom`), the bar in the tool bar's (`--tools-bottom`), as the ✥ ⟳
  bar's twin; the tool bar and the chip row step aside for it (the ✥ ⟳ rule above, per surface).
  On the surface only the ringed name (and its storey) stays. Karte and Plan alike – both draw
  the one `components/TwinTeamPill`, which portals the two into the surface. Tablet and desktop
  dock them too (owner pick A «✥ ⟳ twin», same day): the bar in the ✥ ⟳ bar's bottom-centre slot,
  the card on top of it (09-whiteboard · `.wb-pill-dock`); nothing steps aside there. Where the
  bottom-left chips reach under the bar it moves right of them, and where the view bar leaves no
  room for that it stands above them (`lib/useBesideChips`, measured).
- *The phone's floating row is TILES* (button round 17.11.2026, owner pick 12C + follow-up: «the
  whole phone floating row = tiles»): the Plan's building / Objekt chip (street or «Gebäude», the
  facts lamp at the tile's top-right corner), the Gebäude-Info («Info», or ⚠ over the hazard words
  in the hazard tone – the shape never flips with the content), «Messungen» (the worst reading's
  pill over the word), the Eintrag FAB and the Karte's «Punkt setzen» / «Ansichten» squares are
  each a 22px glyph over an 11/700 word, the bars' `--rail-h` tall (`--line-h`, pick 21) in the
  bars' corner `--r-bar` (owner pick 20, 17.11.2026 – r12 read «too angular») (09-whiteboard · `.wb-tile`,
  15-mobile · `.fab-entry`, Karte.module · `.utilBtn`). As wide as the word up to 136px; a longer
  word ellipsises inside its tile and the button's name stays whole – except the NAME tile (the
  Objekt's or building's street and number), which is uncapped: «the street and number should be
  spelt out almost always» (round 18.11.2026 #2). The Gebäude-Info sharing its glass gives way
  first, down to its ⚠, and the street ellipsises only after that. Joined pieces keep their one
  glass (`.wb-join`). The calibration instrument («Zwei Punkte … antippen») stays a chip – a
  sentence is not a tile word. The tablet keeps its chips, word beside the glyph
  (components/BuildingFloat). It replaces 12A (14.11.: the hazard words alone as a chip, a tile
  only when quiet). EVERY plan carries the same row: the Gebäude-Info tile stands beside the Objekt
  tile on a single plan too, not only on the Gebäude stack (owner pick 18, 17.11.2026 – the 09.10.
  rule that kept it off a phone's plan protected the chip's name, which a capped tile keeps).
- *Karte & Objekte has ONE bar* (Karte · Messen · Gefahrgut · Ebenen, no tool bar and no «Pläne»
  tab — 17.10.2026; open Ebenen wears the opener's wash + blue and `aria-expanded`, the Karte
  tile stays «here» under it – CHROME.10, 17.11.2026): Messen keeps the same 8px steps, only from the nav bar (the dock where the
  tool bar would stand, `--tools-bottom`; the readout where the dock would, `--dock-bottom`), and a selected place is one slide-up sheet whose rows are the
  object's plans ([`karte-objekte.md`](karte-objekte.md) · «On a phone the panel is ONE slide-up
  sheet»).
- Tried and thrown out the same day, so nobody rebuilds them: a «Zeichnen» tile with a flyout, the
  same tile opening the GroupChooser behind a last-used first tap, and a «Karte» tile folding
  Ansichten + Ebenen. The vertical rails (tablet/desktop) are unchanged throughout.

## The top bar

- *The Einsatz pill says the street over the Einsatzuhr* (round 18.11.2026 #7, owner: «Clean up
  header main title to just address»; «Stichwort · street» 12.–18.11., where a squeezed Stichwort
  left an orphan «·» before a cut street; the street alone 07.10.–12.11.). The street is street +
  house number only, whatever shape the address came in; an Einsatz without an address shows its
  title (`lib/format · einsatzHeadName`). The name stands in the menu card. It ellipsises only
  once ↷ and the weather have yielded (`lib/useHeadFit`). The Einsatzuhr is hourglass + digits, no
  label (round 2b, 13.11.2026; the tablet bar's clock names itself on a tap, «Einsatzdauer · seit
  14:02»). An Übung adds the hatched «Ü». Tablet: the same street (no clock line), beside the
  «ÜBUNG» tag.
- *The Atemschutz chip on a phone is the leader's surname over the clock*; a long name is cut, the
  clock never. Below 360 px the glyph stands alone.
- *The Eintrag's types are letters, the chosen one its word* («I · Auftrag · S»); below 360 px a
  chosen «Sofortmassnahme» stays its letter.
- *The time of the next Rapport rides the clock line while there is room* (owner picks
  24.12.2026): a two-persons glyph and «02:30 Uhr» between the Einsatzuhr and «Nur ansehen», on a
  tablet beside the Einsatzuhr. It is the FIRST step of the bar's ladder (`lib/useHeadFit` ·
  'next-rapport'): it stands only in the room that is left once everything else is whole, never
  as a glyph alone. The Einsatz card says it in words on every device, «Nächster Rapport 02:30
  Uhr». A passed time stays, in grey; no time set shows nothing (`lib/nextRapport`).
- *The top bar's actions are tiles on a phone* (button sweep audit, owner pick 24a, 17.11.2026):
  ↶ over «Rückgängig», the Verlauf glyph over «Verlauf», «Standort» under its glyph in the row under
  the bar (TopBar · `data-tiles`, 10-journal · «the fold») – the tablet bar's fold, worn from the
  start. «Verlauf» was a bare glyph on every phone and ↶ ↷ had no word on any device.
- *The Verlauf's ▶ is the bare glyph at the ruler's left end* (owner pick M8 · C; the tablet
  followed with its word, pick 30, 17.11.2026 – [`ui-conventions.md`](ui-conventions.md) · «The
  Verlauf's head»): the phone head is the title with the count and ✕ alone, and fits 390 whole.
  The [▶ · ruler] row mirrors the [search · «Art»] row over it – one left edge, one right edge,
  one gap (round 18.11.2026 #1, 10-journal · `.jr-strip-row`).

## Page heads and pages

- *The top bar stands 8px from the top and both sides* (owner, 13.11.2026; it stood 10 from the
  top). What hangs under it is placed from three tokens (15-mobile): `--bar-top`, `--bar-foot`
  (its bottom edge) and `--under-bar` (one `--float-gap` below) – the chip row, the page shells,
  banners and sheet caps. `--msg-top` (4px under the bar) is where the Meldeleiste and the toasts
  start. Never a literal «76px» again. The row at `--under-bar` – Standort · GPS caveat on the
  left, the wind on the right – is the floating family (`--float-h` tall, 14px a side, 16px
  glyphs, owner 13.11.2026); the GPS chip's words wrap before they reach the wind chip.
  *No piece of that row ever lies on an alert* (owner, 26.11.2026: the Standort tile covered
  «Atemschutz überfällig – …» and its «Zum Trupp»): while a Meldeleiste stands the whole row
  steps one `--float-gap` below it, by its measured `--ml-h`, and the strip ends one row higher
  so the row finds its line above the floating row (15-mobile, beside `.phone-wx`). Position, not
  z-index – Standort and GPS ride the top bar over the strip, the wind lay under it. The tablet
  keeps these in the bar, so nothing there shares the strip's band. The PANELS hung under the bar
  yield the same way (owner, 26.11.2026): an open Messen panel ends, and the Plan's «in der Nähe»
  banner starts, at `--under-alert` (15-mobile: one `--float-gap` under the strip, by `--ml-h`) –
  the one place under the alert that every such piece reads. The floating row (Info · Eintrag)
  that such a panel lifts never rises past the strip's foot: where its line would, it yields until
  the panel folds (lib/floatRow · crossesCeiling) – a shorter panel would only put it on Standort
  or the wind chip instead.

- *A docked tab strip is RESERVED by a sum of tokens, never a number* (30.09.2026, owner: «the
  journal entry slightly overlaps with the selector below»): `--rp-tabs-safe` (15-mobile) is the
  strip's height — `--tap` + the `.useg` track's 3px + `--bar-pad` + 1px edge, top and bottom —
  plus its 6px channel. A literal 60px outlived a 4px shell padding and stood the FAB, the
  message lane, «Zurück zum Rapport» and the page's foot 10px low.
- *«Zurück zum Rapport» ends the page above it* (11.11.2026, occlusion sweep O1): while the pill
  stands (Material opened from the Rapport; the Anwesenheit carries «‹ Rapport» in its page head
  instead – owner pick UX journeys M·8, 25.11.2026) `--float-clear` lifts the page shell's
  foot by one floating row, so neither the pill nor the FAB lies on the row resting at the list
  foot. The FAB alone does not lift it – the last row clears it (`--fab-safe`). With the keys up
  the Rapport head drops «Drucken · PDF ▾» (O5), and every `.ctx` detail sheet stands on the keys
  (`--vv-foot`, O3).
- *ONE page-title size*: `--head-title` is `var(--fs-3)` = 16px on a phone (17px until
  08.10.2026 – the type scale has no 17), set as the TOKEN in `15-mobile.css`
  — never a per-surface `font-size` on the `<h2>`, which is how «Einsatzrapport» came to stand
  19px beside «Anwesenheit» at 17. The Rapport's head carries the title and what is still open;
  the «n Personen · m Positionen» line under it is gone (19.09.2026).

- *A head's quiet line is said WHOLE or not at all* (30.09.2026): free text there (the
  Checkliste's subtitle) wears `data-fit-check` and the ladder's FIRST rank, so it folds away
  whole before the tiles give up words — never «Aktions-Checkliste Fü…». On a phone the
  Checkliste runner shows no head row at all: the chooser row names the list and carries its
  «n/m» at the right. **No progress bar anywhere in an open checklist** (05.10.2026, owner: «the
  checklists don't need a progress indicator. Occupies too much space») — the count is the
  progress: «n/m erledigt» in the tablet head, «n/m» in the narrow chooser row and on each phase
  head; no bar, no percentage. The chooser row leads with the list's rail glyph, never a 🔍.
- **No page card on a phone** (sweep 30.10.2026 #12, owner pick 12A after two mock rounds: «keep
  … the cards. It looks a lot cleaner and doesn't have that many lines. Basically keep everything
  and just remove the card outside»). Checkliste, Anwesenheit, Trupps, Material, the Rapport and
  the Karte's Checkliste sit FLAT on the app ground between the top bar and the bars: no inset,
  corner or shadow on the shared shell, and the head is the page's first row, not a band (no fill,
  no hairline). The ITEM cards stay cards, in ONE quiet style: their fill (a state fill such as
  «anwesend» green stays), no outline, no shadow, 8px apart. One place does it:
  `Surface.module.css` · the phone block, which also switches off `--item-ring` (every item card's
  edge, 01-tokens) and `--item-lift` (the Trupp card's shadow, read with its own value as the
  fallback) – so tablet and desktop keep the page card and the outlined items by construction.
  Rejected in the same round: 12B, items as hairline rows with no card at all. A new page item
  wears `box-shadow: var(--item-ring)`; it never restates a phone border.
- *No card inside the page card* (30.09.2026, owner: «in the rapport we have double stacked
  cards on mobile»; on a phone there is no page card at all since 30.10.2026, above). A surface's
  sections sit ON the page: no frame, no fill, the content
  at the head's inset, a `--glass-edge` hairline over each section with its eyebrow (or its
  round-up row's title) as the head, and no hairline over the first one under the head's edge.
  The Rapport does this wherever it is ONE column (< 1080px — phone and portrait tablet; on a
  phone per tab, `13-incident.css`), the Checkliste on a phone; the Rapport's two-column layout
  (1080+) keeps its cards, which face each other across the page. Rows in a list (Material,
  Anwesenheit, checklist items) are not sections and stay rows.
- *Mobile space and positioning* (01.10.2026): the Zeitplan's empty-grid ⓘ shares its clock
  header instead of reserving a footer row, using the header's surface and control edge.
  The Rapport's «noch offen» popup hugs its content, with only its maximum height bounded to
  one gap above Eintrag. «Anderes Objekt» has a bounded scrolling list above its map (36dvh,
  capped at 300px) and shows
  the device's position; while typing, the map yields its space to the results. The Einsatz form opens with «Ernstfall | Übung» on every width (17.11.2026).
- *Each Trupp opens on its own* (owner pick B): a tap opens or closes only that Trupp, several can
  stay open. The tapped row stays under the finger; it moves up only when its card does not fit on
  the screen. Height and scroll are one movement (`lib/rowGlide`). «Zum Trupp» on an alarm brings an
  open Trupp to the top, and a Trupp that changes its section is followed there.

- *A monogram chip keeps its HEIGHT; the text steps down and the box hugs what is left*
  (`data-mono-len` on the chip; the rail's tiles and the `GroupChooser` rows each restate the
  steps) — the same chip on a phone as on a wide screen. A fixed square was tried and cannot
  work: «RWA» in Sora 800 is 25.5px at 10px, against a 27px inner box (19.09.2026). The
  chooser's glyph column is 44px, the widest chip, so every row's name starts on one line —
  and the EXPANDED rail's column does the same (22.09.2026): the rail stamps its longest
  monogram on itself (`data-mono-max`) and the column is 26 · 28 · 38px for a digit · «PV» ·
  «RWA», one width for every row, so no label steps out of line and no chip is clipped.
  A sub-slot's chip is its SHORT form – an abbreviation whole («PV», «RWA»), a word its initial
  («W»), a numbered sibling with its number («W1», «W2»); only the label spells the word out
  («Wasser 1»; `lib/navRail · planGlyph` / `planLabel`, owner 27.10.2026: «keep W1/W2»).

- *A head's icon buttons carry their word wherever it fits* (22.09.2026): «Reihenfolge ·
  Trupps teilen · Alarmton» on the Trupps head («Reihenfolge» is back in the head since owner pick
  2A, 18.11.2026 – not on the phone board, whose order is fixed), «Anderes Material» on the
  Material head (pick 2A; on a 390 phone it keeps its whole word) — MEASURED since 28.09.2026 (the page head's
  ladder, `lib/pageHeadFit`; the `.wordBtn`/`useIsPhone` switch there is gone), so a phone that has room shows
  them and a tablet that has none folds them. **A folded tile keeps its word UNDER the glyph**
  at 11/700, never a bare glyph (owner pick, button sweep HEADS.9, 17.11.2026 – the QR and the bell
  stood bare one row above the list head's worded tiles; on the tablet too since pick 24a the same
  evening): its short word where it has one («Abgeben», «Trupp», «PDF»), else its long one
  («Alarmton», the Zeitplan's «Drucken»). A count chip («⚠ 4») keeps its number beside the glyph
  (`data-fold-beside`). **The tiles fold TOGETHER** – one rank for the head's tiles, never one at a
  time (pick 24a; 13-incident · «fold»). The search line's «In Verwendung · Kategorie»
  (`SurfaceControls.module.css · .word`) is not a page head and keeps its `useIsPhone` switch; since
  «Anderes» left it (pick 2A) the phone's Material search is 155px wide, not 81. A bare square's way of asking is the hold-tooltip. The bell's word is its
  honest STATE (Alarmton / Stumm / Ton freigeben).
- *A checklist item that writes to the Verlauf says so on its row* («⚑ wird im Verlauf
  notiert», `checklists.milestoneTag`, 22.09.2026) — the lone flag's meaning lived in a tooltip
  no tablet shows.
