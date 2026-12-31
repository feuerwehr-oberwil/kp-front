# UI conventions

The look and the controls, app-wide: tokens, the stylesheet cascade and the scales, editor
sheets, overlays, the button spec and the touch vocabulary. Phone-only layout is in
[`phone-layout.md`](phone-layout.md). Moved here from AGENTS.md on 2026-10-08 and 2026-10-18
(tokens, cascade, scales, overlay primitives), wording unchanged.

## Tokens, the cascade and the scales

- **Theming:** use tokens / `color-mix(in srgb, var(--accent) N%, ...)`, **never** a frozen
  `rgba()` of the accent – that breaks day/night and per-station accent theming.
- **`color-scheme` carries `only` in both themes** (`only light` / `only dark`, 01-tokens.css and
  its boot-splash twin in `index.html`). It does two jobs: it tells the UA which palette our own
  chrome is drawn in, so native surfaces it paints itself (scrollbars, the iOS keyboard accessory
  bar) match – and the `only` keyword opts the page out of the UA's *force-dark* adjustment.
  Without it, Blink's force-dark («Dark mode» in Samsung Internet, Auto Dark Theme in Chrome)
  repaints a page that declares a scheme it doesn't claim to support: the owner's Samsung tablet
  darkened all of our day chrome while the WebGL map canvas, which no filter touches, stayed
  light (round 7, point 2). Do **not** "fix" that with a CSS `light dark` on the root: that hands
  the native surfaces back to the OS setting and re-opens the white-accessory-bar bug. Guarded by
  `e2e/blink-force-dark.spec.ts` (Chrome's force-dark only).
- **Samsung Internet's dark mode is its own filter** and ignores the CSS `color-scheme` above.
  The one opt-out it reads is `<meta name="color-scheme" content="light dark">` in `index.html`,
  and only with Labs → «Use website dark theme» (or the adaptive-force-dark flag) on. The meta
  is a document default; the root's CSS `only light|dark` overrides it, so native surfaces are
  unchanged.
- **CSS:** design tokens, the day/night flip (`[data-theme="night"]`), and shared chrome live
  in **`src/styles/NN-*.css`** – one numbered file per block (tokens, base, map, chrome, one per
  surface), listed in order by `src/app.css`, which is now a manifest of `@import`s and holds no
  rules of its own. **The numbering is the cascade**: source order decides ties, so put a new
  block where it belongs and renumber, rather than appending for tidiness – `20-touch-floors.css`
  is last precisely because its `(pointer: coarse)` targets have to beat every surface above it.
  Component-specific layout still goes in `*.module.css` files that reference `var(--token)`;
  the admin UI uses `src/admin/admin.css`. Form controls take the page's family from ONE reset
  in 02-base (`button, input, select, textarea { font-family: inherit }`, 07.10.2026): never add
  a per-control `font-family: inherit`. The reset is the family only; sizes stay per rule.
- **A `:has()` above the subject needs a class on the subject.** `.a:has(.x) .b > :not(.c)` makes
  Chromium restyle the whole page on every DOM change anywhere: on a phone each key typed into
  the Meldung composer cost ~890 elements and ~30 ms at CPU ÷4 (perf sweep 27.11.2026). Name the
  subject by a class (`.a:has(.x) .b > .hides`). `src/styles/selectorCost.test.ts` fails on the
  shape.
- **A sibling combinator needs a subject it can key on** (29.11.2026). `.x > * + *`, `i + *`,
  `.a:not(:last-child) + *` and any `~ *` inside `:not()` made Chromium restyle every element below
  a parent that got a child: each phone tab switch restyled the whole page (~950 elements on the
  Rapport). Write `.x > :where(:not(:first-child))` for `* + *`; `:where()` keeps the specificity.
  The same test fails on the shape.
- **A sibling or a position is keyed by a class, not by a tag** (25.12.2026). `span + span`,
  `div + div` and `.x > :nth-child(2)` made Chromium restyle every later span, div, button and icon
  of the page on each insertion: a symbol's card opening restyled 495 elements (now 214), one new
  Verlauf row 1412 (now 562). Like children say it with `span:where(:not(:first-child))`; a position
  goes behind a class, or behind `:is(.x > *)`, which the browser tests first. The same test fails on
  the shape (`src/admin/` is a page of its own and is left out).
- **A `transition` names `background-color`, not `background`** (25.12.2026). The shorthand also moves
  `background-position` between the minifier's `0 0` and a `var()` fill's `0% 0%` – nothing to see,
  8–9 repainted frames per tapped tile. `src/styles/paintCost.test.ts` fails on it.
- **A width on `<html>` goes out with the commit** (`lib/rootVar`, 25.12.2026). Any changed inherited
  property there restyles the page, so the rails claim their widths in a `useInsertionEffect`, before
  the first effect that measures; a value that changes with a Meldung or a tool goes onto its readers
  (`lib/laneVars`).
- **The icon sprite stays `display: none`** (`lib/icons · IconSprite`): its ~400 elements are then
  never styled. It holds only while no symbol carries a gradient, mask, clipPath, filter or pattern.
- **New CSS picks from the scales** (07.10.2026, UI sweep C1–C5; `01-tokens.css` · «THE SCALES»,
  «THE TINTS»): type `--fs-1…7` (12.5 · 14 · 16 · 19 · 24 · 32 · 40, each with its `--lh-*`) and
  `--fs-micro` (11, read-only captions, never a tappable label – except the word UNDER a tile's
  glyph on a phone: the nav bar's, the list heads', a folded page-head tile's; button sweep HEADS.9,
  17.11.2026); weight `--fw-regular/medium/
  bold/heavy` (400/500/700/800 – 600 is not a step); space `--sp-1…8` (4/8/12/16/24/32/48/64;
  1–2px optical nudges stay literal); elevation `--e1…e5` (with night values; `--shadow` is
  `--e4`); tints `--{blue,red,amber,green,ink}-{5,8,12,16,22,28,45,62}`
  (= that hue at that % over transparent; amber lacks 5/62 and green 5/8/62 until a rule needs
  them). The old literals move onto them surface by surface
  (staged; the owner sees pairs for anything visible), so do not mass-convert a file on the side.
  **The pile only shrinks**: `src/styles/styleDebt.test.ts` counts per stylesheet the literal
  font sizes, off-step weights, off-grid spacings and literal-colour shadows against
  `styleDebt.baseline.json` and fails when one goes up; one that went down is a console note –
  lower the baseline when convenient (`STYLE_DEBT_UPDATE=1 pnpm vitest run
  src/styles/styleDebt.test.ts`, which only ever lowers it). Never raise it to pass.
- **Mono is for numbers** (style sweep T1, 15.11.2026): `--mono` (or `tabular-nums` in the body
  face) on a figure – a count, a time, a distance, a code compared against a printed table – never
  on a sentence or a word («siehe ERG Tabelle 3», «aktiv», «Von der Station freigegeben»). A
  sentence is never set in a number's size either: the Passung's «3 Paare» is 16/700 mono, its
  «Von der Station freigegeben» 14/500 body.
- **Text sizes have floors** (style sweep T4): a hint sentence is the `.ip-hint` voice (12.5/500
  `--ink-dim`), a row's second line the `.list-row-sub` voice (the same, 1.3 leading) – never 11px,
  never 400, never `--ink-faint` plus an opacity dim. `--fs-micro` stays for captions, tags and eyebrows.
  A voice is worn, never retyped (UI consistency sweep, 29.11.2026): the class in markup, a module's
  `composes: ip-hint from global`, or – for a global rule – its selector in the voice's list in
  13-incident (type only; each rule keeps its own margin and layout). The same holds for THE field
  label (`.field-label`, 13-incident). Compose only `from global`: a `composes: x from './Other.module.css'`
  can break the build's admin precache split (`vite.config · adminOutsidePrecache` found no
  admin-only file, 29.11.2026) – set the other module's class beside yours in the markup instead. The compact Checkliste rail
  (`.list-card-rail`, owner pick 20.10.2026) and the Checkliste's milestone and completion
  metadata are captions, not second lines.
  …and a ceiling (owner 16.11.2026, «just a bit too big»): a READ value – a read-out beside its
  key, a name in a list, a sheet's lede – is `--fs-2`. 16 (`--fs-3`) is a typed field's size (iOS
  zooms into a smaller one – a field set smaller for a mouse is 16 under `pointer: coarse`,
  `20-touch-floors.css`, design pass E1 18.11.2026; `maximum-scale=1` stays, but no field leans on
  it), a title's, or a figure meant to be loud; a read-out does not borrow it
  to match the fields around it (the Rapport's «Aus den Einsatzdaten» did, `readoutType.test.ts`).
- **The neutral washes and hairlines are near-twins, not duplicates** (checked 13.11.2026):
  `--fill-soft`, `--hover`, `--hover-strong`, `--press`, `--surface-2`, `--surface-veil`,
  `--ink-tint(-strong)`, `--border(-soft)`, `--glass-edge`, `--glass-line` and `--ink-5…62` –
  no two resolve to the same RGBA in both themes (several match at night only, e.g. `--border` =
  `--glass-edge`). Folding any pair moves pixels, so it is an owner pick with before/after pairs,
  not a cleanup.
- **Breakpoints come from `src/lib/breakpoints.ts` only.** The one corner (`--r-sm`, `--r-bar`,
  `--r-xs`) is under «Buttons follow one spec» · *Radius*, the one button family under «Button
  components».

## Editor sheets: one control per kind of question

- **The editor sheets have one control per kind of question** (decided 01.09., same sweep). A
  yes/no property is the `OnOff` Segmented pair (`components/Segmented`) – never a single chip
  whose text or glyph flips, which said «An» on one row and showed a state on the next.
  That holds app-wide, not only in the editor sheets (28.09.2026): the Einstellungen and the
  Kroki's «Folgt der Karte» are `OnOff` rows too, the false answer always on the left (a row's
  own «Ein | Aus» with «on» on the left reversed the thumb position). The WORDS follow what the
  row is (20.10.2026, owner: «ja/nein everywhere»): a setting or a property of a thing reads
  «Aus | An»; a row that asks a question about the record is `OnOff question`, «Nein | Ja» – on
  every device, never one pair on a tablet and the other on a phone. Where both answers have a
  name, the pair says the names: the Einsatz form's first control is «Ernstfall | Übung» (owner
  pick C7, 17.11.2026 – the «Übung? Nein | Ja» row under Kategorie was missed). A
  **«none»** answer to a question or a list – the Kontaktperson's «Entfällt», Gerettete's
  «Keine», the Rückmeldung's, Material «Nichts verwendet» on the Rapport and the QR-Bogen – is
  the **«Entfällt» model** (owner, duck sweep ELEM.9, 17.11.2026): a framed button that SETS
  the answer; answered, the row shows the dashed read-out (`.rz-none-val`, never a tick – it was
  answered, not filled in) and «Ändern» to take it back. A «none» that is one PICK AMONG OPTIONS
  (the Trupp's Leitung «Keine» beside the numbers) stays a choice `Chip` in its row. A
  single option on a sheet is a yes/no too (PersonnelSync «… ausblenden» is an `OnOff` row, not
  a native checkbox). Only a control that picks ITEMS in a list is multi-select. The
  head-bar status buttons (bell, share QR, the menu's Standort row) name the state that is TRUE
  now and are not yes/no properties.
  A number
  is the shared `Stepper`; where the two surfaces cannot agree on a unit (a Form's size is metres
  on the Karte and a share of the sheet on a Plan) it is `ScaleStepper`, the same chrome handing
  the caller a ×-factor. A one-press action in a card body («Richtung umkehren», «Verbindung lösen»,
  the ERG «Absperrkreis übernehmen») is THE button, `<Button>` glyph + verb 14/700, at the control
  edge (`.de-act` places it; owner, button sweep SHEETS.6, 17.11.2026 – it was an unframed 12.5 row
  that read as a label) – never toggle chrome, because it has no state to be in. «Lösen» is the
  neutral framed `unlink` + word wherever a bond is cut (SHEETS.3): a detach can be taken back, so
  it is never a red word and never an ✕ – the map's line-end chip «Verbindung lösen» (Lage and Plan,
  `.line-detach-chip`) wears the same `unlink` glyph (UX pattern sweep, 29.11.2026). Rows are
  grouped in `.de-group`, and since 18.09.2026 a group boundary is SPACING: a hairline is drawn
  ONLY above a group that opens a NAMED section («Messung», «Verbindungen» — matched on the
  `.de-group-toggle`/`.de-conn-title` it starts with), because four or five rules stacked down a
  340px panel read as a bordered table and said nothing the padding did not. «Spacing» is the
  ROW RHYTHM, not a band of air (20.09.2026): plain groups follow each other as one continuous
  list of options — the 24px the dropped rules left behind read as something missing. The same
  rule reached the app chrome on 22.09.2026, and was then tuned by hand the same day — what
  stands is: the TOP BAR has ONE 8px gap between every neighbour and no groups at all (a wider
  «group gap» was tried and read as holes); BOTH rails split their groups by ONE hairline
  (04b-rail · `.rail-sep`, owner pick C12, 05.11.2026 – the left rail kept 14px of air around the
  plan tiles until then, which grouped the matched pair two ways); the TOOL rail's tools are ONE undivided list (the `sep` entries left `mapTools` /
  `planTools`), and the generic controls (Ebenen · Ansichten/compass · zoom; the Plan's Einpassen ·
  north dial · zoom) are set apart as a real seam, where «select vs. create» was noise: on a tablet
  or laptop they are their own small **view bar** in the bottom corner on the rail's side
  (`ToolRail` · `ViewBar`, `.view-bar`, staging review 06.11.2026 — the rail's old pinned footer
  cost the tools ~245px and a laptop scrolled «Messen» away), on the phone the folded bar's pinned
  end. A surface with NO rail – the Wiedergabe, a viewer-only plan – stands the SAME controls in the
  same `ViewBar` in the same corner (owner, Üben feedback 27.11.2026: «every UI has the core elements
  at the same place»; the Karte's set is `MapViewControls`, the Plan's `Whiteboard · viewControls`),
  and the ReplayBar takes the band between the nav rail and that bar – above it on a tablet. A
  tool's option dock stands level with the rail's TOP on every surface (`ToolDock · useRailLevel`,
  same feedback). Its buttons wear their words exactly when the rails do («Beschriftung», `railLabels`;
  owner, 07.11.2026 – words there beside unlabelled rails read as a fault): glyph over word, or a
  46px glyph tile and a lower bar (`--view-bar-h` follows, and with it the reserve). Whatever shares that corner clears it through ONE reserve, `--view-bar-reserve`: the
  rail's foot, the detail panel, the Verlauf drawer, Ebenen and the Ansichten menu (which open
  upward from it), the presentation pill (Presentation · PILL_OBSTACLES) and the Plan's fit
  (`lib/whiteboard · VIEW_BAR_INSET`); the map's ⓘ stands left
  of it. Below a 700px window the rail's labelled tiles are 50px, not 56; and
  the Einsatz menu draws ONE hairline, above the identity row (the small-caps label heads «App»
  on its own, but the signed-in row is not an action and the rule says «the list ends here»).
  The Trupps section heads draw no rule either (29.09.2026 — see the Atemschutz board).

A hairline also survives where it carries a label (`.jr-day-sep`) or guards a destructive row
in a `Menu`, or splits a pick list into its two kinds (the line «Inhalt»: Leitungen W WW S H P │
Haltelinien N T G, 28.10.2026).
And **no native form
control** on these surfaces: the app's own `Menu` instead of a `<select>`, the `Stepper`
instead of a number field, `components/Slider` instead of `<input type="range">`.
**One question, one name, one place, in every sheet that asks it** (29.09.2026): the Einsatz
wizard and «Einsatzdaten bearbeiten» are ONE form – «Alarmzeit», then «Alarmmeldung» (the
Rapport's word) – and a flat list of fields: its three section eyebrows (Standort, Stichwort &
Kategorie, Alarmierung) went on 10.11.2026 (owner: «only like 5 things to put in»). A one-step sheet's footer cancel is
«Abbrechen»; «Zurück» only where there is a real previous step. The composer's Art is ONE of
three with «Info» preselected – «nothing» and «Info» were two ways to say one thing; «Info»
still writes no `entryType` and no marker. An optional count with a «Keine» answer beside it
shows «–» while unanswered, never «0». Its ✕ stays visible and disabled while empty, so filling
or clearing the count never shifts the adjacent controls.
**A sheet whose edits are live has no confirm footer** (29.09.2026, owner: «everything should be
auto-saved without manual confirmations»): ✕ and swipe close it. No line says so any more — the
«Alles wird laufend gespeichert.» note went on 30.10.2026 (owner: «not very useful»).
«Speichern» stays only where something is CREATED (Trupp anmelden, Einsatz eröffnen, Eintrag /
Mittel erfassen) or where a typed value would otherwise write a record per keystroke — the Trupp's
Auftrag sheet, the Schichtband edit and the Mittel pencil KEEP their Speichern / Abbrechen (owner,
29.09.2026), and **any close – ✕, swipe, a tap beside it, Esc, the native back – with typed
changes SAVES them** (owner, 17.11.2026, duck sweep call 7: the radio cut in while an Auftrag was
half-typed, a swipe down and the Ziel was gone); only «Abbrechen» discards. The same holds for every
EDIT sheet (UX pattern sweep 29.11.2026): Trupp «Bearbeiten», «Einsatzdaten bearbeiten» and a
Verlauf correction save on any close, through their «Speichern»'s own door; one that cannot save
yet (a required field empty, offline) closes into its kept draft (lib/draftKeep). A CREATE form
(Trupp anmelden, Einsatz eröffnen, the Mittel composer) is «not now»: any close keeps its draft
for the next open, nothing is created by a tap beside it. A field that writes when it is left
(a blur) writes when it goes without one too – a swipe, a tap on the map (lib/useFieldDraft,
held by lint `kp/blur-commit-draft`). «Abbrechen» means discard wherever it stands (the Mittel
composer, the wizard, the Trupp form, the Rückmeldung, the signature).
**ONE footer, in this order** (UX sweep F5, 20.10.2026): **[danger, far left] · Abbrechen ·
primary**. The sheet's one destructive action leads the row and stands in the FOOTER, never in
the body (13-incident · `.ui-sheet-foot > .danger:first-child` pushes the rest right); then the
framed «Abbrechen», then the primary. Trupp Auftrag, Trupp Mannschaft, the Kanal stepper, the
Schichtband edit and the Mittel pencil wear it; a live sheet has no Abbrechen / primary, so its
footer is the danger alone (TimeBlockSheet `danger` — the Anwesenheit's «Person entfernen»).
A save / send / confirm primary is the WORD only (button sweep SHEETS.7, 17.11.2026: a ✓ there
read as «already saved» – ✓ is «done», the DoneChip's); a glyph only names
a verb that is not a commit (Drucken, Herunterladen, Orten).
**A map card's foot is the same family** (button sweep SHEETS.2 + SHEETS.9, 17.11.2026): the
symbol panel, the Linien-/Flächen-/Absperrkreis-Editor and the Form's sheet render `<Button>` in
`.ctx-actions` (06-contextpanel only places them, sharing the row by their words), in ONE order on
the Lage and the Plan: **[Zentrieren · its toggle · bin + «Entfernen»]** – a drawing's and a
Form's toggle is «Sperren»; a toggle keeps its glyph in both states and only its fill says «set»
(`--sel`). A symbol's foot is **[Zentrieren · Entfernen]**: its «Gelöscht / erledigt» is a
«Zustand [Brennt | Gelöscht]» row like «Beschriftung» (owner pick UX journeys M·6, 25.11.2026 –
the tile «Erledigt» read like «close the panel»; replaces SHEETS.9 of 17.11.2026 for symbols). «Zentrieren» frames a drawing's whole extent on the Karte and
centres the board on it on a Plan; a locked panel keeps it.

**Every row of an editor sheet is a label column and a control edge** (owner pick 27B, sweep
30.10.2026 #27, built 31.10.): the symbol panel (`.field`, `.kv-row`, Beschriftung, Entwicklung)
and the Linien-/Flächen-/Form-Editor (`.de-row`) put the label in one fixed column
(`--ctx-lbl`, 8.4 × 14px – «Abschnittschef», «Gehört zu Trupp» fit; a longer label wraps inside
it), and every control starts at that edge and fills to the panel's – segments share the width,
a `Stepper` spans it (+ and ✕ at the end), swatches spread over it, a body act (`.de-act`) starts there
too. Every box control (field, menu, stepper, segments) is `--tap`, every row a 52px rhythm,
every round pick button (Farbe, Füllung, Linie, Strichstärke) 36px – shrinking, still round,
where a row of them does not fit the desktop panel. One recipe: `06-contextpanel` · «ONE label
column, ONE control edge». A Messung read-out starts at the edge too, as a chip.

**A symbol's context sheet is headed by its TYPE**, for every symbol, the generic Fahrzeug too
(«Fahrzeug» / the pack's name; 29.09.2026). The icon tile beside it is a picture, not a control,
and wears no outline (10.11.2026: its blue frame read as «selected» or «tap me»); only a
Linie / Fläche / Form frames it, in the drawing's own colour. A user-given name lives in its field
(«Bezeichnung») only — never twice, never an underlined head that jumps to a field. The foot's
«Erledigt» wears the same ink as «Zentrieren» (a dimmed action reads «not available»); it is ONE
toggle in one spot (31.10.2026): set, the same tile stands pressed (check, the `--sel` choice fill
– «done» is blue, see (13) Tick row; it was a green outline until 17.11.2026) and a tap reopens,
while the head's subtitle says when («Schadenlage · erledigt 10:57»).

## Button components

- **New buttons are `<Button>` / `<IconButton>` / `<Chip>`** (07.10.2026, UI sweep C4;
  `components/Button.tsx`, `components/Chip.tsx`). `Button` variant `primary | secondary
  (default) | quiet | danger | go` (go = the green primary whose move keeps things as they are, the
  Meldeleiste's «Am Einsatzort lassen»), size `md` (44) `| lg` (52, the one big action of a screen),
  `block`, `icon`; `IconButton` requires `label` (aria-label + title, which the hold-tooltip
  reads), variant `quiet | secondary`; `Chip` is a choice (`selected` → `--sel` + aria-pressed); `outlined` is the one action chip among answers – framed, no wash, «tapping opens something» (the Leitung's «Nr. …», owner pick M5b 1, 18.11.2026).
  All default to `type="button"`. A surface's `className` on them is for placement only; a new
  look is a new variant there, not a local override. Do not write a new `.foo-btn` rule (the
  QR-Bogen's `.cv-btn` and the time wheel's `.wheelpop-btn` went onto `<Button>` / `<IconButton>`,
  sweep 29.11.2026 #17). A framed glyph square that stands as its own action (Material's «+»
  beside the ±stepper) is `<IconButton variant="secondary">`; the `Stepper`'s − + keep their own
  states.
  `<Button>` and `.ip-btn` are ONE definition (08.10.2026): the component renders the global
  `.ip-btn` family (`primary` · `danger` · `quiet` (old name `ghost`) · `lg` · `block`; 13-incident ·
  «THE button»), 44px on every pointer and 52 for `lg`, so a hand-written `.ip-btn` and a
  `<Button>` cannot drift apart and 20-touch-floors needs no entry for either. The sheet ✕ stays
  `.ip-x` (36px, grey, 44 pad; owner spec below), not an `IconButton`.
  The head tiles – `.head-tile` (13-incident), Atemschutz · `.headTile`, SurfaceControls ·
  `.iconBtn` – are one recipe in three sheets (head-tile mock, owner pick A, 29.11.2026): a white
  tile, ONE 1px `--glass-edge` border (never an inset ring), and THE button's hover – the
  `--hover-strong` wash as `background-color`, the ink and the edge unchanged. A tile with a state
  of its own (a filter ON, the bell's tint, an open menu) keeps it under the pointer.
- **A row of worded controls has no wordless member, and it folds TOGETHER** (button sweep audit,
  owner pick 24a, 17.11.2026). A control in a head, a bar or a mode row whose neighbours carry a
  word carries one too (the top bar's ↶ «Rückgängig» ↷ «Wiederherstellen»
  and «Standort», the Trupp card's ⋯ «Mehr», the Georef bar's ⓘ «Genauigkeit», the PDF reader's
  «Öffnen»). Where the row runs out of room it folds as ONE: every control's word moves UNDER its
  glyph at 11/700 at the same step (the page heads: one `data-fold` rank for the tiles,
  `lib/pageHeadFit`; the top bar: `'action-words'`, `lib/useHeadFit`) – never one button at a
  time, and a folded tile is never a bare glyph, on any device (13-incident · «fold», 10-journal ·
  «the fold»). The primary folds with them, «+» over «Trupp», the same tile told apart only by its fill
  (round 18.11.2026 #5, owner: «Stack too. Primary difference should be color.»); where even the folded
  row cannot fit, a tile takes a short word (a `…Short` key), then a head's rare tiles step into its
  «⋯ Mehr» (`data-more` / `data-more-tile`, lib/pageHeadFit – the Trupps head's «Entfernte Trupps» and
  «Teilen»; the alarm, the bell and the primary stay up), then the head's second row. A phone
  wears the folded tiles where its CSS says so (the top bar's `data-tiles`). Exempt: the sheet ✕,
  a field's clear, a list row's chevron and a quiet row-end bin (below).
- **A print or download that waits on something shows `ShellLoader` in its button** (28.10.2026,
  owner: «all printing and downloading things have a spinner»): the loader takes the glyph's place
  (or leads the label), the button is `disabled` + `aria-busy` until the file is out, and a sheet
  that offers the download stays open until then (Zeitplan). A phone that hides the button's
  word (Tafel «Drucken») is why the label alone is not enough. Instant local exports need none.
- **One-time actions acknowledge in place, and never twice** (owner, 05.11.2026, after «Pumpen
  als Symbole setzen» dropped a set per tap). A button that CREATES something – a shift, an
  Absperrkreis, a Wiedervorlage, a Verlauf row – must not make a second one from a double tap.
  Three states, in this order of preference:
  - **busy** while the act is still under way: `disabled` + `ShellLoader` + the verb-ing word in
    the button («Position wird gelesen …», JournalComposer) – the press is taken at once;
  - **done** once it stands: the button gives way to `<DoneChip>` (`components/DoneChip`, ✓ and
    the result in words, a status, not a control). Read it off the DATA wherever the data can say
    it – the circle exists (`lib/ergAdopt`), the re-raised Pendenz is open (`lib/reminders ·
    openReRaises`) – so it holds after a reselect and on every device. Only where a second one is
    legitimate and indistinguishable (two shifts for one person) latch it instead, for
    `ONE_SHOT_HOLD_MS` (`lib/useOneShot`, `TimeBlockSheet · addedLabel`);
  - **the way back is the action's `undoToast` «Rückgängig»**, never a second press of the same
    button – where the act is undoable (records are append-only: a re-raised Pendenz is taken back
    with a counter-row, «Erinnerung zurückgenommen»).
  A STATE is a switch, not a button (the Leitung's «Pumpen auf Karte»): a second tap of «An»
  changes nothing by construction. Tools meant for repeated placement (the palette, «Mehrere
  platzieren») are not one-time actions.
- **Nothing moves on its own** (layout-shift sweep, 22.12.2026): what arrives late – a font, a
  read, a badge – or swaps in place finds its room already there.
  - a **skeleton is as tall as its usual answer** (the Karte panel's register: five lines, «In der
    Nähe»: `NEARBY_MAX` rows), and an empty state is said only after the read has answered;
  - a **word that swaps** keeps the room of the longest: `data-holds="<longest word>"` (02-base);
    a badge or row that comes and goes keeps its place empty, or stands where nothing follows it;
  - an **Admin page of independent cards** shows them together, once the first read of each has
    settled (`ReadTogether`, admin/ui · `lib/firstReads`) – not one by one, each pushing the next;
  - a **figure that counts** is tabular (`tabular-nums`; after a `font:` shorthand, which resets it).

## Overlays

- **Overlays go through `src/lib/overlays/`** (`Sheet`/`SheetClose`, `Overlay`, `ConfirmCard`,
  `Menu`, `Popover`/`PopoverClose`) – thin wrappers over **Base UI** (`@base-ui/react`, headless)
  that supply focus trap/restore, scroll-lock, Esc, backdrop/outside-click dismissal, and ARIA,
  painted with the existing `.ip-*`/token CSS. That package is imported **only** inside
  `src/lib/overlays/` (a lint error anywhere else) – every surface uses the wrappers, so behaviour/theming/a11y live in one
  place. Base UI portals Backdrop+Popup as siblings, so scrim = `.ui-backdrop` and centering =
  `.ip-sheet.ui-dialog` (13-incident.css). Every `Menu` and `Popover` is modal (an invisible
  backdrop, no scrim); a `Menu` that keeps a composer field's caret (`keepFocusRef`) is the one
  non-modal kind.
- **The way out of a layer is ONE rule** (duck sweep 17.11.2026, owner calls 2 + 3;
  `lib/overlays/layer`): **a tap beside a menu, popover or card only closes it** – the whole
  gesture is swallowed, it never places, selects, deselects or pans what lies under it, on every
  width. One exception (owner pick UX journeys M·2, 25.11.2026): a layer that opts in with
  `throughBars` – today the Gebäude card – lets a tap on a «Bedienleiste» (the rails, the tool
  bar, the head, the view bar) close it AND do what the tile says; a tap on the map beside it still
  only closes it. **One Esc closes one layer** (taken in the capture phase and stopped, so the surface's
  ladder never peels a second); **the native back closes the top layer**, one per press (Android's
  back, the iOS edge swipe – the 05.10. rule «no entry behind the operational screens» stands when
  nothing is open: then back does what it did before); and focus goes back to the opener. The
  primitives carry it (`Sheet`, `Overlay`, `ConfirmCard`, `Menu`, `Popover`), and so does every
  **hand-rolled** container through `useLayer`: the Einsatz-Menü (`IncidentSwitcher`), the Karte
  menu (`useKarteMenu`), Ansichten (`MapViewsMenu`), `ComboMenu` (`Combo`, `PersonField`), the
  Gebäude card (`BuildingFloat`), the Messungen list (`ReadingsChip`), Ebenen (`LayerPanel`); the ✥ ⟳
  mode and a fanned pile join its Esc only; a running Wiedergabe («Zurück zu Live») and «Zeigen»
  (off) take theirs after every layer and every control with an Esc of its own, before the
  surface's ladder (`useEscapeMode`). They stay hand-rolled
  because a focus trap would break the map under them, not because their way out may differ.
  Bespoke beside them, each saying why in its header: the time wheel (`WheelPicker`, its own
  swallowing scrim), `DockInfo`/`InfoTip` (a tablet tap model), the admin `Select` (keyboard-driven,
  unportalled), the admin drawer. The **work sheets** that stand beside a live map – the `.ctx`
  editors (`CtxShell`), the Karte object sheet and its search / Gefahrgut sheets, the Karte's plan
  reader, the Passung dock – are not layers in this sense: a tap on the map is the next thing being
  worked on (it selects or deselects), so it acts. **Back = Esc** (UX pattern sweep 29.11.2026) for
  the `.ctx` editors, the Passung dock, the time wheel and `DockInfo`: each joins the back stack
  (`useBackLayer`) with the very close its Esc or ✕ runs, so the back peels the time wheel alone,
  not the sheet under it, and never leaves the app from an open object. The
  Karte object sheet, its search, its armed tool and its plan reader are steps of their own trail
  (`useKarteBack`), one per press. ⚠️ Not yet the admin drawer, `InfoTip` and `Select`. A new hand-rolled popover takes
  `useLayer`; copying the Gebäude card's old listeners is how the 16.11. outliers came about.
- **One look per overlay kind** (hill climb r35, 06.11.2026 – converged on what most of them
  already did). A **modal** dims the room with ONE scrim, `.ui-backdrop`'s rgba(20,28,40,.32) + 2px
  blur (13-incident · «ONE modal scrim» paints `.modal-backdrop`, `.mp-backdrop` and `.help-scrim`
  too; anchored menus and popovers have none). The one exception is the Verlauf drawer's
  `.journal-scrim`: a plain .48 dim without blur, so the map it is read beside stays sharp (an
  approved landing state). From 1920px (`--wide`) the drawer has no dim at all: it stands BESIDE the
  work (`Overlay · beside`), the map and the pages end left of it and stay usable, a press outside
  saves a typed correction and leaves the drawer open. A surface whose ladder used an Escape then
  says so (`markEscapeUsed`), otherwise the same key closes the drawer too. A **sheet or panel** is the
  sheets' material: `--glass` + blur, no edge, `--e4`, the one corner – or, where a panel is READ
  over a live map or plan (Verlauf, Hilfe, the Gebäude card, the Plan dock), that tone laid opaque
  over `--surface` (`linear-gradient(var(--glass), var(--glass)) var(--surface)`), never
  `--surface` itself (#232c3a at night beside the #141a24 sheets). Its head is the sheet title
  (`--sheet-title`, 16/800 ink), 16 from the top and 24 from the side, no hairline under it. A
  **menu or popover** is the menu shell: `--r-bar` over `--bar-pad`, opaque `--surface` + its 1px
  `--glass-edge` (out of the top bar: the bar's glass + `--glass-line` instead), `--e4`; facts in it
  that are read, not tapped, stand at a menu row's 12px text inset. A one-of-N row in a menu is a
  trailing ✓ (`Menu` · radio) in the choice blue, announced – `MenuPick` (a pick row in an action
menu) draws the same trailing ✓ and says «gewählt» to a screen reader, never a leading tick
(duck sweep ELEM.7, 17.11.2026) –, a pick-several row the checkbox. A pick-one LIST (PlanPicker,
«Checkliste wechseln») marks its current row with the wash and that trailing ✓, and no row wears
a › (a tap there only chooses); a keyboard / pointer highlight is the menu row's wash (LISTS.9). Every anchored menu and popover
  hangs ONE 8px off its trigger and keeps 8px from the screen edge, the bars' own distances
  (`lib/overlays` · `OVERLAY_GAP` / `OVERLAY_EDGE`, owner 13.11.2026 – menus hung 4px off, both
  kept 10 from the edge); one whose trigger sits inside a floating bar hangs 8px off the BAR
  (`BAR_POP_OFFSET`: the weather, the GPS caveat, the Gebäude dial).

Three rules the primitives own, so no surface re-answers them (18.09.2026):

- **What a surface IS on a phone — one rule, three shapes** (29.09.2026, owner: «rethink what is
  a modal and what a slide-up thing on mobile … ebenen, search, etc. should be a slide-up»).
  Pick by what the person DOES there, never by what was easiest to build: (1) a **tool or a
  list you work in while you look at the map / board / page** — Ebenen, the «+»
  chooser, a symbol's editor (`.ctx`), the composer, the Verlauf, the plan's
  Passung, every form and settings sheet — is a **slide-up bottom sheet**: flush with the bottom edge and both sides, over the bars,
  the ONE grab bar on top, pushed down to close (`useSwipeDismiss`; the head is the handle, and so
  is the body from its scroll-top — rows and buttons included, never a field, a slider or a map; sweep 28.10.2026),
  lifted by the keyboard (`keyboardLift`), the bottom inset paid by its last row. It rises by a
  transition, never a keyframe, and a pull catches it mid-rise or mid-snap; it leaves DOWN off the
  edge – from the finger after a pull, from rest after ✕ / backdrop / Esc – with its scrim fading on
  the pull (design pass 18.11.2026; `swipeDismiss` · `leaveBottomSheet`). It HUGS its
  content up to a cap that leaves the top of the map in sight, so it grows upward and its foot
  never moves under the thumb. Detents only where the surface has two useful heights (the
  `.ctx` editors' half ⇄ full). Modal (scrim, focus trap) when it asks for input that must be
  finished or abandoned; NON-modal (a clear `.mapctl-backdrop`, no trap) when it only changes
  what the map shows — Ebenen is non-modal on purpose. (2) A **decision
  that blocks** — a confirm, «Welcher Trupp?», a one-field ask — is a **centred dialog**
  (`ConfirmCard`, `Overlay` without `grab`): it is answered, not worked in. ⚠️ A red
  `danger` ConfirmCard stands ONLY in front of what nothing brings back (the delete rule,
  13.11.2026, [`undo.md`](undo.md) › One delete rule): a removal ↶ can take back acts at once,
  without asking first and without a toast (owner pick 28, 17.11.2026 – ↶ is the way back). A confirm
  that acts on ONE thing picked from a list of look-alikes names it right above its buttons
  (`ConfirmSpec.subject`; every close, reopen and Übung delete names its Einsatz by name and Zeit
  Alarmierung – `lib/einsatzSubject`, duck sweep LISTS.11, 17.11.2026). A confirm taller than the
  screen scrolls its BODY only: the title stands above it, the subject and the answers below it, so
  the focused answer never scrolls the question away and the button never stands without its
  Einsatz (UI sweep 29.11.2026). (3) A **short
  pick-one menu that belongs to its tile or chip** — Ansichten at the compass, the Einsatz-Menü,
  the Meteo chip, every `Menu` — is a **popover anchored to that control**. Three exceptions,
  each a rule: a page you READ (Hilfe) is full-screen, and a search that opens with the keyboard
  never lets the keys cover its results: TruppFinder hangs from the TOP edge, the Karte's search
  and Gefahrgut stand ON the keys (docs/karte-objekte.md · the phone's keyboard). **One caret
  rule** (duck sweep CONT.6, 17.11.2026): a sheet whose job IS the search opens with the caret in
  it (TruppFinder, the Karte search, PlanPicker «anderes Objekt»); a picker that shows its answers
  before anything is typed (the symbol Palette, `ComboMenu`) opens with the keys DOWN – a keyboard
  that opens by itself covers the very list it filters. ONE shape for the two kinds of search
  sheet is still open (top-hung vs. on the keys, it needs a mock). And a place you AIM
  on a map – «Standort auf Karte setzen» (MapPicker, owner 30.10.2026, mock 5A) – is full-screen
  on every width: the pin fixed in the middle, the map moved under it, the map's centre the pick,
  one ‹ back and one action, the attribution a closed ⓘ; a sheet over the wizard's sheet left a
  strip of map too small to aim in. A floating card
  above the bars (Ebenen was one until 29.09.) is none of the three: it cannot
  be pushed away and does not belong to its tile.

- **The keyboard is measured from the app's full height, never the live `innerHeight`**
  (18.10.2026). In the INSTALLED iPhone app a touch with the keys up makes iOS collapse
  `innerHeight` to the visual viewport (793 → 424, also in steps) and scroll the window by the
  rest, while the frame `position: fixed` is laid out in stays full height (the Karte's review
  rounds 9–10, docs/karte-objekte.md). `lib/useKeyboardInset` (`is-kb`, `--kb-inset`, `--jc-kb`,
  the root's `data-kb` and `--vv-foot`) and every `bottom:` placed from the frame's foot
  (ComboMenu's up-menus, HoldTargets, the toast lane) read `lib/iosKeyboard · fullViewHeight`.
  Safari tabs never collapse, so there nothing changes. Check: `e2e/einsatz-keyboard.mjs` (the
  composer, «Einsatzdaten bearbeiten», «Trupp anmelden» in the emulated installed app and a tab).

- **The keyboard goes first** (sweep 30.10.2026, owner: «the (x) of the card is an enticing
  place to close the keyboard»): while a text field inside a `Sheet`/`Overlay` has focus, the
  first ✕ or outside tap only blurs it (keys down); the next one closes. One gesture, one thing —
  the same rule `popoverGuard` applies to a dropdown over a sheet. The ✕ is found by its NAME –
  the frame's first button called «Schliessen» (`copy.closeDialog`), never by its class – so the
  composer's and the Verlauf's `.journal-x`, the Palette's `.sym-close` and a bespoke frame whose ✕
  calls `onClose` itself are covered (CONT.5, 17.11.2026); the non-modal `.ctx` editors and the
  Karte's search sheets spread the same handlers. Other controls, swipe-down, Escape and a mouse
  press act at once (`lib/overlays/fieldFirst`).
- **The keys of a text field** (duck sweep 17.11.2026, ELEM.8 + GESTURES.11; `lib/fieldKeys`):
  Return in a one-line field commits and puts the keyboard down (its key says «Fertig» –
  `enterKeyHint="done"` – and acts; a field whose Return sends or searches names that instead);
  **Esc keeps what was typed and leaves the field**, one-liner and textarea alike – like tapping
  away, nothing reverts (a typo is fixed with ↶). In a textarea Return stays a new line.
- **A finger slides through a menu** (sweep 30.10.2026; everywhere since round 18.11.2026): on
  touch, a menu-like list highlights the row under a SLIDING finger (`data-slide-on`, the menu
  row's `--blue-8` wash) and lifting on a row presses it (a checkbox row toggles, the menu stays
  open; a destructive row's confirm still runs); lifting elsewhere does nothing, a plain tap is the
  browser's. Worn by every `Menu`, the app menu (the Einsatz menu and home's «Einsätze ▾»,
  `menuSlide · appMenuSlide`), Ansichten and `ComboMenu`. A list whose content scrolls keeps
  its native scroll, a drag from a text field stays the field's (`lib/overlays/menuSlide`). A new
  hand-rolled menu wears it too (`attachMenuSlide(frame, rows)`). Left out on purpose: `ListRow`
  lists, Ebenen and the sheets – they scroll or switch, they are not pick-one menus.
- **A press look never stays where the finger has left** (round 18.11.2026): iOS keeps `:active`
  on the control a touch began on wherever the finger slides. `lib/pressRelease` (installed once in
  `main.tsx`) sets `<html data-press-left>` the moment the finger leaves that control's box or
  anything scrolls, and 02-base.css turns `--press` transparent until it lifts. So **every press
  wash is drawn from `--press`** – a press look of another colour would stick again. Every
  `:hover` stays gated on `(hover: hover)` (a phone has a sticky hover otherwise).
- **Copyable text** (design pass E2, owner pick 18.11.2026): the body is `user-select: none` and
  `-webkit-touch-callout: none` – a hold on a control must never raise a text selection. Every
  `input` and `textarea` is selectable again (02-base), and a READ-ONLY block whose words get
  passed on wears **`.ui-selectable`**: the Verlauf sentence (`.jr-text`) and its detail sheet,
  the Einsatz address on the Einsatz card, the Rapport's «Aus den Einsatzdaten» (Ort,
  Alarmmeldung), the Gebäude lines (`BuildingFacts`). Never on a row or a surface with a hold or a
  drag gesture (a Trupp row, a symbol, a chip): there the hold would start a selection instead.
- **A scroll body is `overscroll-behavior: contain`** (scroll sweep 15.11.2026): the body of a
  sheet or page (`.ip-sheet > .ip-body`, `.lc-body`, `.ctx-body`, the Verlauf, the Atemschutz
  `.body` / `.modalBody` / `.miniBody`, the Mittel, Anwesenheit and Checkliste lists) and every list
  nested inside one – it bounces on its own and never carries the flick on to what is behind it. A
  new scroller takes the same value, set on its own class. Two documented exceptions are `none`
  (no bounce at all): the Zeitplan's time axis and the Karte's search/Gefahrgut list. The home
  indicator's inset is the scroller's LAST padding, never the frame's (a frame's padding is a
  dead band the rows are cut at); the keyboard covers the indicator, so `is-kb` drops it. A head
  never scrolls with the body: the frame is a flex column, the head `flex: none`, ONE inner body
  scrolls (the composer's `.jc-body`). A sheet closes by a pull only while EVERY scroller between
  the finger and the popup is at its top (`overlays/swipeDismiss` · rule 2).
- **A sheet's footer row is `SheetFoot`** (`.ui-sheet-foot`, 26.09.2026): `Sheet` draws it for
  `footer`, and a bespoke frame whose footer is its bottom edge on a phone wears it (the Trupp
  form, the Mittel note, the Georef transfer). ONE rule in 15-mobile.css insets it on a phone —
  `max(20px, safe-area-inset-left/right)` and `16px + safe-area-inset-bottom` — at a weight a
  surface's own footer class cannot undercut; never inset a sheet footer per surface (the Trupp
  form's own rule lost to a later one and put its buttons into an iPhone's corners).
- **One menu row, one wash.** Every row `Menu`/`ContextMenu` renders wears `ui-menu-item`
  (+ `ui-menu-danger`), which carries the hover (`--blue` at 8 %, gated on `hover: hover`), the
  keyboard `[data-highlighted]` (a sliding finger's `[data-slide-on]` is the same wash), the `--press` wash and the `--r-ctl` row radius
  (13-incident.css · «ONE menu row»). The `Menu` and `ContextMenu` popups wear `ui-menu`: the
  shell and the row – 200–320px wide, `--tap` tall, 8px 12px, 14/500 ink, an 8px gap, a disabled
  row dimmed – are the Menu's own (13-incident.css · «THE menu shell and row», at zero weight); the
  admin's ⋯ menus too. A plain menu passes no
  class; a caller's `popupClassName` sets only a width or height (the print menus' 240, the Verlauf
  filter's 250), an `itemClassName` only what is its own (a grid, its glyphs) — never the shell,
  the type or what a press looks like. Two hand-rolled lists wear the shell by name and keep only
  their anchoring and width: the Einsatz-Menü (`.ip-menu`, its action rows `.ip-menu-act` are the
  Menu row) and the admin's listbox (`.adm-select-list`). Hand-rolled option lists (`.combo-opt`, `.pickOpt`,
  `.pp-row`, `.ip-ac-row`, `.lrow`, the Ansichten rows) match those values: 14/500 words, a 16px
  glyph, the `--blue-8` hover. An ⓘ in a menu – a row's or a locked device's foot – is the
  `InfoToggle`, never a row action.

## Split view: a page beside the Karte

From 2200px (`VERY_WIDE_QUERY`) a page opens LEFT and the Karte stays right of it, with one edge
between them. Below that nothing of it exists. The rules are `lib/splitView`, the state is
`lib/useSplit`, the edge is `SplitEdge`, the layout is `styles/21-split.css`.

- **The edge moves freely** between 1040px (the top bar's width) and what leaves the Karte 640px, less
  while the Verlauf is open. It holds a little at half; a double click or Enter goes there. Far past
  the narrowest page, letting go leaves only the Karte; near the screen's right, only the page, with a
  tab «‹ Karte» that brings the Karte back. A word at the edge says so before. Escape takes a drag back.
  The device keeps its width in px, or «half» (`lib/prefs · splitWidth`, `splitFull`); a plan always
  opens at half.
- **While it moves nothing in the workspace renders** (`useSplit · move`): the panes follow by CSS, the
  map keeps one size and slides, the page's own layout follows as often as a frame can afford it, and
  the messages are placed anew at the end. ⚠️ `--split-x`, `--page-w` and `--map-from` are not inherited:
  a new part that reads one joins the list in `21-split.css`, else it reads nothing.
- **A page takes the whole screen**, without an edge, in a Präsentation, the Wiedergabe, «Karte
  verknüpfen», while a Ziel is picked, and in the Zeitplan.
- **A page's breakpoint asks the page, not the screen**: `@container page (min-width: …)` in a
  stylesheet, `usePageQuery` (`lib/pageWidth`) in a component. `.app` is that container without a split.
  `@media` stays right for the phone, the pointer, and what stands over both panes. The build writes
  each such block a second time for a browser without container queries (`scripts/container-fallback.mjs`),
  which gets no split.
- **One keyboard**: letters, Escape and Delete act on the side tapped last; the other side's tools
  show no letters. A surface with its own window listener asks `keysFor(side)` first. The page keys
  (K, C, A, …) work from both sides, and ↶ is the one timeline of the Einsatz (`docs/undo.md`).
- **What floats stays in its pane**: the editor beside its symbol (`lib/besideObject`), the messages
  (`lib/stripPlace`, over the Karte, never over the page – where the Verlauf and an
  editor leave it no room it takes the Karte's whole width and the Verlauf starts under it). An open chip card (`useLayer ·
  throughBars`) lets a press on the other side and on the messages through and stays open; Escape
  reaches it only from its own side.
- **The Verlauf** is a third column from 3000px (`--third-column`); below it lies on the Karte.

## Buttons follow one spec

- **Buttons follow one spec – don't invent a per-surface variant.** Decided 2026-07-28 after a
  sweep found 12 label type combos, 6 disabled opacities and 8 stray radii for one role.
  - *The ✕ that closes a sheet is 36px with an 18px glyph, everywhere* (`.ip-x`, `.journal-x`,
    `.ctx-x`, `.sym-close` — one rule in 13-incident.css; it was 28/30/32): the `--ink-8` plate,
    the ordinary grey, never a filled «on», over a 44px hit pad. No exceptions since hill climb r35
    (06.11.2026): beside a 44px search field (Palette, Trupp finden) and in the
    Verlauf's head it is the same 36px plate, centred on its row – the 44px copies there read as
    a different button. It stands as far from the sheet's right
    edge as the title from its left (24 on a sheet, 16 where a frame pads 16: composer, Palette,
    Verlauf, the `.ctx` editors, Trupp finden; 12 on the Gebäude card). Where the body under the
    head is a row of plates that stand outside the text edge (Ebenen: the quick row and the
    tiles), the ✕'s plate ends on THEIR right edge instead (12 on the card, 20 on the phone
    sheet) while the title keeps the text edge – a ✕ 4px inside the row below reads as shifted
    for no reason (owner, 13.11.2026).
  - *The Verlauf's head is its title with the count, and ✕ – nothing else, on every device*
    (owner picks 25 B and 30, 17.11.2026). ▶ «Wiedergabe starten» stands at the LEFT END OF THE
    TIME RULER (`.jr-strip-row`, components/Journal): one button left of ✕ a stray tap put the
    running Einsatz into the past, and the ruler already means «jump in time». Worded where the
    row has the room – the tablet's «▶ Wiedergabe» – and the bare 44px glyph on a phone
    ([`phone-layout.md`](phone-layout.md)). No ruler (one moment, a search, a filter) means no ▶:
    the replay plays the whole picture.
  - *Radius – ONE corner (25.09.2026):* **every** rectangle is `var(--r-sm)` (12px) – button,
    field, status box, row, card, page card (tablet and desktop – a phone page has no card,
    [`phone-layout.md`](phone-layout.md) · «No page card on a phone»), sheet, dialog, message; `--r-ctl`/`--r-surface`/
    `--r-hero` are aliases of it, kept only as role names. Three exceptions, each a rule, never
    taste: (1) things under ~32px tall wear `--r-xs` (the same shape at that size) and map
    furniture, dots and avatars stay round – roundness is what tells map furniture
    apart from chrome; (2) a **floating container that hugs controls** (top bar, nav/tool bar,
    glass clusters, menus, docks) keeps ONE even gap all round – `--bar-pad` plus its
    1px border – and its corner is the controls' corner plus that gap, `--r-bar` (19px), so the
    curves run parallel like nested squares (the top bar had 7px above the pill and 11px beside
    it, and no radius could match both). **Every floating PIECE wears that corner too** (owner pick 20,
    17.11.2026: at 12px beside the 19px bars they read «too angular»): the floating row's tiles and
    chips (Objekt · Gebäude · Gebäude-Info · Messungen, the radar pill), the Eintrag FAB, «Zurück zum
    Rapport», the Folgen chip, the Tafel's page strip, the Karte's phone squares – phone and tablet;
    a MESSAGE is not a bar – it wears the one corner itself
    and its buttons sit `--msg-pad` inside with `--r-msg-in`; (3) the **parts of one control** (segments in `.useg`,
    the zoom buttons in their group) are the control's corner less their inset. No literal px
    radius above `--r-xs` (hairline ticks and handles aside); the old 10 · 14 · 16 · 20 · 22 scale put three corners on three neighbouring
    buttons and read as a mess.
  - *An item card's edge is ONE ring (UI sweep 29.11.2026):* a card in a page's list (a Material
    row, an Anwesenheit person, the «Anrückend» block, a Checkliste item, a Trupp card) is
    `--surface` with `box-shadow: var(--item-ring)` – 1px of `--glass-edge` outside the box, never
    a `border` (a ring takes no room, so a row moved from a border kept its size by 1px more
    padding). `--glass-edge` because it stands off both the card and the page ground more than
    `--border-soft` does, by day and at night. Only the Trupp card adds a lift (`--item-lift`, its
    `--e3`: the one live card). A hover sets the token itself (`--item-ring: 0 0 0 1px
    var(--ink-faint)`); a phone page switches it off ([`phone-layout.md`](phone-layout.md)).
  - *Messages – ONE surface, ONE lane (25.09.2026):* a toast, a mode's instruction (Gebäude
    wählen), a tool's tip and the hold-tip wear the same look (08-toasts.css · «ONE message
    surface»): the floating family's material (below — light by day, dark by night, never a dark
    pill on a light UI), ink 14/700 like a Meldeleiste row's `.ml-title` – ONE recipe, `--msg-text`
    (01-tokens), on the toast, the present-hint, the hold-tip, the GPS sentence, the Gebäude pick's
    bar, a Karte tool card's hint, a tool's tip, the «in der Nähe» banner, the map pick's address
    and the tag scan's lines (UI sweep 29.11.2026; a form's hint under its field is not a
    message and keeps `.ip-hint`) – the one corner, no outline of its own. A tone is the colour of
    the glyph the sentence leads with – never an edge, never a fill – from ONE tone map shared with
    the Meldeleiste (08-toasts · `--msg-tone`): a toast's `warn` is the strip's amber (a refusal, a
    partial result, a loss, a clock off – the act went through or was declined on purpose), its
    `fail` red with a trace of red in the pill (an act that did not happen, a job that broke). Red is
    a failure's only, so an act still under way (the print job queued or printing) leads with a
    neutral glyph (FEEDBACK.11, 17.11.2026). What goes away **by itself**
    shows a ✕ and a line that runs out with its time (lib/ui · ToastRow); what stays while its
    mode is on shows neither. A tap on the pill itself does nothing (05.10.2026): the ✕ closes,
    the action button acts, a sideways swipe throws it away (a finger on a pill holds its clock;
    a swipe the browser takes for a scroll springs back, and a press that travelled is never a tap
    on «Rückgängig»). **The toasts stand under the head, on
    every width** — **except on the Atemschutz-Link, which shows none at all** (30.10.2026, owner:
    «they just hide things»; `<Overlays toasts={false} />`): undo is the header's ↶ ↷, the sync
    state its mark, and its Meldeleiste keeps only the rows that block work (`meldungen ·
    linkShowsMeldung`), plus a refused act's row (`refuse()`, see the toast rule below) and
    «Kein Sicherungstrupp» (FEEDBACK.1, 17.11.2026). Where they stand (20.10.2026, owner:
    «all notifications appear at the same place: at the top
    cleanly below the main navbar»): where the Meldeleiste starts (92px; on a phone `--msg-top`, 4px under the bar), one 8px
    channel under the strip while one stands (`--ml-reserve` from its measured `--ml-h`, written on
    each element that reads it, never on `<html>` – `src/lib/laneVars.ts`), at the
    bars' own width on a phone (8px in from each side). From 1920px the strip's
    first row stands in the top row, right of the bar, and the further rows hang below it; the room
    is MEASURED (`lib/stripPlace`), and a strip that would lose words or meet a panel there goes
    under the bar as everywhere else. The toasts stand in that top row while no strip does, else right
    under the strip on its left edge (`useToastPlace`). Beside the bar both are a piece of the bar's
    row: its material, its height and its corner `--r-bar`, `--bar-pad` round their buttons; the strip's
    arrow and its swipe go left, into the bar (under the bar: up). A mode's instruction and a tool's tip keep
    the phone's foot lane (`--msg-lane-bottom`, 15-mobile), one `--float-gap` above THE floating
    row (below) – while a tool is out, above the highest piece of the tool stack, measured
    (lib/floatRow · stackLane, 30.10.2026) – never beside a piece of it. A repeat REPLACES (18.10.2026): a toast that can come again — per tap, per sync
    event, per timer — carries a `kind` (lib/ui · toast) and takes its predecessor's place instead
    of stacking on it; five Meldungen in a row once grew a column of pills up the screen into the
    composer's «Erfassen», and a confirmation never covers the next action. Every undo pill shares
    ONE kind by default (`UNDO_KIND`), and the stack never stands higher than `MAX_TOASTS` (3) –
    a new pill sends the oldest timed one out (see the toast rule below). A pill is ONE ROW (30.09.2026): the sentence wraps first, inside
    its column, and «Rückgängig» + ✕ stay beside it. The column has a floor of 10em (05.10.2026):
    only an action too wide to leave the sentence that much wraps under it, right-aligned. On
    the launcher the lane is the card's own column. There is no standing «Offline» row
    (removed 05.10.2026 — the amber bar with «Offline» under the name says it), and «Jetzt synchronisieren» is
    never offered while the device is offline. While a MODAL bottom sheet is open on a phone the lane stands ON the sheet, one `--float-gap`
    above its top edge (`lib/toastLane` · `useToastLane` → `.toaster[data-lane]`); only a sheet
    that leaves no room for a pill above it sends the lane to the top of the screen, never over
    the sheet's head. A PLACEMENT MODE (any armed map or plan tool, Messen, the Passung, the
    Karte's Punkt setzen / Gefahrgut) calls `usePlacementLane(active)` (lib/toastLane → `<html
    data-placing>`), which bounds the strip so the lane under it stays near the head; a new mode
    calls the hook, it never adds a selector to a list. While an armed tool's column stands beside
    the tool rail (tablet, laptop – it stands level with the rail's top, in the lane's band), the
    lane – Meldeleiste, toasts, the Plan's «in der Nähe» banner – ends 24px left of it and never
    moves it (ToolDock · `--dock-w` on the lane's pieces, lib/laneVars, 08-toasts; owner, Üben feedback 27.11.2026: the strip lay on
    «Freihand»); where the centred strip already clears it, nothing moves. The lane keeps a 220px
    floor, and a strip or toast lane of 440px or less takes the phone's rows: where the floor binds
    (an expanded rail on a window under ~650–800px) an unreadable alert would be worse, so only
    there it still reaches onto the column's edge. On the Karte the lane
    also clears the running-Einsatz strip. The Karte's «Auf die Karte tippen …» is a `MapHint` in the foot lane
    (components/karte/KarteApp), not a toast. No Meldeleiste row has a left edge (29.09.2026: the alarm's red
    bar first, then amber / blue / grey): a row's tone is its leading glyph's colour, so every
    `Meldung` carries an `icon`, except the handed-over board's plain question
    «Übernimmst du die Überwachung?». A row TITLE whose way in is the same
    move as the row's filled button (the Atemschutz «Zum Trupp» — `Meldung.onOpen.label` = the
    primary action's label) stays tappable but draws NO underline (`.ml-open.plain`, derived in
    `Meldeleiste · MeldungTitle`); the underline is only the signal where the title is the ONLY
    door. **Every row can be put ASIDE on this device** (owner, 24.12.2026: «no message is
    persistently there»): the arrow on the first row or a swipe towards the bar (up; left beside it) takes the whole strip into one
    sign in the top bar (`MeldungenSign`: the tone, «Meldungen» and the number), a tap brings it back.
    The Atemschutz alarm and the Notfall too; their tone, the OS notification and the other devices
    go on. A row comes back alone when it gets worse – a louder tone, or a new entry in its `facts`
    (`lib/meldungenFold`) – never by a timer. So the ✕ is only for ENDING a message, and a new row
    needs no «Ausblenden» just to get out of the way. A row that can get worse under one `id` names
    its `facts`; a surface that says the message itself sets `withheld`, it does not unmount the row.
    No sign in the bar (the Atemschutz-Link) = no arrow. A short title with ONE short button is
    `short`: one line on a phone. A button never repeats the glyph its row already leads with:
    **a message's buttons are
    THE button, word only** (button sweep SHEETS.4 + SHEETS.5, 17.11.2026) – the Meldeleiste's
    (only a busy loader takes the glyph slot) and the toast's «Rückgängig» alike, 14/700 framed at
    `--r-msg-in`; primary filled only in the Meldeleiste.
  - *The toast rule – only what is essential (17.11.2026, owner: «toasts are really only used for
    things that are essential – not spamming the UI»; narrowed by owner pick 28 the same day):*
    **a toast is for what the operator must know NOW and cannot see where they are looking – or
    the one tap back when nothing else on screen can undo it.** Five things earn one:
    the confirm-with-undo of an act just done **that the top bar's ↶ cannot reach**
    (`undoToast`: an «Alarm aktualisiert», a record outside the
    workspace undo – a Verlauf patch, a Wiedervorlage, a Trupp's Leitung unlinked, the plan's
    Massstab, the Rapport poster's rows, an Objektbesuch, a device reset, the alarm opt-out); a
    failure after the operator's own act, saying the state it leaves; a refusal the tapped control
    cannot show itself – where the Atemschutz-Link can refuse the same act, through `refuse()`
    (lib/meldungenRefusal): the warn toast, and on the Link, which has no toasts, a Meldeleiste row
    until its ✕ (FEEDBACK.1); a loss nobody else reports (a draft, a file, an open georef point
    dropped) and what happens out of sight (a Passung copied onto another sheet); a live job the
    operator waits on (the print chain). **Never a toast:** an act the top bar's ↶ «Rückgängig»
    takes back just as easily (pick 28) – deleting, moving or editing a Linie, Fläche, Symbol,
    Form, Notiz, a Tafel page or row, a Geschoss, a Gebäude, a Trupp («Entfernen», «Nicht
    eingesetzt», the Notfall), a Zeitplan shift or band, an Anwesenheit row or block, a Mittel line,
    a Beilage, a Pendenz «Erledigt», a Leitung end let go, a bond undocked: the object leaving the
    screen is the confirmation, and the ↶ names the step (`lib/removal · removedText`); an act the
    operator just CONFIRMED in a dialog or sheet (Einsatz abschliessen, endgültig löschen,
    abmelden, «Kopieren nach …») – the screen moving on is the confirmation; a success the screen
    already shows (a row appeared, a lamp turned green, a sheet closed on its result, a stepper
    shows the number – the composer closing IS «Eintrag erfasst»); a standing state (offline,
    catalogue missing, read-only tab) – that is the head chip, the Meldeleiste or the empty state;
    a safety warning – the Meldeleiste, it stays until it is resolved («Kein
    Sicherungstrupp»); a refusal inside an open form – inline at the field, `form-warn` (the composer's
    attach row, the wizard's «Hier»); background news (a merge) – two stay by owner pick:
    «Aktualisiert – v…» once per version, and «Wieder bei …» on a return (mock j8-5). A loop never
    toasts per item; what can fire again carries a `kind`.
    Busy inside an open sheet = loader + word; an act's failure there = a toast, the sheet stays
    as it stood (inline only for a LOAD that failed). Test: would the operator be worse off if it
    never appeared – with ↶ one tap away? If not, it goes. **Every «Rückgängig» comes through
    `undoToast`** (lib/ui): one neutral tone (never green), one button, one guard, and a glyph that
    names the act – 🗑 removed, ✓ taken or ticked, ↶ anything else. Since an undo toast stands only
    where ↶ cannot reach, nothing is undoable twice. Undo pills replace each other unless the pill
    is the act's ONLY way back and must not be pushed out (the Alarm take, a device reset, a
    Verlauf patch), which brings its own `kind`. A merge that took ↶'s own step is said at the
    NEXT ↶ press, at the button (`IncidentWorkspace · pressHistory`).
  - *ONE floating family, ONE floating row (26.09.2026, owner: «everything has the same shape,
    colour, padding»):* every small thing that floats over the Karte or a Plan — the messages
    above, the plan's chips (Objekt · Gebäude),
    «Zurück zum Rapport», the Karte's radar pill (components/WeatherLayer: in the Karte's one
    bottom-left chip row after the Gebäude chip – on a phone it is the piece in that row that
    gives way) and the Eintrag FAB — wears `--float-*` (01-tokens): the bars' glass with
    their `--glass-line` edge as an INSET ring and `--shadow`; ONE row height `--float-h` (a --tap
    button + `--msg-pad` all round = 52px) – and on the BOTTOM LINE the bar's height, `--line-h`
    (owner pick 21, 17.11.2026: every piece there – tiles, chips, the FAB, a dock, ✥ ⟳, the view
    bar – ONE baseline and ONE height: the phone's bars' `--rail-h`, the tablet's view bar
    `--view-bar-h`; the tablet's «Gebäude | Gebäude-Info» stood 52 beside the 70px bar); the bars'
    corner `--r-bar` on a piece, the one corner on a message; 14px before the glyph; 16px glyphs. A
    STATE is a glyph colour inside it — the chip's lamp, a toast's leading icon, the object chip's
    amber ⚠ — never an outline (the Massstab chip wore a blue ring beside its green lamp); «open /
    armed» is LIT – the `--here-fill` plate in `--on-here` ink (`.wb-scale-chip.arm`, owner pick M4 B,
    18.11.2026: the blue wash it wore until then read as «still standing there» on the iPhone), and a
    chip that toggles a card above it (Gebäude-Info, Messungen, Personen) adds ⌄ in its corner. «Not yet» is GREY (29.09.2026): a plan with no
    scale and no link shows a grey lamp, never red (red = danger, act now; an unlinked plan read
    as a picture is not an emergency). **A chip's trailing cue says its job** (duck sweep ELEM.3,
    17.11.2026): a lamp = opens the Plan sheet, a › = goes somewhere (the object picker, a
    building face), a ✕ = stops a mode; a piece with no job is a READ-OUT – a
    `<span>`, `.wb-chip-ro`: the material, regular weight, the secondary ink, no cue, no hover
    (the Karte's «Auf dem Gerät» status beside «‹ Zurück» is one). And ONE chip says it (sweep 28.10.2026 #8, owner pick «B's
    bar + A's sheet»): the Plan's row has no Massstab or Karte pill — the Objekt chip (on the
    Gebäude: the building chip; street and number only on a phone) carries ONE lamp, the worse of
    link and scale (`planScale · planFactsTone`; an unlinked plan's grey does not drag a hand
    calibration's green down), and a tap opens the Plan sheet (`components/PlanFactsSheet`):
    the Objekt row with its switch, «Karte» with the Passung's actions inline or «Karte
    verknüpfen» (the link glyph, never the locate crosshair), «Massstab» with its state and
    «(Neu) kalibrieren». Calibrating is a MODE OF THE MESSEN DOCK (M13 A, 17.11.2026, owner: «do
    everything in the sidebar»): «Massstab» (the `scalebar` glyph) lit beside «Strecke» / «Fläche»,
    «Messen» lit on the rail, however it was entered (the Plan sheet's row, Messen's panel, the
    tile, and Messen itself on a plan with no scale, rare-user r4: «Strecke» / «Fläche» wait
    until there is one); «Strecke» / «Fläche» go back to measuring, «Abbrechen» stops. No «Leeren»
    in this mode (the phone's row fits 360px): the length dialog's «Abbrechen» goes back to step 1,
    which is how a wrong point is taken back. What to tap STANDS in the dock's ⓘ card while «Massstab» is lit
    (`DockInfo · open`): the three steps, one per line, a done one reading ✓; the dock then draws
    no ⓘ tile. No pill, no line at the bottom – the row keeps its chips. The length
    dialog opens EMPTY – only a length typed earlier in the session is offered – and, when
    «Massstab» was lit by Messen itself, first says why («Dieser Plan hat noch keinen Massstab …»);
    a calibration goes on to «Strecke», and «Massstab kalibriert» carries «Rückgängig», which
    restores what the plan had (C9). A Tafel photo page: [`board-templates.md`](board-templates.md#foto-seiten-05122026) ›
    «Foto-Seiten». On a phone the pieces stand on ONE baseline,
    `--float-bottom` (15-mobile): `--float-gap` (8px) above the highest bar (nav bar · Rapport tab
    strip · tool bar · a tool's option dock), 8px from the screen's edge and from
    each other. The FAB is a `--line-h` square in the bars' corner (round until 16.11.2026, owner:
    «match the corner radius of the other things»; r12 until pick 20, 17.11.2026), «Eintrag» under its glyph like a
    worded tool-bar tile (the 22px glyph flush on the 11/700 word, centred) – and, like every word of
    the floating row and the top bar's actions, gone with «Beschriftung der Werkzeugleisten» off
    (owner, Üben feedback 27.11.2026; the floating row ignored the setting until then) – on that baseline; `--fab-safe` is its width + the gap. On a
    phone EVERY piece of that row is such a tile (button round 17.11.2026, owner pick 12C): the
    chips (`.wb-tile`) and the Karte's squares too, the lamp or › at the tile's corner, a long word
    cut inside a tile capped at 136px – the street on the Objekt tile is spelt out, uncapped
    ([`phone-layout.md`](phone-layout.md) › «The phone's floating row is TILES»); the tablet keeps them chips. A new piece in that zone joins the family and
    the row (and the `--float-row` `:has` list) — never a height, material or offset of its own.
    The map's attribution ⓘ wears the family's MATERIAL only (03-map, 04.11.2026): a round 24px
    plate at the 16px inset (32px until 05.11.2026, owner: «small and quiet»), its outline glyph in
    theme ink, a --tap pad for a finger – a credit, not a piece of the row.
    The Meldeleiste hangs from the top and ENDS where the message lane starts (`--msg-lane-bottom`,
    08-toasts · phone `.ml`, 08.10.2026): one `--float-gap` above the floating row, or the highest
    bar when the row is empty. Past that it scrolls. It never runs under the FAB or a bar. Four
    rows put «Jetzt aktualisieren» under the FAB.
  - *Type:* two sizes, two weights. `12.5px/700` compact (toolbars, docks, dense rows, chips),
    `14px/700` standard (sheet footers, form + page actions), and `800` **only** on the single
    action of a surface (Kontakt, Speichern, Senden). Nothing else.
  - *Two materials, by what the thing IS (29.09.2026, owner):* everything that floats over the
    Karte or a Plan — the floating row, Ebenen, the Ansichten menu, the context
    panel, every sheet — wears the **floating family's material**: `--float-bg` + `--float-blur` +
    `--float-edge` (or the sheets' `--glass`), light by day and dark by night, with theme inks
    (`--ink`, `--ink-dim`, `--ink-faint`, `--fill-soft`) — never a frozen `rgba(255,255,255,…)`. Every popup
    OUT OF THE TOP BAR wears the bar's own glass (`--glass` + blur + `--glass-line` + `--shadow`):
    the Atemschutz head detail and the Meteo details (30.09.2026:
    `.tb-weather-pop` wore `--surface`, a lighter slate than the bar at night).
    **The blur is `--float-blur`, never its value** (`styles/paintCost.test.ts`) – the bars, and
    the sheets, dialogs and cards on `--glass` too. A literal `blur()` stands only where the
    background is see-through, so the blur shows: the scrims and the capture view's 88 % heads,
    each on the test's allow-list with its reason. The token is `none`
    in both themes: the glass is solid – `--surface` by day (owner pick, 27.11.2026: at 90 %
    without the blur map labels read through the top bar) and `#141a24` at night (owner, 30.11.2026:
    at 97 % the streets ghosted through the Karte's search field). The token stays for a re-themed
    deployment with a see-through glass. ⚠️ Without the blur a bar is no longer the containing
    block of its positioned children: a bar that hangs an ABSOLUTE child must be positioned
    itself; a FIXED child counts from the viewport, so it must not depend on the bar
    (`.wb-join` drops its blur while its fixed Gebäude card stands).
    **Nothing is dark by day**: the last exception, the Trupp marker's action bar (`.wb-pill-acts`,
    `--ink-fill`), docks at the foot in the ✥ ⟳ bar's glass on every screen since 18.11.2026
    (phone-layout.md); a new surface that is dark by day is a bug. **Tool docks wear the floating material too** (`.wb-dock`, 20.10.2026, owner: «why do we
    have a dark sidebar in lightmode?» — the phone's bar since 01.10., every dock since): Messen
    and every tool-option dock on the Karte, the Einsatz map and the Plan/Skizze, phone and tablet,
    wear `--float-bg` / `--float-blur` / `--float-edge` and theme ink, including their controls.
    Their controls follow **the colour table** (below): bare at rest, a toggle that is ON
    (`.wb-dock-tog.on`, «Mehrere», the Messen mode) the `--sel` fill, a picked width/line style the
    selected wash, the grey plate on the ✕ alone (opaque, so the sticky ✕ hides what scrolls under it).
    **«Armed» is one look** (duck sweep ELEM.1, owner 17.11.2026): an armed tool or mode – the
    rail's tool, the selection bar's ✥ «Verschieben» / ⟳ «Drehen» – is the ink pill (`--here-fill`,
    role 3 below); at rest the bar's two grips are bare like Ebenen. **The ✥ ⟳ bar is a bar
    of tiles like every other** (button sweep CHROME.2/.9, owner 17.11.2026): glyph 22 over the word
    11/700, 46px on a phone and the view bar's 56 on a tablet, on the view bar's baseline
    (`--view-bar-h`), worded by «Beschriftung» exactly like the dock – the word never changes with
    the state; on a phone it is the dock row's twin and stands in the TOOL BAR's slot, which the
    tool bar leaves while it shows (owner pick 21, 17.11.2026 – in the dock's slot it floated a bar
    over an empty gap). The ✓ is
    `--btn-primary`. No dock carries a line of text, on any surface or width (20.10.2026, owner:
    «Remove the line. I don't think they add any value.»): a tool's instructions are its ⓘ.
    One exception: a tool whose use is a fixed sequence of steps opens its ⓘ card by itself and
    draws no ⓘ tile (`DockInfo · open`) – calibrating the plan's scale, rare-user r4 17.11.2026.
    **The armed tool's name is the dock's FIRST tile** (`ToolDock · armed`, `.wb-dock-name`; owner
    picks 14 + 15, 17.11.2026 – it was a pill at the bottom centre from 23.10.2026): the tool's
    glyph (a symbol: its own drawing, a Form: its preview) over its short name («Linie», not «Linie
    · Freihand» – the lit toggle says the mode), the dock tile's anatomy with NO fill, no hover, no
    press, no pointer events – a readout, not a control; its name is its accessible name. Every
    dock but Messen's leads with it, on the phone's bar and the tablet's column alike, so a dock
    reads [name · options · ⓘ · ✕] (tactical-objects.md · «The armed tool's readout»). A symbol has
    a dock of its own for it: [Unfall · Mehrere · Abbrechen].
    The sticky close button has no masking shadow: a solid surface patch mismatches the glass.
    The blank Tafel offers no Messen on a phone; map and scaled plans keep it. The Ansichten
    popover closes on a tap beside it and that tap does nothing else, on every width (Overlays ·
    the way out of a layer, 17.11.2026 – it used to let the pressed control act).
  - *Height is a separate axis* – `--tap` (44px) by default, 48–50px for a card's main action.
    The 12 type combos happened because people enlarged the *label* when they wanted a bigger
    *target*; raise the height, not the font.
  - **The colour table** (owner pick 22, 17.11.2026 – ONE grammar for every bar, dock, tile and
    chip; the sentences below fill it in, they never contradict it):

    | Look | Token | Means | Examples |
    | --- | --- | --- | --- |
    | bare | none – the bar's glass shows | a tile at rest | a rail tool, Ebenen, ✥ ⟳, a dock toggle that is off, the dock's ⓘ |
    | ink fill | `--here-fill` / `--on-here` | where you are · what is armed · a floating chip's card is open | the nav item of the page, the armed tool, an armed ✥ / ⟳, a Trupp tab, the open Gebäude-Info (M4 B, 18.11.2026) |
    | blue fill | `--sel` / `--on-sel` | an option that is ON | «Mehrere», a filter that narrows, a segment, a choice chip |
    | blue wash | `--sel-wash` + `--blue-strong` | its menu / panel is open | open Ebenen, the Ansichten compass, a Menu trigger while up, the ⓘ open |
    | grey plate | `--dock-control-bg` | the way out – only | the dock's ✕ «Abbrechen», the ✥ ⟳ bar's ✕ «Schliessen» |
    | red | `--red` / `--del-*` | delete · alarm | THE delete look, a Notfall |
    | amber | `--amber` | warning · the second axis | a hazard, a geometry's second axis |
    | green | `--green` | present · done | «anwesend», a lamp that is right, a done step |

    A new control finds its row here; a plate on a resting tile, a blue that is not «on» or «open»,
    or an ink fill that is not «here» is a bug.
  - *Colour:* the primary fill is `var(--btn-primary)` (+ `--btn-primary-hover` /
    `--on-btn-primary`), never `--ink-fill`/`--blue`/`--accent` directly. **Red never fills an
    action** – it means danger/delete only. Amber = warning but not critical; red = danger,
    broken, act now; grey = normal status and in-progress. **Blue means «chosen» and nothing else**
    (style sweep T2, owner pick A, 15.11.2026): a filled `--sel` or a `--sel-wash` marks the
    SELECTED thing (and the «open/armed» wash). A text link is ink (an `<a>` keeps its underline),
    a text action is the neutral `<Button>` or a `.row-go` row («Alle zeigen»), a
    count is `--ink-dim`, a decorative glyph or bullet `--ink-dim`/`--ink-faint`. A drawing's own
    colour (the Messen/Massstab path, the edit handles) is not chrome and keeps its blue.
  - *Text on colour (23.10.2026, sweep G.2/G.4–G.6):* a hue as TEXT or a small glyph is its
    `-strong` tier – `--red-strong`, `--green-strong`, `--amber-strong` (green and the last
    plain-hue words and clocks since the UI sweep of 29.11.2026: plain `--green` is 4.4:1 on
    `--surface` by day and 3.7:1 on the «anwesend» tint); the plain hues fill and stroke, and
    colour only the few listed marks below. A word on an `--amber` fill is `--on-amber` (dark in both
    themes – white on amber is 2.5:1 by day), on the other hues `--on-fill`. A green or red fill
    that carries a word or glyph is `--green-fill` / `--red-fill` (24.10.2026, sweep Q1: a touch
    darker than `--green` / `--red` by day, the hue itself at night); the plain hues stay for
    dots, lamps, edges and tints. The three ink tiers and these fill pairs clear 4.5:1 in both
    themes; `src/styles/tokenContrast.test.ts` measures them from `01-tokens.css` and also fails
    on a control filled with `--ink` (that is `--btn-primary`'s job – `--ink` glares at night), on
    a labelled rule filled with the plain `--green` / `--red`, and on a rule whose `color:` is a
    plain `--red` / `--green` / `--amber` / `--blue` – unless its role is listed there as one that
    passes (a glyph of 20px and more at 3:1, a status dot, the map pin, a drawing's handle), each
    with its reason. Plain `--blue` passes as a word on `--surface` and the day `--glass` (4.6:1),
    not on `--canvas-bg` (4.1:1), its own tints or the `--blue-8` row wash (4.0–4.2:1): there it is
    `--blue-strong` (UI sweep follow-ups, 29.11.2026).
  - *Disabled:* `opacity: var(--disabled)` + `cursor: default`. Never inline the number.
    **A save that cannot save YET is never natively `disabled`** (UX sweep F2, 20.10.2026; the
    Trupp form since 02.09.): it is `aria-disabled` (the same dimmed look, `.ip-btn[aria-disabled='true']`
    – the time wheel's «OK» is a `<Button>` too) and its tap calls `lib/pointAtField` on the field it
    waits for — ring, scroll only if out of view, focus — instead of swallowing the tap. A press
    already in flight (`busy`) stays natively disabled.
  - *Selected – three roles, one look each (28.09.2026, owner: «all buttons have different
    selected states» — the Trupp form alone wore four: ink outline, blue ring, ink fill, blue
    segment).* (1) A **choice** — a segment, a chip, an option tile, a toggle chip, single or
    multi — is `--sel` filled with `--on-sel` text and `--sel-shadow` (01-tokens), whether it
    sits in a Segmented track, stands as chips (the Segmented's ≥5 mode too, in THE `Chip` skin –
    the `--ink-8` wash, no edge, the one corner: sweep 29.11.2026 #12) or is a module's
    own class – best a real `Segmented` (13.11.2026, owner M5: the Linien-Editor's «Linie» stood
    as a grey wash right under the blue «Abschluss»; it and the Form's «Strichstärke» are
    `Segmented` now). (2) A **row** in a list or menu (a combo option, a picker row, an option card
    with a radio mark) is picked by `--sel-wash`, never filled — a filled row is a slab. **Nothing
    else rides on the wash** (29.09.2026): no ring, no recoloured read-out; a count keeps its own
    ink (an open count is amber on every row, current or not — `.group-choose-count.open`); a ✓
    may stay as the cue that is not a colour. (3)
    **Where you are** — the nav rail, the armed tool (and the bar's armed ✥ / ⟳), a Trupp tab — keeps the ink pill
    (`--here-fill` / `--on-here` in every bar: = `--ink-fill` by day, a lighter plate with a white
    glyph at night, 05.11.2026): a place, not an answer. A chip whose tone IS its meaning (the composer's
    Auftrag/Sofort) fills in that tone, same shape; colour swatches keep
    their ring (their fill is the colour). Never an outline-only «selected», never `--ink` as a
    choice fill (at night it is the primary button's light grey).
  - *Primary (28.09.2026):* the single action of a surface is `--btn-primary` / `--on-btn-primary`,
    14px/800 — never `--blue` (blue is «chosen», `--sel`), never `--ink-fill` directly (at night it
    is a 1.14:1 patch on the sheet), never green. The tool dock's ✓ (`.wb-dock-go`) is THE
    primary too, since the dock is light by day (20.10.2026). The documented green «go» (`<Button variant="go">`, Atemschutz «Eintritt») is a
    tone, not the primary, and stays. The Trupp marker's action bar (`.wb-pill-acts`) is all
    neutral wash (29.09.2026): no green «Zum Trupp», no blue «Position markieren». A door to a page
    wears that page's nav glyph («Zum Trupp» = the Trupps stopwatch, never ⚠); the join
    («Atemschutz-Trupp») wears `link`. Three buttons, four while the marker hangs on something (rare-user round 2, owner pick M12 A,
    17.11.2026): ONE Trupp button that changes – «Zum Trupp» on a linked marker, «Trupp» (the join;
    the bar's short word for «Atemschutz-Trupp») on a loose one, never both – then «Markieren» (the
    bar's short word for «Position markieren»; full words as title / label), then «Lösen» while the
    marker hangs on a Leitung, a symbol or both – one tile cuts every bond (round 18.11.2026 evening,
    owner: «always show the unjoin button» – in sight, never in «Mehr»; on the card it cut the name), then «Mehr». «Mehr» rows carry glyph + full word:
    Atemschutz-Trupp (re-point, linked only; the row swaps the menu to the join list) ·
    Bearbeiten (rename, loose only) · Spuren (✓ while shown) · the original (mirrors) · the delete
    rows, last (the marker alone plain, the Spur rows danger). «Mehr» is drawn only with a row.
    Same on phone and tablet, one row at 390 px. «Beschriftung» only changes the look: on, every
    button wears its word under the glyph (like the rails); off, the SAME buttons as bare glyphs.
  - *Delete (28.09.2026, owner pick A):* a destructive action is THE delete look — `--del-ink`
    (red-strong) text, a `--del-edge` (red 40%) border, the surface it stands on; the bin and the
    word, always (owner, button sweep SHEETS.1, 17.11.2026 – the symbol panel's bin SQUARE went;
    a confirm's answer that removes carries the bin too, `ConfirmSpec.bin`, while a danger answer
    that removes nothing – «Abmelden», «Trotzdem abschliessen» – stays a word). A bin at the end of a ROW — a time
    block, a Rapport line or Beilage, a saved Ansicht, an admin record — is the quiet grey glyph
    instead (an `<IconButton>` in `--ink-faint`, its neutral hover)
    (21.10.2026, owner, UX sweep F4/A3): the row is the context, and the admin ones ask first, their
    armed answer («Löschen», never a bare «Ja») wearing the delete look. Red never fills it (`.btn.warn`,
    `.ip-btn-danger`/`.ip-btn.danger`, `.adm-danger-btn`,
    the audio player's marker row `.ap-row-del` all wear it; `.btn.warn-solid` is gone). ✕ only
    ever closes or clears — a ✕ that deletes is a bug. **Red is for what nothing brings back**
    (duck sweep ELEM.11 + FEEDBACK.2, 17.11.2026): a STOP or a cancel – «■ Beenden» a
    Präsentation, «Standort nicht mehr teilen», a print job's «Abbrechen» – is the neutral
    `Button`, its ■ or ✕ carrying the act; an undoable removal on a choice card (an unused
    Trupp's «Entfernen», a Geister-Spur's «Spur entfernen») is a plain answer, never `altDanger`. The audio player's in-place editors are the
    ✕ `.ip-x` + ✓ primary icon pair (36/44).
  - *Close:* every sheet/dialog ✕ IS the global `.ip-x` look (36px, 18px glyph, grey fill) and is
    named «Schliessen» (`copy.closeDialog` – the name, not the class, is what «the keyboard goes
    first» finds); a centred dialog without a footer «Abbrechen» («Welcher Trupp?») has one too;
    a module class may position it, never restyle it. 44px only beside a 44px search field
    (Palette, Verlauf search, TruppFinder — `.x:global(.ip-x)`). The armed material keeps its
    on-ink ✕ (`.wb-dock-x`), and it stands at the dock's END (27.10.2026, owner: «X on the right
    everywhere»): the phone's tool pill reads [options · ⓘ | ✕], sticky at the right while the bar
    scrolls; the tablet's column keeps it at its head, the column's top-right corner
    (`ToolDock` renders it last, CSS `order` lifts it in the column). Ebenen wears `.ip-x` (`.lc-x` only places it). A
    menu has no ✕ row and no lone ⓘ row (29.09.2026): its tile toggles it and a row or a press
    elsewhere closes it; an ⓘ sits at the END of the last row and opens its sentence under that
    row (Ansichten).
  - *Close and commit (13.11.2026, owner, M7 C: «keep the X as generic closing and finishing if
    something is actually done, and otherwise, "would be destroyed" is fertig»):* ✕ means «zu»
    everywhere, and closing with ✕ never loses anything (a «Speichern» sheet saves what was typed on
    any close, Editor sheets above) – a card, a sheet, a tool dock, a mode bar,
    the Passung (its points save as they are placed, so its exit stays ✕ «Schliessen» also once a
    fit stands; «Deckung prüfen» closes with ✕ «Schliessen» too). **«✓ Fertig» exists ONLY while
    something is being made that a close would throw away** – a Punkte-Linie, -Fläche or Wand
    being drawn: there it is THE way to commit, the dock's one filled tile (`ToolDock` · `go`). The
    dock follows the rails (round 2b; the phone's row too since round 15.11.2026 #2): «Beschriftung
    der Werkzeugleisten» on, EVERY item wears its word under its glyph («Abbrechen», the modes,
    «Fertig», «Info»); off, every item is a bare glyph – never a mix. Its glyphs are the bars' 22px
    on both devices (the phone's row wore 18 until CHROME.8, 17.11.2026).
    A dock item has a word by type (`ToolDock` · `DockItem`); there is no wordless item. A word that
    does not fit a tile (the tablet column's ≈74px, the phone's «+» tile) gets a short tile word of
    its own – a `…Short` copy key, the item's / tool's `short` – and the long form stays its title and
    accessible name: «Mehrere» for «Mehrere platzieren», «Sperrkreis» on
    the «+» tile (round 15.11.2026 r2). Never an abbreviation with a dot. The «Linie offen» pill at the
    draft's last point steps to the point's left rather than lie under the dock (`OpenPill`). The dock's ✕
    / Esc leave the draft through `settleDraft` (a committable draft is asked about – «Speichern ·
    Verwerfen · Weiterzeichnen» – never silently dropped). So one exit per state: a SELECTED
    object's is its editor card's ✕, and the `SelectionBar` carries no «Fertig» beside it; only a
    Mehrfach group, which has no card, gets a ✕ at the bar's end. A single native object gets
    «Duplizieren» there instead (a worded tap, ⌘D's touch twin – rare-user F18, 17.11.2026).
    **In a bar or a dock the ✕ is a
    tile of that bar** (button sweep CHROME.4, 17.11.2026): the dock's ✕ look, «Abbrechen» – or
    «Schliessen» on the selection bar – under it by the same setting; `.ip-x` is for sheets and
    cards, a message keeps `.ml-x`. The ✕ ENDS every dock – the phone's bar and, since T2 (owner
    pick 15, 17.11.2026), the tablet's column too, sticky at its foot (it stood at the column's head
    until then): the armed tool's name leads, the way out closes. A symbol's dock is [Unfall ·
    Mehrere · Abbrechen] – the same controls a Form's dock carries. Every armed state has a visible ✕ and its name tile – the Karte's «Punkt setzen» too. Text editors' in-place ✓ (a Notiz, a box label) commit
    typed text and keep their ✓.
  - *Cancel (28.09.2026, owner pick A):* «Abbrechen» in a footer is a FRAMED `.ip-btn` 14/700 at
    its word's width, never a ghost word; the primary takes the rest of the row, same height (on a
    phone `[role=dialog] .ui-sheet-foot > .ip-btn.primary` flexes).
  - *A label never leaves its button* (30.09.2026, owner: «fix this» – a door's label ran out of
    its tile over «Zentrieren»). A tile in a row whose share is fixed (`flex: 1 1 0`) cuts its
    label with an ellipsis, with the whole label as the button's name. A rotation reads in whole degrees; ± from a hand-turned angle snaps to the next
    15° mark (`Stepper · snap`).
  - *Text actions (28.09.2026, owner pick A):* no bare blue word as an action. A verb that ends a
    row makes the WHOLE row the button — `.row-go` (13-incident): ink text, the verb in
    `--ink-dim` 12.5/700 + a 16px `chevron`, one press wash, ≥44px, `aria-label` «Verb: row text».
    A fact that jumps is ink + the 16px `chevron` icon in `--ink-dim`, never a typed › (DrawEditor's
    `.de-conn-name` + `.de-conn-go`, the Verbindungen rows' `.ctx-conn-go`; the Atemschutz
    card's jump chips, `.factGo`, carry a `chevron` in `--ink-dim`); anything else is a framed
    compact button (`.wb-nearby-switch`).
  - *Fields, titles, eyebrows, warnings — one look each (28.09.2026, owner: «remove what
    contradicts»).* (1) **Focus** on anything you type into is `--focus-edge` + `--focus-halo`
    (01-tokens), the `.ip-field` look: a half-blue edge and a soft 3px halo. It is never solid ink,
    solid blue, a blue wash or an underline. A borderless field draws the edge as an inset ring
    (`box-shadow: inset 0 0 0 1px var(--focus-edge), var(--focus-halo)`). Where a box wraps a bare
    input (a search pill), the BOX takes it (`:focus-within`) and the input wears nothing. (2) A
    **sheet or dialog title** is `--sheet-title` (800/16, `--fs-3`). The page head's `--head-title` (19; 16 on a phone) is
    for surfaces, so a sheet never out-shouts the page it opens over; a card head (Ebenen)
    is that sheet title without a leading glyph. A **field label** is
    `--field-label` (700/12.5, `--fs-1`) in `--ink-dim`, sentence case – THE `.field-label` class
    (13-incident; an `.ip-field`'s label span gets it by place), worn in markup or composed `from global`. A **typed field** in a sheet
    or a page is THE typed field (`.ip-field input` / `.ip-input` / `.ip-textarea`, 13-incident; the
    QR-Bogen's `.cv-input`, every `ClearableInput`, the presenter's name, the rename fields of an
    audio row and of an Ansicht, and the feedback message wear it): white `--surface`, 1px `--glass-edge`,
    16/500, `--tap` tall (UI consistency sweep, 29.11.2026 – the wizard's address stood 47px over a 44px
    field, the Rapport's fields were 400, the QR-Bogen's and the time field's edge was the white
    `--glass-line`). A variant changes only its layout (the address field's action pair, a textarea's
    inset), never the box or the type. In a map panel the field is the panel's recessed grey
    (`--fill-soft`, one `--border` edge – `.kv-val`, `.de-input`, the note fields). **Every one-line
    typed field is `ClearableInput`** and shows THE field ✕ while it holds text (UX pattern sweep,
    29.11.2026, owner: «users can always expect the same»): the Trupp's Ziel, the Rapport's and the
    QR-Bogen's lines (`capture/DraftField`), a Linie's «Text» and «Marker», an Abschnitt's «Auftrag»,
    a symbol's text rows, the device name. It is safe everywhere – a live field's edit is one ↶ step,
    a Speichern sheet has «Abbrechen». A field that commits when it is LEFT passes `onCommit`: a ✕
    beside the unfocused field commits the empty value at once, inside the focused one it only
    empties and the blur commits. In a map panel it keeps the panel's grey (`className`). A
    textarea has no ✕ (prose, not a value to retype); a number has the Stepper's reset. A **pick field**
    (tap to pick from a list) is THE pick field, `.combo-pick` (06-contextpanel): `Combo`,
    `PersonField` and the Linien-Editor's Menu triggers – the typed field's box and type (in a map
    panel the panel's grey and its 14px value type, the text running on to the ▾ glyph while no ✕
    stands there), the value from the 12px inset and ONE `--tap` end slot: the ▾, or, once a
    clearable field holds a value, its ✕ in the same place. A field's **clear ✕** is ONE look, `.ci-clear`
    (13-incident): a `--tap` square over the field's right end, no plate, a 16px glyph in `--ink-dim` –
    a ClearableInput's and a pick field's alike. The search pill's ✕ and the Stepper's reset keep
    their own rules (their own roles, the same glyph). (3) An **eyebrow**, the small
    uppercase label over a section or a menu group, is THE `.eyebrow` class (02-base: `--eyebrow`
    type, `--eyebrow-track`, uppercase, `--ink-faint`) – in markup, as a module's
    `composes: eyebrow from global`, or as a global rule's selector in its list (section heads such
    as `.lgroup`, `.sym-ghead`). Never the four declarations typed out again: they had drifted to
    11/800 (the Rapport's «Legende») and a 1.2 leading (the alarm heads). When the colour carries a
    meaning (the amber Sicherungstrupp head, a head that inherits its tone), it keeps that colour
    and only takes the type; the red alarm kicker is `.eyebrow-alarm`. A row-state caption (the
    Trupp clock's «SEIT KONTAKT», `.trowSub`) is not an eyebrow. Badges, state words in a row, brand wordmarks
    and the Kroki paper facsimile are not eyebrows. (4) A **warning inside a form** is THE global
    `.form-warn` (13-incident, 29.09.2026; lifted from the Trupp form): a rounded `--r-sm` box, ink
    text 13/700, the leading glyph in the tone over a 10% tint of it — `--warn-tone` red by
    default, `.form-warn-amber` when it does not block; `.form-warn-text` for the sentence,
    `.form-warn-act` for its one compact framed action in the tone (12.5/700, never 800, never
    filled), `.form-warn-compact` for the one-line note under a field. A failed load or save never puts
    its retry beside or under the box: `components/NotLoaded` holds both (`admin/ui` has its own). The Rapport
    Kontrolle/Zeiten, the QR-Bogen save error, Georef quality, Demo and the share sheet's note
    under the address (`.esh-warn`, amber) wear it; a module class only places it. It is never a
    full-width band, never red body text. A press on its sentence is the `--press` wash, never an
    opacity drop. A QR is framed once: its white tile is the frame, no box around it.
  - *Small roles – one look each (28.09.2026, owner: «remove contradicting UI»).*
    (1) **Add** is a framed «+ word» button: 1px `--glass-edge`, `--surface`, ink 14/700, `--tap`
    tall, the one corner — THE button with a «+» (`<Button icon>`, `.ip-btn`). Dashed means «missing», never
    «add»; the ONE dashed add is «Foto hinzufügen» (`.cv-beilagen-add`, `.report-att-add`,
    decision D6 — it is the placeholder for a file). Icon-only where a column has no room (the
    Schichten ＋), still a framed --tap square. The Tafel's «+ Seite» is the one exception: it is
    the last segment INSIDE the page bar's frame (Skizze | Foto | ＋), same 44 px height (owner
    phone feedback 06.12.2026, superseding button sweep HEADS.10 of 17.11.2026), its word under
    the ＋ unless toolbar labels are off. On the Plan's storey stack (`.wb-floor-add`) it
    stands flat at the storey plates' level – their `--surface` and 1px `--border`, no shadow
    (hill climb r20, 05.11.2026: the glass tile outweighed the plates). Never a grey disc, a pill or
    a sub-44 tile.
    (2) **Count badge**: 16px tall, min-width 16, 11px/800, `--r-xs`, padding 0 4px. Fill is the
    meaning: ink (`--ink-fill` + `--on-accent-ink`) = a plain count, amber = open, red =
    missing/alarm — NEVER the station `--accent`, never blue, never a round pill (`.nav-count`
    in 05-navrail is the reference). One exception, so two counts on one phone screen never wear
    the same disc: the phone tab bar's Rapport «noch offen» count is HOLLOW – a 1.5px amber edge,
    `--amber-strong` figures on `--surface`, like the Rapport head's outlined «4 offen» chip – and
    the filled amber disc is the Pendenzen count's (`.tb-rem-count`; hill climb r22, 05.11.2026).
    On a map/plan SYMBOL the corner badges (storey `.sym-floor`, count `.sym-count`, dock, done
    time – 03-map) are one step bigger: 18px tall, min-width 18, figures at `--fs-1`/800, and a
    1.5px knockout ring in `--label-bg` so they cut out of the glyph they sit on (hill climb r23,
    05.11.2026: at 16px they were the smallest text on the map).
    (3) **Disabled** = `opacity: var(--disabled)` + `cursor: default` and nothing else — no
    repainted fill, no colour swap, no `not-allowed`, no inlined number (also not as a `var()`
    fallback). **Gone** (a person who left, a Trupp raus, a layer off) = `opacity:
    var(--done-opacity)` only; a strike-through may carry the word, a second dim may not. A
    read-only control that is NOT unavailable (`opacity: 1` on purpose) says so in a comment.
    (4) **Tag** (ÜBUNG, a status word): the `.ip-badge` recipe — 10px/700 uppercase .03em,
    padding 2px 7px, `--r-xs`; ÜBUNG is a HATCHED, outlined tag with no hue (4px `--ink-tint-strong` stripes
    on an 8px period, a 1.5px `--ink-dim` ring, `--ink` text) wherever it stands (top bar, the
    phone's «Ü» square, lists, the Karte chip, the poster's `.cv-badge-exercise` shares the
    selectors) – M2, owner's pick A, 13.11.2026; back on 14.11.2026 after a round as a quiet «Übung ·»
    prefix («almost invisible»), with stripes strong enough to read at a glance, not as flat grey. Amber
    on the Einsatz card is the COUNT of open points alone; «Abgeschlossen» is the grey tag «Archiv»
    wears, «Nicht synchronisiert» a cloud and the word, «Offline» the cloud struck through
    (`#cloud-off`, round 2b: a plain cloud reads «online») on an amber bar (22.12.2026), «Abschliessen» a normal tile. The
    Einsatz head shows a state mark only for a problem (round 2b, owner's pick «Only show
    problems»): no ✓ while all is saved – that lives in the card's pill – and «Nicht
    synchronisiert» only after 10 s (a normal save is pending for ~3 s). Status words in a picker row
    («AS», «raus» in the TruppFinder) and «Gast» wherever it stands (Anwesenheit, the Trupp pickers,
    the QR-Bogen) are this tag in ink on `--fill-soft` (`.ip-badge .ip-badge-arch`, the neutral tag)
    — never blue (blue is «chosen»), never a pill, never the Dienstgrad chip.
    (5) **Search field** (29.09.2026): every «type to narrow this list» is `components/SearchField`
    (`.ui-search`, 13-incident) — glyph · input · ✕ · optional count slot; the grey pill
    (`--fill-soft`) that turns white on focus with the one field focus on the BOX, `--tap` tall,
    the one corner, 16px text (iOS zooms into anything smaller). Its ✕ is a full `--tap` square
    at the pill's end, shown only while there is something to clear, labelled «Suche leeren». A
    surface PLACES it with its own class (flex, margin — `:where(.ui-search)` keeps the default at
    zero specificity) and may add a STATE (the Trupp form's `.teamSearchWant`); it never re-skins
    it. The one modifier is `variant="head"` (`.ui-search-head`): a card whose whole head IS the
    search (TruppFinder) — no pill, 18/700 query. ONE ✕ (29.09.2026, owner): where the search's
    own CLOSE ✕ stands beside the field and ends the search (the TruppFinder), the field drops
    its inner ✕ — `noClear`, a prop, never CSS hiding; Escape still
    closes. The Palette keeps both: its ✕ closes the whole «+» chooser, clearing only the query.
    **Escape is two steps in every search** (UX pattern sweep, 29.11.2026 – the Verlauf's own copy
    went into the field): with text it empties the field and goes no further; on an empty field it
    leaves the field and travels on, so the sheet or layer around it closes. A `noClear` search
    closes on the first Escape and keeps its query; a caller that takes the key itself
    (`preventDefault`) keeps it.
    Never a bare native `type=search`, never a framed white box, never a ruled band.
    What it FINDS is one rule too (duck sweep LISTS.3, 17.11.2026): every list search matches
    through `lib/search` (`searchQuery` + `matchesQuery` / `matchesAnyQuery`) – umlauts fold both
    ways («Mueller» ↔ Müller), one typo is forgiven from four letters up. Never a plain
    `toLowerCase().includes`, never a fold of a surface's own; a list that ranks (the Karte search)
    ranks on the same fold and puts a typo hit last.
    (6) **ⓘ toggle**: `components/InfoToggle` (`.ui-info`) — the grey 36px chip with a 44px pad;
    OPEN is `--sel-wash` + `--blue-strong` glyph (the «open/armed» look). Never the choice fill,
    never the ink pill, never `--accent`. **Every control that opens a panel or menu wears that
    same OPEN look and says `aria-expanded`** (duck sweep ELEM.6, 17.11.2026): Ebenen on the rail,
    the view bar and the phone's map cluster, the Ansichten compass (the Karte phone's too), the
    top bar's Verlauf. **Every Menu trigger wears it while its menu is up**, keyed
    on the `data-popup-open` Base UI sets (button sweep HEADS.5, 17.11.2026): the list-head tiles
    (SurfaceControls · `.iconBtn`), the page-head tiles (`.head-tile`, Atemschutz · `.headTile`), any
    `<Button>` trigger (`.ip-btn`), the admin's ⋯, and THE pick field (`.combo-pick`: a Combo, a
    PersonField, the Linien-Editor's Inhalt/Schlauch/Trupp – there on `aria-expanded` too; until
    29.11.2026 the Linien-Editor's only darkened its edge) – it outranks a filter's ON fill until the menu
    closes. A head menu trigger carries **no ▾** (owner pick, HEADS.11): the open look is how it
    says it opened a menu; glyph + word say what it is. The ink pill (`--here-fill`) is «where you are» only. The tool docks' ⓘ (DockInfo) rests bare like the dock's other tiles (the colour table).
    (7) **No hits**: one line, `.no-hits` (14/500 `--ink-faint`, centred, 24px pad, never italic),
    worded `copy.noHits` «Keine Treffer für «{q}».» while there IS a query – the Verlauf too, never
    a big `EmptyState` for a search. While only a FILTER narrows the list (no query), the line is
    `copy.filterNoHits` «Keine Einträge in dieser Auswahl.» – never «Keine Treffer für «».» (duck
    sweep LISTS.4, 17.11.2026); its way out is the «Gefiltert: …» strip right above it (9), the
    Verlauf adds «"Alle zeigen" hebt den Filter auf.». A noun of its own only where it helps
    («Kein Trupp gefunden»); one catalogue, one noun («Kein Objekt gefunden.» on the Karte and in
    the PlanPicker). An EMPTY list (nothing there yet, no query, no filter) is `EmptyState`. Where a
    whole `EmptyState` would out-shout its place – a section of a board, a menu, a table with its empty
    row – the empty list is ONE line in the same voice, 14/500 `--ink-faint`, placed by its context
    (Atemschutz · `.sectEmpty`, `.ip-menu-empty`, TafelPendenzen · `.empty`); never `--ink-dim`.
    (8) **Fold**: every disclosure — a `<details>`, an accordion head, a notice that folds —
    carries the global `<Icon id="chevron-down" className="chev" />`, turned by `aria-expanded` /
    `details[open]` (02-base). Never an up/down icon swap, never a text ▸, never the UA marker
    alone.
    (9) **Filter on**: an active filter button is the choice fill (`--sel`) and nothing else — no
    dot beside it (`SurfaceControls · .iconBtnOn`). Those head buttons (`SurfaceControls`) wear
    their WORD on every device, one rule in the component: beside the glyph on a tablet, under it
    on a phone like a nav tile (duck sweep ELEM.13, 17.11.2026 – the Anwesenheit was worded on the
    phone only, the Mittel on the tablet only). **Every list filter is that tile** (button sweep
    HEADS.2/.8, 17.11.2026): framed, `--ink` (dim is `:disabled` only), a 16px glyph – Anwesenheit,
    Mittel, «Alle Einsätze», the QR-Bogen's «Erfasste» and the Verlauf's «Art». **A list's search
    and filters sit in its LIST ROW under the head, never in the head** (owner pick 25 B,
    17.11.2026) – except from 1920px, where they stand in the head while the field keeps 300px there
    (`lib/pageHeadFit` · `data-search-slot`; the field is at most 760px, in the head or in its row): the field always in view and taking the slack, the filter tiles after it – the
    Anwesenheit's, the Mittel's and the Verlauf's row (a lens and an ⓘ «Legende» in the Verlauf's
    head cut its title to «V…»). **Acts up** (owner pick 2A, 18.11.2026 evening; it replaces pick
    26): every ACTION of a page stands in its head, at the right – «+ Anderes Material» in the
    Material head, «Reihenfolge» beside «Trupps teilen» in the Trupps head (its «Sortiert:» strip
    under the head). The row under the head holds the search and its filters ONLY, and exists only
    where there is a search; view tabs (Anwesenheit · Zeitplan · Schichten) are no actions and stay
    in the head. One size each, on every page head: the side inset `--head-pad-x` = the page
    grid's `--page-x` (16, on a phone too – one token, `--head-pad-x`), the head 68 / 60 tall with or without its quiet line,
    every tile and the view switch's track `--tap` (its options 38 inside the track, the one
    segmented spec), the list row 68 / 60. The Checkliste runner's head is the reader's own head in
    its white pane (pick 20.10.2026), no band, and keeps its 56. A key that explains a list's discs is not a head button either: it
    ends the filter menu whose rows wear those discs (the Verlauf's ring key, a Menu `note`). The WORD is the FACET («Kategorie», «Art»,
    «Reihenfolge»), never the act «Filtern»; a menu's head is the trigger's full name («Nach
    Kategorie filtern»), a menu of groups heads each group instead (HEADS.6). The Anwesenheit's
    two facets are ONE tile «Filter» (the funnel) whose menu heads its groups «Grad» · «Status»,
    beside its «Vor Ort» ✓ (owner pick 19, 17.11.2026 – two tiles «Grad» + «Status» until then).
    **«Nothing filtered» reads one way** (HEADS.7): «Alle» is the FIRST row, ticked – the Verlauf's
    with its total. A group that holds ONE value is a radio (trailing ✓, closes on pick: «Alle
    Einsätze»'s «Ernstfall / Übung», «Einsatzart», the Trupps «Reihenfolge»), never checkboxes that
    untick each other (HEADS.4). **A narrowed or re-sorted list SAYS so** in ONE line under its
    head row – `components/FilterStrip`, «Gefiltert: **Of · Wm** · 6 von 22 · [Alle zeigen]»
    («Sortiert: **Name** · [Wie gesetzt]» for the Trupps order), the count only while nothing is
    typed (owner pick, HEADS.3, 17.11.2026: a touch device shows no tooltip, so «Grad» filled blue
    did not say «only Offiziere»). The trigger keeps its fixed width – what is picked is never
    printed on it (29.09.2026).
    (10) **One glyph, one meaning, within a thumb's reach** (29.09.2026). The funnel `#filter` is
    «show fewer» only; an ORDER wears `#sort`, two opposed arrows ↑↓ (owner pick, button sweep
    HEADS.1, 17.11.2026 – the Trupps «Reihenfolge» wore the funnel and read «Trupps are hidden»).
    **↶ ↷ (`#undo` / `#redo`) mean undo / redo ONLY** (owner pick 24b, 17.11.2026): the Trupp's
    «Rückzug» and «Fortsetzen» wore them on the screen whose head carries the history pair; they
    wear `#rueckzug` ‹‹ and `#fortsetzen` ›› (the way the Trupp moves), «Raus» the door `#logout`.
    «More» is `#more` ⋯ everywhere, the admin's row menus too (HEADS.12). «Eintrag» is the journal
    pen (`lib/icons` · `#entry`, drawn inline by `EntryGlyph` on the FAB and the top bar's
    Eintrag), never «+»: «+» means Hinzufügen only (the FAB stood 60px above the tool bar's «+
    Hinzufügen» with the same glyph, and the tablet's Eintrag sat beside the rail's «+ Symbol»).
    The top bar's Eintrag is the bar's flat `.tb-act`, like «Verlauf» beside it (owner pick C11,
    05.11.2026 – it wore the FAB's raised glass, the one raised button inside the bar), never a
    blue slab, and keeps its word «Eintrag» – folded with the bar's other actions, under its
    glyph (`HEAD_FIT_STEPS` · 'action-words'). While the hold's chooser is up, the glyph gives way to
    its drawn ✕ (both paths always in the DOM). «Trupp finden» wears `#trupp-find` (people with a
    small lens — the owner's pick B, 29.09.2026; the flag in a reticle read as «ugly») on the Trupp tool's dock and in the finder's head — never the
    `#search` lens, which a search tile wears. The Tafel wears `#easel` (a board on two legs,
    23.10.2026, sweep G.9) – `#pen` is «Linie» in the tool rail beside it. An Aufgaben list wears
    `#tasks` (two empty boxes, sweep F.9), never `#check`, which beside «0%» read as «done». The
    Entwicklung toggles are drawn `#spread-*` arrows with their `#grenze-*` bar on the tip side,
    one capsule per direction (sweep G.10).
    (11) **Anwesend = the green tint, nothing else** (29.09.2026, owner pick B): no status dot, no
    green border. On the QR-Bogen the Ort glyph has a visible word beside it. A recorded
    name expands its controls. Only an explicit action changes the status or location.
    In the tablet's Anwesenheit, present rows have Ort + Uhr buttons, gone
    rows are `--done-opacity`, and the state word is in the row button's accessible name
    (`.sr-only`). The filter menu shows each state as a small row swatch (plain · tint · dimmed),
    the look the row has.
    (12) **List row, back row** (20.10.2026, reuse audit): every list of things to open is
    `components/ListRow` – `ListRow` (lead slot · title · sub · end · ›; a button with `onClick`,
    static without), on a `ListCard` (white card with hairlines, 56px rows, 16px titles) or a
    `ListCard look="rail"` (a list column beside a document: --tap rows, 14px titles, the one
    corner) or a `ListCard look="quiet"` (a secondary list under a surface's main content: flat,
    no hairlines, medium `--ink-dim` titles, `--ink-faint` subs and glyphs, the container's row
    height – the Karte panel's «In der Nähe», owner 12.11.2026), under a `ListGroup` eyebrow. «Where you are» is `on` (the ink pill). The way one level
    up is `BackRow` «‹ Label», naming where it goes, never a bare «Zurück». Over a reading column it
    takes that column's own width and sits flush left in it – it hugs its label, so a pane that
    centres its children would otherwise centre the WORD and leave the chevron adrift from the
    title under it (owner, review 7; `Checklists.module` · `.cl-doc-back`). The look is global
    (13-incident: `.list-row`, `.list-card`, `.list-group`, `.back-row`); a surface fills the lead
    slot and places them, never a `.row` of its own. A row's extra line under its text (a round's
    progress bar) goes in as `children`. On it: the library, the Einsatz rail, the devices, the
    Karte's lists (search, Pläne, In der Nähe, Besuche, the device sheet) and every Objektbesuche
    list. What a surface may still add is meaning, compounded with `.list-row` (a lit hydrant's
    wash, a plan's --tap-lg height, a quiet fact line in the visit card) – never another size.
    A title hyphenates ONLY where that saves a line (owner 20.10.2026, «Trink-wasser»): whole words
    when they take as many lines, `hyphens: auto` when hyphenating is shorter or a word is wider
    than the line on its own. CSS cannot say this, so `lib/smartHyphens` (a ref on the text: the
    row title, the reader's chapter neighbours) lays it out both ways; never `hyphens: auto` in
    the CSS of a title.
    One thing, one row (duck sweep LISTS.2/7/8, 17.11.2026): **an Einsatz** is `EinsatzRow` (name
    with the hatched Übung tag and «Abgeschlossen» BESIDE it, `shortAddress` sub, the caller's time
    line, the red Atemschutz word from `lib/foreignAlarm` under the place, ›) – «Alle Einsätze» and
    the standing link's chooser; the Einsatz menu keeps its dense `.ip-menu-row` but the same parts
    in the same order. **An Objekt** is footprint · name · address (`objectRowSub`; the
    plan count in the sub only where picking depends on it: the Einsatz form, «Anderes Objekt») ·
    distance, in ONE order – `lib/karte/places · sortObjects` (a name hit before an address-only
    hit, then nearest, then A–Z; the Karte search keeps its finer rank). **A Messpunkt** row leads
    with its pill. A row that only PICKS (the form, «Anderes Objekt») has no ›.
    **A time in a row** is `fmtWhen(…, { todayShort: true })` – the clock today, «16.11. 23:50»
    on another day – and a due time is `dueClock` («· morgen», or the day once it is past); never a
    bare `hhmm` in a list that outlives midnight (the Tafel Pendenzen, LISTS.10).
    (13) **Tick row** (20.10.2026, UX sweep F7, owner: «shared primitive … the blue, not green»):
    every item that is TICKED OFF — a Checkliste item, a Rapport Partnerorganisation or «Formular
    & Link», a Tafel row's «erledigt» — is `components/TickRow`: box + label ONE button,
    `role="checkbox"` + `aria-checked`, --tap tall; unticked an empty framed box (never a «−»),
    ticked the choice fill (`--sel` box, `--on-sel` ✓), the row itself unwashed. Never a green
    tick, never a box of a surface's own size. What being done MEANS stays the surface's (the
    Checkliste fades the text, the Tafel strikes the row through). Choosing ITEMS as the answer
    to a question (the Trupp's Ausrüstung) is a `Chip`, not a tick.
    **«Done» is blue, once, everywhere** (duck sweep ELEM.2, 17.11.2026): a ticked box, the symbol
    foot's pressed «Erledigt», a Pendenz ticked off – the choice fill, never green.
    **A Pendenz is ticked with it on every surface** (owner, 17.11.2026, ELEM.2/ENT.5): the
    Verlauf row that raised it, the pinned «Offene Pendenzen» block, the Tafel's «erledigt», all
    TWO-WAY – a tap ticks (a `done` row), a tap on the ticked box reopens (a `reopened` row), both
    on the undo timeline (`useReminders · setDone`); a row ticked in the pinned block stays there,
    ticked, until the drawer closes, so a mis-tap is taken back where it happened. `pendenz` names
    the open item's state and the unticked FRAME says it, the one look per state on screen and on
    paper: amber «offen», red «überfällig», red with a drawn «!» «dringend» (the Tafel's Prio and
    both PDFs print «!»); the legend, the filter menu and the composer's state switch draw the
    same box (`TickBox` is its read-out). The Meldeleiste keeps its «✓ Erledigt» button – a
    message's action. A tap on a Pendenz's WORDS opens its row's detail sheet, in the log and in
    the block alike, and «Meldung erfassen» is one of its actions (LISTS.6); the Tafel's text is a
    form cell, as every Tafel cell.
    `controlDebt.test.ts` is the ratchet for raw toggles, selects and search fields – and since
    17.11.2026 (LISTS.8, ELEM.15; `src/capture` included) for hand-built rows (a `…row…` class or
    a › of its own on a `<button>`), written-out `.ip-btn` buttons, native-disabled primaries and
    fields without the house class. Its counts only go down.
  - *Colour of a mention is not a state* (29.09.2026, owner pick A): every recognised word in the
    Verlauf – vehicle, partner, Trupp, person, material, group – is **medium (500) `--ink`**
    (`.jr-link`; bold until 05.11.2026, owner pick A5), prose regular, and in the composer one
    blue wash on the marked name in the field (`.jc-text-marks mark`). The composer's suggestion
    chips are ONE borderless ink wash, name or phrase or «EL →» alike (owner pick 6B, 18.11.2026:
    words to insert = wash, a choice = a `.useg` track, an act = a framed plate). Red and amber
    are for alarms and warnings only; a routine «Ausrücken TLF» in the station red read as the
    loudest row on a page that carries real Atemschutz alarms. The composer's phrase chips wear
    the one corner (`--r-sm`), never a pill.
  - *Blue means «chosen», mono means a figure* (15.11.2026, style sweep T1/T2, owner pick A): blue
    marks only the SELECTED thing (`--sel`, a filled choice, a picked radio). A link, a count, an
    icon, a «has a note» marker or a decoration is ink / `--ink-dim` / `--ink-faint`, an action
    the neutral `Button` – the field focus edge and the menu row's hover wash keep their documented
    blue. `--mono` is for figures only (a clock, a duration, a pressure, a count): a word or a
    sentence beside them – «Jetzt», «Deckung», «Sa 16.11.», «bis 14:00», a free-text value (the map
    panel's `.kv-val` / `.kv-val-ro`), the login's subtitle, the role in the Checkliste's «09:52 ·
    Führungsunterstützung» – is the body face, with `font-variant-numeric: tabular-nums` where its
    figures should line up. Where one class carries both, the figure says so: the panel's
    `.kv-figure` (a value that is a number with at most a short unit – «12», «80 m³», «42 km/h», «10:00:15»
    – read from the value by `lib/symbols · isFigureValue`, and the vehicle clocks), the
    Checkliste's clock span.
  - *One green per surface that means «saved / alive»* (29.09.2026): the Einsatz menu card's green
    is its «✓ Gespeichert» pill – no green stripe, no green fill, the other Einsätze' ages
    `--ink-dim`.
  - *A role or status TAG is neutral unless it IS a warning* (29.09.2026): the login roster's role
    is the `.ip-badge` recipe in ink 10% for every role (red read as «something is wrong with
    this account»). An Einsatz has ONE status tag, «Abgeschlossen» (29.09.2026, owner: «open is
    the default state») — no «Offen», no «In Arbeit», in any list; the backend's two active
    statuses are one state to the operator.

## Touch vocabulary

- **Touch vocabulary – one beat, one buzz, one wash.** The primary devices are gloved tablets;
  a new gesture reuses these or it teaches a second language. Any new touch interaction must:
  - *A hold waits on one of four named windows* (`src/lib/holdTimings.ts`, duck sweep
    GESTURES.6, 17.11.2026 – there were seven), chosen by what the hold does, never a new number:
    **OFFER 350 ms** when it reveals, offers or does a small undoable thing – the icon-only
    hold-tooltip (`lib/holdTooltip`), the Eintrag hold (`lib/useHoldEntry`), every
    `lib/useLongPress` hold (the Plan / Seite chooser, the compass, the Trupp crown, the Karte's
    pin) and the Zeitplan lane sheet (`lib/useLaneGesture`); **DRAG 180 ms** lifts a placed object
    (`useHoldToDrag`); **GUARD 250 → 825 ms** when it takes something away (`lib/nodeHold`: a
    node, «Entsperren», the Notfall tile – nothing shows before 250, it acts at 825). A
    disclosure (`aria-expanded`: the ⓘ, a menu or card toggle) is never hold-explained – its tap
    already shows what it means, and the same words twice read as a glitch (28.10.2026). The one
    exception is a panel door that «Beschriftung … Aus» left a bare glyph (Verlauf, Gebäude-Info,
    Messungen): its host marks it `data-holdname` while it shows no word, a hold names it and the
    release opens nothing (owner, Üben feedback 27.11.2026).
  - *The compass hold* (GESTURES.7, owner 17.11.2026): **Einsatz → Einpassen, Frieden →
    Standort.** In an Einsatz a hold on the Lage's compass and on the Plan's north dial
    (`PlanCompass · onFit`, the whole plan) fits the view; on the peacetime Karte it finds
    Mein Standort (else fits, `karte/useKarteCamera`). The keys stay 0 = Einpassen, G = Mein Standort.
  - *Meaning never lives in a `title` or a colour alone* (UX sweep F6, 20.10.2026): a tablet
    never shows a `title`. Where a control's visible word does not say what matters
    («Bereitstellen» does NOT start the contact clock, the Schichten head's «·», the Zeitplan's
    Deckung key) it is `data-holdexplain` with the sentence in its `aria-label`, its word first,
    and no `title`; a state (a Trupp tab's Fällig / Überfällig) carries a glyph and its word
    (`.sr-only`) besides its tint.
  - *Buzz on arm, and only on arm* – `buzz()` from `src/lib/haptics.ts`, always 12 ms, at the
    moment a held gesture becomes something (tooltip appears, drag latches, chooser opens, magnet
    dwell engages). Never on taps, successes or errors; never a pattern or a second duration
    (`navigator.vibrate` is Android-only, so anything expressive is inaudible to half the fleet).
    Every hold that ACTS buzzes (FEEDBACK.9, 17.11.2026), and the hooks own it so no call site can
    forget: `useLongPress` at fire (compass, crown, rail choosers), `useNodeHold` at fire (node
    delete, «Entsperren», the Notfall tile – a held ring arms silently, the act is felt), the
    Zeitplan lane's hold. No inline `navigator.vibrate` anywhere else. (`src/lib/alarm.ts`'s
    vibration pattern is the Atemschutz alarm, not a gesture.)
  - *One hold ring, around the icon* – `HoldChargeRing` (`src/components/HoldTargets.tsx`, also
    `NodeDeleteChip`), fed by `useTimedProgress` off the **same clock as the timer**; a
    `useLongPress` host paints it from the hook's `held` (the compass, the north dial, the rail's
    chooser tiles). A hold on a row with no glyph (the Trupp crown) has no ring. Never a CSS
    keyframe: it drifts against the latch and, under `prefers-reduced-motion`, paints full on the
    first frame while the timer still runs. The ring haloes the glyph – never strokes across a
    label, and nothing may reflow under the finger mid-hold.
  - *One finger zooms while navigating, not while placing* (20./21.10.2026, owner: a double tap
    is «a map function … definitely not for finishing something»; 27.10.2026: «I need it to work
    on the map, on the plans, and also on the normal map in the peacetime view», and no one-finger
    zoom while a tap-to-place tool is armed). ONE rule, `lib/tapDragZoom · oneFingerZoom`, for the
    Lage and the Karte (`MapView`, MapLibre's handlers) and a Plan (`useBoardGestures`,
    `usePlanCreate`): Auswahl, Mehrfach and an open sheet like Ebenen — double tap and
    tap-and-drag (the Rahmen starts on a fresh press; the second press of a tap pair is the
    zoom's). Messen — tap-and-drag only (two quick taps are two points; the point the first tap
    placed is click-through for one tap gap, `lib/useFreshPoint`, so the second press reaches the
    zoom). Freihand — the double tap only (its taps commit nothing, its drag is the stroke — UX
    sweep M4). A tap-to-place tool (Punkte, Hinzufügen, Notiz, Trupp, Koordinaten, Form, Massstab,
    Kreis) — neither; a tap places, the pinch zooms. Pinch always navigates.
    Nothing finishes on a double tap — ✓ finishes a Punkte Linie / Fläche.
    A press on an object counts like one on empty paper (28.10.2026, owner: «It should just work
    reliably across all different maps and plans»): the first tap still selects (not on the Karte, where a
    tap waits for a second one before it opens a building: `useKartePointer · singleTap`), the second press
    of the pair is the zoom's and never reaches the object (on a Plan, `useBoardGestures` counts
    presses in the capture pass). Not counted on a Plan: controls, and the notes and Trupp chips
    whose own double tap opens their name. On the map the switches are
    `lib/tapDragZoom · setMapOneFingerZoom` – never `touchZoomRotate.isEnabled()`, which reads
    «off» for good once the tap-and-drag was switched off once.
  - *Pressed state is the `--press` wash* – `background-image: linear-gradient(var(--press),
    var(--press))` on `:active:not(:disabled)`, so it composes over any background colour.
    **Nothing moves**: no scale, no translate – motion on press reads as lag under a glove.
    That holds for selecting on the Lage and the Plan too (design pass C1, 18.11.2026): the symbol
    stands at its selected 1.22× at once and the halo only fades in (120 ms); the ✥ ⟳ bar and the
    detail panel keep their entrance. A loop is earned only by a state that needs eyes now: the
    top bar's Überfällig pill is the ONE pulse (`10-journal · .tb-az.crit`), the board's badge and
    the rail dot stand still beside it; «live», «recording», «playing» and «Linie offen» are said by
    their colour, timer or marching dashes, never by a pulse.
  - *Hover is mouse-only* – every `:hover` rule sits inside `@media (hover: hover)` (app-wide
    since 28.08.). A tap leaves `:hover` stuck on what it hit, which reads as a selection state
    the surface does not have. `@media (pointer: coarse)` in `20-touch-floors.css` is the other
    instrument: it grows a target, it does not style one.
  - *A control whose press-and-hold IS its own gesture spreads `data-holdaction`* (the shared
    hooks already do), so the global hold-tooltip never claims it and asking «what is this»
    can never also do it. `useHoldRepeat`, `useHoldEntry`, `useNodeHold` and `useLongPress` return
    the attribute WITH their handlers (08.10.2026): spread the props, and wrap `onPointerDown`
    after the spread when a handle needs more. A bare `.press(…).onPointerDown(e)` call drops it
    (the Plan's Messen nodes did, and popped «Gedrückt halten zum Löschen» mid-delete).
