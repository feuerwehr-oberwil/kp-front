# Plans, the Gebäude stack and alignments

Rules for prepared floors, plan alignment and how plan sheets are fetched and drawn. The
module-level rules live in `lib/storeyClip`, `lib/footprintPick`, `components/PlanCompass`,
`app/plan_markers.py`, `app/reference_buildings.py`, `lib/pdfBytes` and `lib/planTiles`; the data
flow is in [`objektplaene-architecture.md`](objektplaene-architecture.md). Moved here from
AGENTS.md on 2026-10-08, wording unchanged.

⚠️ A Tafel photo page's sheet (`tafel:foto:<pageId>`, `PlanDocument.photo`) is in the plan
catalog so it can be found by id, but it is not a plan: no rail tile (`railPlanTiles`), no
«Pläne» in the Rapport, no Kartenverknüpfung, no station-wide Massstab. See
[`board-templates.md`](board-templates.md) · «Foto-Seiten».

## Marks stay on their building's sheet

A module (`modul1`, `modul6`, …) is a slot that every building fills. When the address is corrected
the slot shows another building's PDF, so a mark needs more than the slot (`lib/sheetHome`,
23.12.2026):

- **Stored:** `sheet.planId` = the slot, `sheet.objectId` = the building whose sheet it was drawn on.
  Saved, merged and undone in this form. It does not depend on what a device shows.
- **Read:** a mark of a building that is not shown carries `planId: 'object:<objectId>:plan:<slot>'`
  (`seatObjects`). Every reader keyed by plan id works unchanged: the shown sheet does not draw it,
  and no fit bakes it again, so it keeps its place on the Karte. When its building comes back, it is
  on the slot again.
- `shownBuilding`: `null` = no building at this address, `undefined` = not known yet. While it is not
  known, nothing is told apart, and a mark keeps the building it already has.
- **A sheet's write goes to the sheet it was made for** (`writeOpenSheet`): a half-drawn line, a typed
  note or a «Speichern» that ends after the switch lands on the old building's sheet, and only what
  changed is written. A surface hands in the sheet of the render that drew (`OpenSheet`).
- The other building's sheet is not in the rail. It stays a document («Modul 1 · anderes Gebäude»)
  for lists, jumps and the Rapport. Open, its chip names that building
  (`useGeorefFits · otherName`) by `IncidentPlanBinding.buildingName`, stored when the sheet binds: a title is often only «Übersicht».
  A Verlauf row leads to the sheet its mark stands on now (`lib/verlauf · liveTargets`).
- It gives its marks a place on the Karte only with the page shape its binding froze. Without one
  they stay where they are.
- `Trupp.planId`, the Verlauf and a ↶ use the slot. A module's plan step cannot be undone while
  another building is shown: its marks would land on the wrong sheet.
- A mark from before 23.12.2026 has no building. It gets one on load if the Einsatz opened that slot
  for one building only (`nameBuildings`). With two it stays on the slot, as before, until it is edited.
- ⚠️ An older build drops `objectId` when it saves. A merge restores it (`shareBuildings`), a plain
  save does not: with the new address open, that device also bakes the mark to the new building, as
  every build did before 23.12.2026. There is no `WORKSPACE_SCHEMA_VERSION` bump for it: a bump would
  make each Einsatz saved since then read-only after a rollback ([`sync-and-offline.md`](sync-and-offline.md)).

## Prepared Gebäude floors

- **Prepared Gebäude floors belong to their frozen plan binding.** A Modul-6 stack stores
  `pack.bindingId`; changing the selected Einsatzobjekt must not retarget its backdrop or ink.
  Neither does a corrected Einsatzort – as long as somebody drew on the stack or picked it by hand.
  An untouched pack stack FOLLOWS the shown building (`useShownStack`, 23.12.2026). ⚠️ This is
  computed on each device and **not saved**; the first mark saves the stack it was drawn on
  (`keepStack`, `BuildingDoc.objectId`), and from then on it stays, also after its last mark is
  removed: a ↶ and a Trupp's Spur still belong to it (an older Einsatz has the marks or the Spur, but not the name). An Einsatz has ONE Gebäude: an open drawing
  whose Gebäude another device replaced meanwhile is dropped with a toast. ⚠️ Two devices that mark two
  buildings' stacks before they sync: one stack wins the merge, and the marks of both stand on it,
  on the Karte too. A saved swap met the
  first mark or the open line of another device, and the drawing ended in the wrong house.
  `building` in the workspace is the shown one, `storedBuilding`
  the saved one. While the stack shows another object's storeys, this object's own sheet
  stays in the rail in spite of `hideWhenGebaeude` (`useObjectPlans`).
  While the new building's storeys are missing or still coming, «Gebäude» is the Umrisse, which take
  no ink (`IncidentWorkspace · openPlanId`): the Plan showed its first module there and filed the ink
  under «Gebäude».
  A tap on the rail's tile opens the Gebäude itself (`openRailPlan`), so its storeys replace the
  Umrisse the moment they are there. While they may still come – the building is not known, a sheet
  is not bound, the pages are being measured – the view says «Geschosse werden geladen …» and offers
  no outline (`lib/useStoreysComing`, at most 8 s): «Übernehmen» there would put a bare outline in the
  place of the station's plan.
  **Modul 1 is never the Gebäude** (owner, 23.12.2026): it is the overview map, the view after the
  Karte. Its storeys are dropped even when its PDF carries `§` tags (`incidentPlanBindings · floorsOf`,
  shared by the Einsatz and «Karte & Objekte»), and an untouched stack an older build took from it is not shown.
  Prepared floors cannot be added or deleted in the incident. A pack stack is BUILT in one place,
  `lib/floorPackBinding · packBuildingDoc` — the Einsatz's seed (`useGeorefFits`) and the read-only
  Gebäude of «Karte & Objekte» (`lib/karte/gebaeude`, [`karte-objekte.md`](karte-objekte.md)) both call it. Floor drawings may connect in
  pairs across PDF pages; resolve those joins in a common frame, never independently centre
  each crop. **A storey may BE several drawings** (`PlanFloor.part`, 16.09.2026 – two wings of one
  1. OG): each drawing is a row with its own region and its own join, all on one page, and the
  storey is still ONE tile, ONE index and one surface for ink, Trupps and symbols. Every join
  shift is keyed by (index, part); a shift per storey can only place one wing. A symbol's Von/Bis range is one object shown and selectable on every covered floor.
  Dragging it one storey moves the whole range (0–2 → 1–3), with one undo step; range controls
  change coverage, and old single-floor values remain readable without inventing assignments.
  Removing a storey never deletes a range that still covers another one: it shrinks to the
  storeys left, and a home on the removed storey moves to the lowest of them.
  A Linie/Fläche dragged or turned WHOLE keeps its shape (its body drags only once it is selected
  or held still – the Lage's press rule, [`tactical-objects.md`](tactical-objects.md) › A finger
  on an object pans): at a tile's edge the translation stops,
  never each vertex (`whiteboard · floorGeometry.moveRigid`, 24.09.2026 — the per-vertex clamp
  flattened a Leitung onto the tile's rim in the field). Dragged ONTO another storey tile (body
  drag, or the bar's ✥ with the selection's centre over it), it goes to that storey (27.10.2026,
  `grundriss · shiftStoreys`): every storey it is on shifts by the same step, a symbol's Von/Bis
  with it, the target tile lights up, one ↶. A docked line, a turn, or a step that would put any
  vertex off the stack keeps it on its storeys; a single vertex still changes storey by its own grip.
  - *Side by side on a very wide screen.* From `VERY_WIDE_QUERY` up the storeys stand in a grid when that
    makes each at least a quarter wider than the stack does: highest first, left to right, then down.
    `lib/floorArrangement` is the ONE place that knows where a storey stands; every hit test, drag, magnet
    and layer asks it. ⚠️ It is a way of looking on this device: rules that WRITE work in stack space, and
    the arrangement is never saved or sent – a Präsentation sends the storeys in sight (`spanOf`), and the
    follower's screen frames them its own way (`framed`). Nothing is drawn over a gap: a Linie, Leitung or
    Spur over several storeys shows its piece on each with the stair marks; a Fläche, Wand or Form keeps to
    the storey it began on. A tap in a gap is a tap on the empty stage. When the arrangement changes, a
    zoomed board keeps its spot and size (`lib/useArrangedView`).
  - *The pack's own sheet* (Modul 6, or any module whose binding carries `floors`) shows the same
    drawings side by side on one page, or one per page. A symbol placed or moved INTO one of them takes its storey
    – what a storey tile does on the stack (owner, 18.11.2026, `lib/floorPackBinding ·
    withDrawingStorey`): it writes the sheet's badge `storey` (what Von/Bis shows there), or shifts
    a Von/Bis span – two DISTINCT ends – whole by the step between the two drawings. Von alone, Bis
    alone or Von = Bis is one storey: it becomes the drawing's `storey` and the ends are cleared.
    Inside the drawing it came from and outside every drawing it keeps its storey, so one set by
    hand stays; a drawing is (storey, part), so wing to wing of one storey takes the storey too.
    Placing, the chip drag, the bar's ✥ and Cmd/Ctrl+D's nudge do it (a ⟳ turn never does); its
    `board.move` carries the storey for the replay, a cleared field as `null` (`storeyMove`).
    The drawings are the floors of THIS sheet's own pinned binding (`sheetFloorsOf`), never the
    Gebäude's pack, laid onto the board with the renderer's page layout (`planTiles · sheetLayout`)
    and the pages of the renderer's own successful load (`PdfViewport · onPages`, so «Erneut laden»
    brings them back too; the board keeps them on every sheet, so a binding that arrives after the
    load still finds them): a sheet without `#page=` shows every page stitched top-down. An explicit
    clip wins over a whole-page drawing on the same page. Such a symbol stays on its
    sheet: the Gebäude stack does not show another sheet's ink. A symbol the Gebäude OWNS (lent to the sheet)
    and dragged into another drawing stays the Gebäude's: the new storey is written as the stack's
    tile `floor`, Von/Bis cleared, and a shifted span as its new ends. A storey the stack has no
    tile for – for a span, either end – keeps the storey or span the drag STARTED with, like a
    drop outside every drawing, so the result depends only on where the drag starts and ends
    (1 → 2 → 3 without a tile ends on 1, not on 2); it never hands the symbol to this sheet, because the selection bar writes every frame
    and a drag only passing over such a drawing would lose it (`tacticalObjects ·
    applyBoardToObjects`).
  - *A symbol, note or Form in ANY drawing of a ONE-page floor pack stands on the building*
    (22.12.2026; owner, 19.11.2026: a symbol in the 2. OG drawing of Modul 6 stood in the street).
    The pack's ONE fit is measured on the reference drawing, so such a point first gets its
    drawing's join shift, the same one the stack uses (`lib/floorPackDrawings`, filled by
    `floorPackBinding · joinedDrawings` into `PlanFit.drawings`). Back from the Karte it lands in
    the drawing of its storey (Von, else Bis, else the badge), else in the reference drawing or on
    bare paper; where the paper shows only another drawing at that point, the sheet does not draw
    it. A machine move of a symbol the sheet OWNS follows the same rule, and where the paper cannot
    say the point the Karte takes the symbol.
    «One page» is the binding's `pageCount`. It is frozen when the sheet binds with its floors and
    never filled in later: a binding from before 22.12.2026, one whose floors came later and one
    that keeps its legacy fit beneath ink go straight through the fit. So nothing that already
    stands on the Karte moves by itself.
    *Not done, both go straight through the fit as before:* Leitungen, Flächen, circles and a
    Trupp with its breadcrumbs (each vertex and crumb would have to keep its own drawing, also when
    a machine write adds or drops samples); and multi-page packs (the station's pairs speak ONE
    page, the stitched board all of them).
  - *A storey's acts live in its LABEL* (29.09.2026). The label shows the word only («4. OG»,
    «EG», a custom name); the signed chip comes back only when a custom name hides the order. A
    tap opens a Menu «Ausblenden · Geschoss entfernen» — Ausblenden is a way of looking
    (device-local, on read-only surfaces too, the folded strip is the way back – and it names who
    is up there: the chip of each Trupp on that storey, dot and name as on the plan, the one in most
    trouble first with its alarm tint, «Müller H. +1» for more; a narrow strip keeps the chip and the
    eye and drops only the words – rare-user round 17.11.2026, M7. A Trupp SET onto a folded storey,
    on any device, or one there going überfällig / Notfall unfolds it; a fold made over a Trupp
    already there stays – `lib/floorPrefs · foldedStoreyTeams`, `storeysToReveal`, F4), «Geschoss
    entfernen» is the danger row and stays the owner's confirm-with-undo (workspace/useGebaeudeActions ·
    removeFloor). No eye and no bin on the canvas: delete is the rarest act on this surface.
    «Kopieren nach …» (27.10.2026) sits in the same menu (not on a read-only surface). The label
    lies above the create tools' drawing layer, so it opens with any tool armed – the Wand stays
    armed, and under it a click on the label used to start a wall (`e2e/gebaeude-storey-menu.mjs`).

## The house (3D)

«Blätter | 3D» are the two faces of the Gebäude. 3D shows all storeys over each other as one house and
only shows and opens: a tap opens a storey (it gets room over it, the storeys above turn to glass), the
list on the left opens a storey and carries a dot per Trupp and symbol. Everything is drawn on
«Blätter»; any tool, «zeigen» from the Verlauf, the Präsentationsmodus and the Trupp form's Ziel bring
the sheets back. «Symbol» is only a visit: once it is placed and its details are closed, or it is put
down, the house comes back as it was left (`lib/houseFace · useHouseSwitch`).

- **Hands** (`lib/useHousePress`): two fingers zoom, move and turn at once. One finger turns and tilts the
  whole house, and moves the plan once it is zoomed in, as on the Karte. The wheel zooms, the right mouse button
  always turns. What a finger took stays under it (`lib/house · viewHolding`); «Einpassen» shows the whole
  house from where it opened.
- **Near** (1.6×), the open storey gets a sharp picture and the storeys over it turn clear.

- **Who gets it** (`lib/house · houseOf`): a plan-pack stack of two or more storeys, each with a plan,
  and every drawing tied to the reference by a join or a whole page of the shared frame
  (`FloorPackView.joined`). A drawing without a join stands at its corner by guess (`joinShifts`): on a
  sheet that is a shifted picture, in a house it is a wrong wall over the next storey. Such a
  building, and one drawn from an outline, keeps the sheets and shows no switch. Setting the missing
  join in the admin gives it the switch.
- **A symbol or a Trupp stands in a row beside the house**, with a line to its spot, so that none covers
  another (`lib/houseSide`); one that points somewhere (a door, a fan) has none, it lies on the plan. Without room for all rows the open storey's get them and the others stand on
  their spot; a spot out of sight has no row. Where there is room, the rows and the storeys carry names.
- **The marks are the sheet's own** (`PlanAnno`), on every storey, whichever is open. Lines, areas,
  circles and trails are cut to the storey like on the sheet; a line that climbs gets a dotted riser.
  A mark that points somewhere (a door, a fan) lies in the floor and turns with it; words and
  Trupp positions stand upright on their spot. Every recorded position of a Trupp, and of a removed one, has its dot; the times stay on the
  sheets.
- **Coordinates:** tile widths (`onPlane`). One camera for everything: seen from above (`tilt` 1) it is
  the Karte's view, so the house rises from the building's place there (`cameraFromAbove` with
  `stackGroundFit`).
- **Bounded for old tablets.** One small picture per drawing, all together at most 6 megapixels
  (`pictureSide`: 24 MB, however many storeys), loaded one after the other, the open storey first; closing
  the house drops the one it is at. The sheets are not mounted meanwhile, and the pictures go when the house does. Nothing is painted while
  nothing moves. ⚠️ One sharper picture at a time: the open storey's while someone is near, at most 4
  megapixels (`SHARP_PIXELS`, 16 MB), dropped with the nearness.
- **Offline** it uses the plan tiles the device keeps (`lib/planTilePrefetch`), softer ones where the
  sharp ones are not all there, else the PDF, rendered at this small size only; a storey it has
  neither of is blank paper and named under the house («Plan fehlt: …»).
- **This device only:** the face and the open storey are remembered per Einsatz (`lib/houseFace`) and
  never synced. «Blätter» is the default.
- On a phone the list is a narrow column with the dots under the word, and the switch stands over the
  house; the line that explains the hands is left out.

## The Grundriss on the storey stack

The Einsatz sketch of a building (owner picks 27.10.2026; peace time has the PDF plans). Rules in
`lib/grundriss`; how the Wand tool draws is `lib/draftMachine`'s.

- **A Wand is a Linie with a `role`**, no object kind of its own. The role says LAYOUT: it is
  what carries Durchgänge and is copied. A Wand lives on ONE storey – no Von/Bis for it. (Weg
  and Raum presets were dropped on 27.10.2026, round 2: a route is drawn with the normal Linie, a
  room with Wände.)
- **A Durchgang sits on a Wand** (`onWall`). Placed or dropped within ~30 screen px of a Wand on
  its storey it snaps onto the nearest segment, turned along it (no swing arc); further away it
  stands free and `onWall` is cleared. On the stack the Durchgang tool places «mehrere» by default;
  the ✕ of its dock or Escape stops it.
  A mouse shows the door where the click would put it.
- **Doors ride on their wall in the board funnel** (`Whiteboard · writeBoard` → `carryDoors`):
  every write that moves a Wand – body drag, ✥ / ⟳, a vertex grip, a drop on another storey –
  takes its doors along in the SAME step (same segment, same fraction; a corner added or removed
  re-projects). A write that deletes the Wand lets its doors go where they stand. ↶ / ↷ restores
  pass untouched. A door the write moved itself is left as written.
- **«Kopieren nach …»** copies a storey's Grundriss – every Wand and every symbol of the
  library's «Gebäude» category, never Leitungen, Trupps, Gefahren, Notizen or Messpunkte – as
  INDEPENDENT copies (new ids, the target's storey, `onWall` remapped to the copied wall) onto the
  picked storeys, on top of what is there. A ranged symbol (Treppe 0–3) already covering a target
  is skipped there; every other lands with that storey as its only one. One commit = one ↶, and a
  toast names how many went where. The sheet (`components/StoreyCopySheet`, round 3: «Stapel»)
  shows every storey top to bottom – the source as «Vorlage», each other one a checkbox row that
  says what it already holds – and one button that names the result («Auf 1. OG kopieren»).

## Drawing a Grundriss

Sketching a building on the floor stack during an Einsatz (27.10.2026, the owner's picks on the
`range.html` prototype). In peace time the station has PDF plans; this is for the Einsatz only.

- **The Wand is a preset of the Linie, not a new object kind.** The Linie dock on the stack adds
  «Wand» (`components/WbControls · WbToolDocks`); the only Grundriss preset since round 2
  (27.10.2026) – a route is a plain Linie, a room is drawn with Wände. A Wand is an ordinary
  `draw` anno with `BoardAnno.role: 'wand'` and its own look (`usePlanDraft · GRUNDRISS_STYLE`:
  dark and solid). The role says the anno is LAYOUT: no Leitung couples onto a Wand end, and its
  own ends dock onto nothing (`Whiteboard · planCandidatesAt`, `useWbVertexEdit · vertDown`).
  A Wand lives on ONE storey – no Von/Bis.
- **Linie ↔ Wand afterwards:** the line editor's «Art» row (near its foot) switches a drawn line
  (`lib/grundriss · wallRolePatch`, one ↶): to a Wand it takes the Wand look and drops the hose
  fields – refused while a Trupp is on the line or the line climbs storeys (`grundriss ·
  wandBlock`); back to a Linie its Durchgänge let go as when the Wand is deleted, it gets the
  surface's default line width, and the Wand colour becomes the default ink. Since 28.10.2026 (owner, Lage ↔ Plan parity) the row is on every
  Plan sheet and on the Karte too (`useMapDrawing · setDrawingWallRole`, `Drawing.role`); the Wand
  TOOL, its snapping and the Durchgänge stay the stack's. A Wand writes no Verlauf row on either
  surface, its ends dock onto nothing and no Leitung couples onto them, and `role` crosses with
  the line between the Karte and a sheet (`tacticalObjects · SHARED_PATH_PROPS`, `planProjection ·
  projectOnto`). The Karte DRAWS a Wand at 5 px over a light casing (`grundriss · WAND_MAP_PX`),
  readable on the satellite and night map; the record keeps the 2 px. The audit patch carries every cleared field as `null` (`grundriss ·
  wallRoleWire`), so the Wiedergabe replays the switch both ways.
- **The Wand stays armed** – each piece is committed (one ↶) and the next tap starts the next
  one; a plain Linie still lands selected in its editor. It always draws in Punkte. A piece
  finishes on ✓ or a tap on its last point; a tap on the first point of a Wand with ≥3 points
  closes it (`usePlanDraft · tapPoint / tapDraftVertex`). A point that goes straight back along
  the piece just drawn commits that piece and starts the next one there, so a wall is never laid
  over itself (`lib/planSnap · backtracks`).
- **Snapping is a ring and nothing else** (`lib/planSnap`, pure; the owner: «just an easy way to
  snap things»). Magenta ring = it catches, small grey dot = free; a mouse also gets the ring
  following the pointer and a rubber band from the last point, a finger sees the ring while it
  presses (a drag still pans). A Wand point lands, in this order, on: a corner or end within ~14
  screen px; where its right-angle line crosses an edge in reach; the nearest edge in reach; the
  right angle alone, when it runs within 9° of horizontal, vertical, or along / across the piece
  before it; else exactly where it was tapped (round 2, owner: «prefer 90° and snapping, but
  allow other angles»). A target always wins over the angle. Targets on the same storey: the
  Wände, the edges and corners of every Fläche, the open piece's own points, and the building
  outline (`Whiteboard · stackOutlinePx`). **Dragging a Wand's corner** – of the open piece
  still being drawn, or of a finished Wand – lands by the same rule against both of its
  neighbours, with the same ring (`usePlanDraft · snapDraftVertex` / `snapWallVertex`, called
  from `useWbVertexEdit · draftVertMove` / `vertMove`). **Moving Wände whole** (body drag, ✥, a
  group, also onto another storey) snaps rigidly: the move shifts so the nearest Wand corner of the
  selection lands on a corner, else an edge, of the storey it goes to – the selection itself is no
  target, the shape never changes, doors ride along, same ring (`planSnap · snapMove` via
  `usePlanDraft · snapMoveOf`). A selection without a Wand moves unsnapped. A plain Linie in Punkte mode on the stack snaps only
  onto the centre of a Durchgang, a Türe or a Treppe – that is how a Leitung is laid through
  doors and up the stairs. The stored point is exactly the snapped one.
- **An open drawing looks open and is never left unasked.** While a Punkte drawing is in the
  hand it is drawn in amber marching dashes with a still «Wand offen» pill at its last point,
  and its rail tile carries an amber dot – on the Plan and on the Karte. Leaving it (another tool
  or mode, ✕, Escape, a selection landing, tapping another storey while a Wand is open) asks «Speichern · Verwerfen · Weiterzeichnen» (`lib/draftMachine · releaseDraft /
  askOpenDraft`); a fragment too short to commit goes silently. Two leaves cannot be answered
  and commit with a toast instead: the document itself going away, and arming «Karte verknüpfen».

## Automatic alignments and their approval

- **The field never asks for an automatic alignment** (13.09.2026; the unreachable client path –
  chooser, request, proposal review on «Deckung prüfen» – was deleted on 25.10.2026). Out there a
  sheet's link to the map has exactly two states: set by hand with reference points («Karte
  verknüpfen» in the Plan sheet behind the Objekt chip arms the point flow directly), or «Verknüpft» because the station approved the
  server's proposal (next bullet). The matcher is server-side (`app/georef_suggest.py`, evaluation
  + provenance in the gitignored `docs/planning/auto-alignment/`): it segments the sheet and
  matches it against OSM building rings via the Overpass proxy. Its heavy CV deps are the
  **optional `georef` dependency group** (`uv sync --extra georef`), installed in the production
  image since 11.09.2026 (`Dockerfile`, both `uv sync` lines). It runs only in the alignment worker
  (`app/plan_alignment_compute.py`); the field's `POST /api/georef/suggest` and its
  `integrations.autoAlignConfigured` flag were deleted on 25.10.2026. The honesty rules are
  load-bearing: an automatic fit is stored as exactly **two pairs `kind: 'auto'`** (more would fabricate zero-residual evidence); while any
  auto pair is in the fit no surface ever claims a ⌀ — but **whether it is called «ungemessen»
  depends on the APPROVAL** (18.09.2026): an unapproved automatic fit reads «Automatisch
  ausgerichtet · ungemessen» in the amber tone, while a fit the admin greenlit on Objektpläne is a
  plain **«verknüpft»** everywhere — chip tone, lamp («Von der Station freigegeben», green),
  Passung, Ebenen row — with the residual simply OMITTED rather than replaced by a word that calls
  a reviewed reference doubtful. The signal is the binding, never a heuristic on the pairs:
  `incidentPlanBindings · incidentBindingApproved` (`source === 'approved'` and no operator
  `override`), threaded into `georefChip` / `georefLamp` / `GeorefQuality` / `georefPlans`; one
  operator-set pair of their own is a correction in progress and brings the «ungemessen» wording
  back. Auto anchors are ghosted, badged «A», excluded from every count, and the SECOND
  operator-set pair drops them (`georefMode · settleSlots`); score ≤ 6 = confident, under the
  template ceiling (12 · m1 16) = amber «Deckung nachprüfen», above = «kein Vorschlag» — and an
  **m1 result is never confident**.
- **Plan alignments are pre-computed server-side and published only by explicit approval**
  (11.09.2026). Every distinct byte version of a Modul-PDF is pinned as an immutable
  `plan_revisions` row (`plans.py · store_plan` — identical bytes are a metadata refresh, old
  blobs are never deleted) and queues one durable `plan_alignments` job the scheduler worker
  prepares (`plan_alignment_worker`, claim/lease/CAS; the CV match from the same `georef`
  extra). An admin reviews and approves on the Objektpläne page (`admin/PlanAlignmentReview`,
  `/api/admin/plan-alignments`); nothing is published by computing, fetching or selecting.
  Approved fits surface at `GET /api/reference/{id}/alignments?v=N`, and an incident FREEZES
  what it opened as an `IncidentPlanBinding` in the workspace blob (`lib/incidentPlanBindings`:
  exact dataset revision + fit; first binding wins, corrections are an `override`, an override
  with empty pairs is a deliberate disconnect — a later replacement or approval never moves a
  running Einsatz's backdrop). ⚠️ The one thing a frozen binding may still GAIN is its `floors`,
  once and only from the SAME dataset revision (`fillBindingFloors`, also inside
  `mergeIncidentPlanBindings`; `useObjectPlans` asks once per session): absent floors are an
  answer not given yet — bound before the pack was published, or by a device with an older
  cached answer — and a stack whose `pack.bindingId` names a floor-less binding reads «Kein
  Geschossplan» on every storey (prod, 20.09.2026). Floors that exist are never replaced. Bound sheets carry `incident:` georef keys, routed by
  `stationPlanScale · georefForPlan`; legacy fits under existing ink are preserved, never
  silently replaced.
- **A hand calibration is the Messen dock's third mode, «Massstab»** (M13 A, 17.11.2026): two
  taps on the printed scale bar, then the real length (`usePlanMeasure · commitCalibration`, the
  `PlanScalePrompt`). Tool `scale` renders the Messen dock (`WbControls · WbToolDocks`) with
  «Massstab» lit – one state for every door (the Plan sheet's «Massstab» row, Messen's panel, the
  tile) – and nothing at the bottom. It is offered where the Plan sheet offers it: not on a sheet
  whose scale is automatic (linked, or the Gebäude's Grundriss) and not in a locked session. The
  Lage has no scale to calibrate, so its Messen dock has no such mode.
  Where it is offered, Messen on a plan without a scale starts there (rare-user r4,
  `usePlanMeasure`): «Massstab» lit, the steps standing in the dock's card, the length dialog
  saying why. After a calibration the dock goes on to «Strecke». A locked session keeps Messen's
  «Messen erst möglich, wenn der Massstab kalibriert ist».

## Plan PDFs and the tile pyramid

- **A plan sheet is drawn from a server-side TILE PYRAMID; pdf.js is the fallback** (21.09.2026).
  pdf.js walks a page's whole display list on every render, whatever the canvas size: the
  Gymnasium's A1 Modul 6 (357 000 paths) cost 4.5 s a pass on a desktop and 10 s+ on a tablet, and
  its 0.29 mm room stamps need ~600 dpi — a raster no tablet can hold, so the pixel budget
  (`lib/pdfRenderBudget`) capped it to mush. `app/plan_tiles.py` renders every current plan
  revision ONCE with PDFium into lossless-WebP tiles (512 px, top level 600 dpi, ~10 MB for that
  A1): a scheduler tick fills pyramids a few seconds at a time (`fill_once`; the page is loaded
  once per BATCH because loading parses it, each block is encoded before the next is drawn, and
  `malloc_trim` hands PDFium's ~200 MB back), and a cold tile is rendered on demand with its
  block. The fill walks documents of up to 12 pages on its own and EVERY `modul6` (a floor pack is
  one Geschoss per page, however many); a long PV/RWA document renders on demand only. Tiles are DERIVED: own storage root `plan-tiles/`, skipped by `app.backup`, regenerable.
  `GET /api/reference/{id}/tiles?v=N` is the manifest (revalidated — `complete` is live),
  `…/tiles/{v}/{page}/{z}/{x}/{y}` a tile (the revision is in the PATH → immutable), both under
  the same session/link narrowing as the PDF itself (`auth/incident_link`). Client:
  `lib/planTiles` is the pure half (level by the √2 rule, visible tiles, the stitched multi-page
  layout — ⚠️ which must never drift from `PdfViewport · render`, ink is stored in it);
  `PlanTileLayer` (board) and `FloorPage · TiledFloorPage` (Gebäude storeys) mount an always-there
  small UNDERLAY plus the on-screen tiles of the level the zoom asks for, so a device holds about
  two screenfuls of pixels for any sheet at any depth. A surface that provides
  `lib/planSharpness · PlanSharpnessContext` (only the Karte's reader, 17.10.2026) hears whether
  the current view's detail is still loading or could not be had, and has the next level over the
  same area fetched ahead; without it the board behaves as before. Tile overlap against seams is half a
  PIXEL, never a constant of the unit square. `lib/planTileRaster · composeTiles` gives the
  Karte backdrop and the ink scan their pixels without a bake, and a
  tiled sheet is never pre-baked. `lib/planTilePrefetch` fetches an object's complete pyramids
  through the service worker (public/sw-tile-store.js: tiles cache-first, manifests network-first,
  both in IndexedDB and purged on denial) so a sheet is whole offline. No
  pyramid (unpinned/bundled PDF, >80 pages, PDFium cannot read it, a tile that cannot be had
  offline) ⇒ every caller keeps the pdf.js path unchanged.
- **The plain reader (`PdfScroller`) has ONE section switcher** (27.10.2026): viewer-only plans
  (Modul 6, Zusatz – e.g. Evakuationspläne) and the plans on an Objektbesuch open in the app,
  pages top to bottom. Its sections are the PDF's top-level bookmarks (`lib/pdfJumps`, pdf.js
  `getOutline`), else its page numbers; the one being read is marked, a tapped one goes to the
  top. It stands at the bottom: on a phone the docked strip above the nav bar (`PhoneTabBar`, like
  the Einsatzrapport), on a tablet in the board's floating row beside the object chips (where the
  Tafel's page strip stands); a reader in its own overlay (Objektbesuch) keeps it at its foot. Its last button is «Öffnen in …» (the `external`
  glyph): the system share sheet with the file, a download where files cannot be shared
  (`lib/pdfShare`, from the bytes the reader already holds). Zoom stays gestures only.

## Plan manifest – for the native app

Signed-in clients fetch `GET /api/reference/plans/manifest` without caching. It lists one
entry per current object PDF, sorted by filesystem-safe relative path. The URL downloads the
current dataset file. Match its `X-Plan-Version` header to the manifest version, then check its
byte count and, when supplied, its SHA-256. A digest is available
only when the current revision records one for the same storage key. Retry a failed check on
the next sync, keeping the previous local file.

If the database, a plan identity or a file cannot be read, the manifest returns 503. Keep the
previous inventory on a failed refresh. A slash in a CLI module name (such as `West/OG`) can
make its encoded download URL return 404. Keep the local file and retry on the next sync.
