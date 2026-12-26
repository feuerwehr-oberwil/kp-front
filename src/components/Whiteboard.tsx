// The Plan – one plan sheet, a Gebäude floor stack or the Tafel (Skizze + template pages) as the
// background, and the Lage's tools on top of it: ink, symbols, Trupps, shapes, notes, measuring
// and georeferencing. Every annotation is stored normalized 0..1 in plan-image space, so it
// sticks across zoom, pan and re-tiling.
// Lage ↔ Plan parity is a review criterion: a tool or gesture changed here is changed in MapView
// too (docs/tactical-objects.md). Gebäude and alignments: docs/plans-and-buildings.md; the Tafel
// pages: docs/board-templates.md.
// This file wires the board; its parts live beside it: the document and view (useBoardDoc,
// useBoardView, useBoardGestures), drawing (usePlanDraft, usePlanCreate, usePlanMeasure), select
// and drag (useWbChipDrag, useWbBodyDrag, useWbVertexEdit, useWbRotor, useWbSelectionBar),
// removal (usePlanRemoval), «Karte verknüpfen» (usePlanGeoref), the Tafel's pages
// (usePlanTafelPages), and the render pieces PlanAnno / PlanLineDecor / WbControls.
// A Tafel PHOTO page (lib/tafelPhoto) is drawn here as a sheet of its own, `tafel:foto:<id>`,
// over its picture (PhotoViewport) instead of a PDF – see `tafelPhotos`.

import { Fragment, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BuildingFloat } from './BuildingFloat'
import type { BuildingInfo } from '../lib/api/building'
import { useBoardSettled } from '../lib/besideObject'
import { stackSheet } from '../lib/buildingPackBinding'
import { ConnectRing, NodeDeleteChip } from './NodeDeleteChip'
import type { BoardAnno, BoardPoint, BoardTool, BuildingDoc, CaptionMode, LineAttachment, LineEndpoint, LngLat, NoteSize, PlanDocument, ShapeKind, SrcGeoref, TafelPhotoRef, Trupp } from '../types'
import type { SymbolsApi } from '../lib/useSymbols'
import type { RailLabels } from '../lib/prefs'
import { Icon } from '../lib/icons'
import { newId } from '../lib/ids'
import { Palette } from './Palette'
import { FloorPage } from './FloorPage'
import { usePlanPaperMm } from './usePlanPaper'
import { useEndSelectionOnArm, usePruneSelection } from '../lib/pruneSelection'
import { paperMaxScale, type PageSize } from '../lib/planTiles'
import { prefetchPlanTiles } from '../lib/planTilePrefetch'
import { PdfViewport } from './PdfViewport'
import { PhotoViewport } from './PhotoViewport'
import { TafelPhotoPicker } from './TafelPhotoPicker'
import { prewarmPlans } from '../lib/pdfRaster'
import { PdfScroller } from './PdfScroller'
import { OsmOutline } from './OsmOutline'
import { LoadingStatus } from './ShellLoader'
import { appConfig } from '../config/appConfig'
import { useWbVertexEdit, type PlanEndpointDrag } from './useWbVertexEdit'
import { CHIP_SEL_SCALE, useWbChipSizes } from './useWbChipSizes'
import { useWbChipDrag } from './useWbChipDrag'
import { useWbBodyDrag } from './useWbBodyDrag'
import { useWbSelectionBar } from './useWbSelectionBar'
import { usePlanRemoval } from './usePlanRemoval'
import { CIRCLE_MAX_N, useWbRotor } from './useWbRotor'
import { SelectionBar } from './SelectionBar'
import { PlanAnno, type PlanAnnoBoard } from './PlanAnno'
import { TacticalSymbol } from '../lib/symbolRender'
import { vehicleSymbolSvg } from '../lib/useVehiclePositions'
import { pileAt } from '../lib/labelPass'
import { PlanLineDecor } from './PlanLineDecor'
import { planEndTagSpots } from '../lib/endTagSpots'
import { SelectionTurn } from './SelectionTurn'
import { beginSheetPeek, endSheetPeek } from '../lib/sheetPeek'
import { hasLineDecor, lineLabel } from '../lib/lineDecor'
import { markerTakesLineEnd, truppForLine, truppIdForAttachment, truppIsOut, truppLineTone, truppMarkerTone, type LinkableLine } from '../lib/truppLines'
import { DUP_PREFIX, duplicateAnno } from '../lib/duplicate'
import { useHiddenTrails } from '../lib/useHiddenTrails'
import { useNotePanelClosing } from '../lib/useNotePanelClosing'
import { usePlanTool } from './usePlanTool'
import { useOnResume } from '../lib/useOnResume'
import { endingWireFlags, personChange, wirePerson, type LineEnding } from '../lib/drawingEdit'
import { noteTextRow } from '../lib/entityEdit'
import { fillTemplate, formatSymbolName, formatTime } from '../lib/format'
import { connectedLineLabel } from '../lib/connectedLines'
import { OpenPill } from './OpenPill'
import { toast } from '../lib/ui'
import { isIncidentGeorefKey, sheetOfGeorefKey } from '../lib/incidentPlanBindings'
import { usePlacementLane } from '../lib/toastLane'
import { Menu, Overlay } from '../lib/overlays'
import { useScreenBack } from '../lib/useScreenBack'
import { isBottomSheet, lanePanel, nudgeSelectionIntoRect, rectCenter, visibleWorkRect, type NudgeBox } from '../lib/panelNudge'
import { doneAct, doneOf, donePlace, offersDone } from '../lib/objectDone'
import { serverNow, serverNowIso } from '../lib/serverClock'
import { useHazardData } from '../lib/useHazardData'
import { anyPlacardUn } from '../lib/placard'
import { isMeasuredSymbol, symbolControls, symbolTitleOptions, symbolFieldOptions, symbolPresetFieldKeys } from '../lib/symbols'
import { ContextPanel, type PatchPhase, type SymbolPatch } from './ContextPanel'
import { DrawEditor } from './DrawEditor'
import { ShapeEditor } from './ShapeEditor'
import { LockChip } from './LockChip'
import { Chip } from './Chip'
import { SHAPE_DEFS, SHAPE_MAX_N, SHAPE_MIN_N, SHAPE_TWO_POINT, rotationBoundsN, rotationBox, rotationRun } from '../lib/shapes'
import { SYM_MIN, TEAM_DOT_PX, TEAM_PILL_CAP_PX } from '../lib/mapView'
import { noteScale, autoNoteWN, noteWN, stackNoteBoxPx, stackNoteShiftPx } from '../lib/notes'
import { isAtemschutzTrupp } from '../lib/atemschutz'
import { truppStateWord } from './truppCardText'
import { dismissNearbyBanner, nearbyBannerDismissed, nearbyBannerKey } from '../lib/nearbyBanner'
import { ghostTrailLabel, type TruppTrail } from '../lib/truppTrails'
import { useCommitDraftOnUnmount } from '../lib/useCommitDraftOnUnmount'
import { carryDoors, copyGrundriss, grundrissOf, wallRolePatch, wallRoleWire, wandBlock, wandBlockHint, DOOR_SYMBOL, GEBAEUDE_CATEGORY, GRUNDRISS_STYLE } from '../lib/grundriss'
import { StoreyCopySheet } from './StoreyCopySheet'
import { planUrl, tileAspectOf, restView, STRIP_GAP, TOP_INSET, TOP_INSET_SIDEWAYS, besideInsets, chipsBeside, STACK_VPAD, STACK_CHIP_ROW, STACK_READINGS_LANE, STACK_LABEL_LANE, bottomInset, containFit, sideInsets, clamp01, floorLabel, signedFloor, floorCrossings, storeyTowards, annoMiddle } from '../lib/whiteboard'
import { shownTeamColor } from '../lib/teamColors'
import { foldedStoreyTeams, loadHiddenFloors, saveHiddenFloors, shownFloors, storeysToReveal, type StoreyTeam } from '../lib/floorPrefs'
import { arrowEdgePadPx, attachInsetPx, boundaryPoint, candidateAttachment, DEFAULT_OBJECT_ROUTING, DETACH_SHOW_PROGRESS, detachAnnos, dwellFor, flipLine, forkPortPoint, wireFreed, isMagnetAnno, lineEndTargets, relationshipNetwork, resolveLinePoints, withDetach, type AnnoDetachPatch, type AttachableLine, type MagneticTarget } from '../lib/lineAttachments'
import { packFrameRing, packPagePlacement, pagePlacement, regionCorners, stackGroundFit } from '../lib/stackFit'
import { circleRing, enclosesSection, inSection, rectPoly, storeySections, visibleCentre } from '../lib/storeyClip'
import { sheetDrawings, withDrawingStorey, type FloorPackView } from '../lib/floorPackBinding'
import type { PlanFloor } from '../lib/incidents'
import { stackInstances } from '../lib/stackFloors'
import { StackReadings } from './ReadingParts'
import { READING_ICON, readingAct } from '../lib/readingLog'
import { circleRadiusM, circleRadiusN, pathMetres, polyAreaM2, planFactsTone, scaleLampTone, type PlanScale } from '../lib/planScale'
import { splitAddress } from '../lib/karte/places'
import { cx } from '../lib/cx'
import { boardGeometry, floorGrid, GRID_SIDE, VERLAUF_LANE } from '../lib/floorArrangement'
import { useArrangedView } from '../lib/useArrangedView'
import { useLatest } from '../lib/useLatest'
import { useHeldWhilePressed } from '../lib/useHeldWhilePressed'
import { PlanFactsSheet, type PlanFact } from './PlanFactsSheet'
import { isPlanReadOnlyTool, slimTools, PLAN_READONLY_TOOLS } from '../lib/readOnlyTools'
import { isSelectOnlySurface } from '../lib/useObjectPlans'
import { useIsPhone, useMediaQuery } from '../lib/useIsPhone'
import { PHONE_LANDSCAPE_QUERY, VERY_WIDE_QUERY } from '../lib/breakpoints'
import type { PlanScales } from '../lib/workspace'
import { fmtDistance, fmtArea } from '../lib/geo'
import { flippedRelay } from '../lib/hydraulics'
import { activeViewDeg, bandAspect, BOX_H, BOX_W, buildView, pointRemapper, principalAngleDeg, stackScaleMPerU, type Ring } from '../lib/footprint'
import { reorientAnnos } from '../lib/reorientAnnos'
import { measureSheetKey, usePlanMeasure, type PlanMeasureMemory } from './usePlanMeasure'
import { usePlanGeoref } from './usePlanGeoref'
import { usePlanTafelPages } from './usePlanTafelPages'
import { INK_DEFAULTS, usePlanDraft } from './usePlanDraft'
import { usePlanCreate, type InkTap } from './usePlanCreate'
import { useMeasuredSheet } from './useMeasuredSheet'
import { PlanScalePrompt, PlanScalePersist } from './PlanScalePrompts'
import { GeorefBoardLayer, GeorefDock, GeorefInstrument, GeorefSplitSeam, type PlanViewApi } from './GeorefMode'
import { GeorefQuality } from './GeorefQuality'
import { GeorefTransfer } from './GeorefTransfer'
import { fitSimilarity, hasAutoPairs, realPairCount } from '../lib/georef'
import { sheetSlot } from '../lib/sheetHome'
import { georefForPlan, getStationPlanScales, noteMeasuredAspect, refreshStationPlanScales } from '../lib/stationPlanScale'
import { planAspect } from '../lib/georefTwins'
import { georefChipTone, resetGeorefPlan, useGeorefMode, useGeorefStorage } from '../lib/georefMode'
import { PlanLiveLayer, PlanPhotoMarks } from './PlanLiveLayer'
import type { LiveMark, PhotoMark } from '../lib/planProjection'
import { MAX_SCALE, MAX_SCALE_STACK, MIN_SCALE, boardViewSignature, useBoardView, type BoardViews } from './useBoardView'
import { useBoardRest } from '../lib/useBoardRest'
import { useBoardDoc, type BoardHistory } from './useBoardDoc'
import { useBoardGestures } from './useBoardGestures'
import { useSteadyFns } from '../lib/useSteadyFns'
import { WbToolDocks, WbCircleHandle, WbCircleLayer, WbInkLayer, WbVertexHandles, WbDraftHandles, WbSnapRing, type TruppFinderDoor } from './WbControls'
import { MeasurePanel } from './MeasurePanel'
import { ToolDock } from './ToolDock'
import { armedReadout } from '../lib/armedTool'
import { PlanCompass } from './PlanCompass'
import { OrientSlider } from './OrientSlider'
import { RailKey, ToolRail, ViewBar } from './ToolRail'
import { FIT_KEY, keyOwnedElsewhere, type ToolCmd } from '../lib/hotkeys'
import { routeEscape } from '../lib/hotkeyRoute'
import { keysFor } from '../lib/splitView'
import { TafelPageStrip } from './TafelPageStrip'
import { TafelFormPage } from './TafelFormPage'
import type { PendenzenPort } from '../lib/pendenzenPage'
import { findForms, pageTitles, type FormSeed } from '../lib/boardForm'
import type { ProblemSource, TickWrite } from '../lib/problemLink'
import { isDrawnBoardKind } from '../lib/workspace'
import { labelText, type BoardTemplate } from '../lib/boardTemplate'
import { SKIZZE, TAFEL_ID, useTafelPage } from '../lib/tafelPages'
import { isPhotoPage, useTafelPhotoSheet, type PhotoBackground } from '../lib/tafelPhoto'
import { useUserMoved, useZeigen } from '../lib/useZeigen'
import type { BoardPresentation } from '../workspace/usePresentation'
import { BoardRings, PageMarks } from './Presentation'
import { fitScale } from '../lib/presentation'
import { isDemoMode } from '../lib/deploymentConfig'
import { BUNDLED_TEMPLATES, warmBoardTemplates } from '../lib/boardTemplates'
import type { MiniKarteProps } from './MiniKarte'
import { answerZielPick, zielPicking } from '../lib/zielPick'
import { markEscapeUsed } from '../lib/overlays/layer'
import { readsStripAndDock, stripFoot } from '../lib/laneVars'
import { useSafeTop } from '../lib/useSafeTop'
import { truppOut } from '../lib/truppPhase'

const COLORS = appConfig.drawing.colors
/** height of the strip a folded-away storey leaves behind (board px, matches 09-whiteboard.css) */
const FOLDED_H = 28
/** the air over a folded storey's strip in the grid */
const FOLDED_GAP = 8
/** `trupps` when the caller passes none – one identity, so the memo'd annos hold (annoBoard) */
const NO_TRUPPS: Trupp[] = []
/** `tafelPhotos.sheet` when there is none – one identity, for the pages' memo */
const NO_ANNOS: readonly BoardAnno[] = []


interface Props {
  plans: PlanDocument[]
  activeId: string
  annos: BoardAnno[]
  /** effective per-device symbol-size multiplier selected by the app shell: Modul for a
   *  standalone sheet, Karte once the sheet is georeferenced (lib/prefs · planSymbolScale) */
  symMul?: number
  /** device default for on-canvas symbol captions (lib/prefs · symbolCaptions). The Plan has no
   *  zoom, so captions show whenever the mode is on; the Lage map runs them through its label
   *  pass instead (neither surface zoom-gates them any more). */
  captionMode?: CaptionMode
  /** Entity ids whose captions the source Lage map currently suppresses in its shared label
   *  pass. Their Modul twins must stay captionless too. */
  mapSuppressedCaptions?: ReadonlySet<string>
  /** the one writer of this sheet's list. `gesture: false` = the board's own ↶/↷ restoring a
   *  snapshot, which places nothing (lib/useObjectStore · setBoard) */
  onChange: (next: BoardAnno[], opts?: { gesture?: boolean }) => void
  /** this sheet's list as the store holds it NOW (lib/useObjectStore · liveViews) – a merge from
   *  another device can be in it before it renders as `annos`. A drag's release lands on it
   *  (`landDrag`); absent, on `annos`. */
  sheetNow?: () => BoardAnno[]
  /** can this sheet still take what is being drawn on it – false once the Einsatz has another
   *  Gebäude than the one this render shows (lib/useShownStack · stackOpen) */
  sheetOpen?: () => boolean
  building: BuildingDoc | null
  /** the storeys of the building may still come up by themselves: the Umrisse say so and offer no
   *  pick meanwhile (lib/useStoreysComing) */
  storeysComing?: boolean
  /** the active object's floor pack – the PDF page each storey tile draws underneath, and the
   *  pack's shared map fit that places it (lib/floorPackBinding) */
  floorPack?: FloorPackView | null
  /** the OPEN sheet's own floor pack, when it shows one (its pinned binding's floors – Modul 6
   *  with its storeys side by side, lib/floorPackBinding · sheetFloorsOf): a symbol placed or
   *  moved into a storey drawing takes its storey. Absent on every other sheet. */
  sheetFloors?: readonly PlanFloor[]
  /** the picked footprints, their auto-orientation angle, and WHERE that footprint box sits on
   *  the ground — the third is what lets the workspace carry the floor stack across the change
   *  instead of clearing it (lib/buildingTransfer · amendBuilding). */
  onSelectBuilding: (src: [number, number][][], orientDeg: number, geo: SrcGeoref) => void
  /** Step between the two faces of the ONE «Gebäude» rail tile: the live OSM outline picker
   *  (`'pick'`) and the floor stack (`'stack'`). Changing the building is a chip down in the
   *  bottom-left row, beside «Kein Objekt» and «Ref. N m» — not a second rail tile and not a
   *  hidden gesture, because it is a once-an-Einsatz act on a surface whose width IS the plan.
   *  Omitted ⇒ the chip is hidden (nothing to step to). */
  onBuildingFace?: (face: 'pick' | 'stack') => void
  onAddFloor: (dir: 1 | -1) => void
  onRemoveFloor: (floor: number) => void
  /** flip the Gebäudeview between oriented + "Norden oben": persists the re-oriented
   *  building (annotations are re-glued via this component's own commit/undo path). */
  onReorient?: (next: BuildingDoc) => void
  /** viewers can pan/inspect but not mutate plan structure (floors, building) */
  readOnly?: boolean
  /** the session may not write (viewer, a running Wiedergabe, another tab's lock, a closed
   *  Einsatz). Narrower than `readOnly`, which also parks the plan for a moment (the phone's
   *  Verlauf sheet, the Trupp form's Ziel): only a lock puts the armed tool down and drops an open
   *  drawing, because only a lock would refuse to save it. */
  locked?: boolean
  /** while read-only, still render the slim tool rail (Auswahl · Messen) — the tools that
   *  change nothing. Off for replay (its scrubber owns the bottom band) and for the phone's
   *  Verlauf sheet, where the plan is parked behind a full-width overlay. */
  slimTools?: boolean
  /** Einsatz-Link session (App · linkScoped): the bottom-left setting chips (Maßstab /
   *  Verknüpft) disappear entirely — every setting comes from the origin, and an outside
   *  viewer gets no door to a settings surface, not even a disabled one. */
  linkViewer?: boolean
  /** the app's head over this board is the plan's own: one line on a phone held sideways
   *  (15-mobile). The reader in «Karte & Objekte» stands under the Karte's, which stays as it is. */
  planHead?: boolean
  /** the open Verlauf stands over the plan's right side (10-journal · --jr-lane): storeys side by side end left of it */
  verlaufBeside?: boolean
  /** device pref «Beschriftung der Werkzeugleisten» (lib/prefs · railLabels) — the word under each glyph.
   *  The setting says «in den beiden Leisten», so the plan's rail has to be handed it too. */
  railLabels?: RailLabels
  sym: SymbolsApi
  /** active Mannschaft names feeding the symbol detail comboboxes (Einsatzleiter / Fahrer …) */
  rosterNames?: string[]
  /** name → rank key, for the officer-first sort + "nur Offiziere" filter on leadership symbols */
  rosterRank?: Record<string, string | undefined>
  /** a roster field on a plan symbol («Fahrer», «Name») names somebody who is standing there —
   *  the Lage's own call (workspace/useRosterRoles · linkRosterFields) with the Lage's arguments:
   *  the symbol before the edit, the fields after it, `force` when its label changed */
  onRosterFields?: (prev: Pick<BoardAnno, 'symbol' | 'label' | 'fields'>, fields: Record<string, string>, opts?: { force?: boolean }) => void
  /** ONE ↶ step over writes into several domains, each part keeping its own (lib/undoTimeline ·
   *  group): a symbol panel edit on this sheet and the Anwesenheit filing it causes. Not
   *  `historyGroup`: inside a compound act the store takes the sheet's step, and its ↶ would name
   *  the Karte. Omitted ⇒ each write is its own step. */
  undoGroup?: () => () => void
  /** What is already known about a roster NAME — «unter Atemschutz», «Magazin», «gegangen» —
   *  shown ON the dropdown entry (lib/roleAssignment · personStatusHint). Handed to the plan for
   *  the same reason it is handed to the map: the picker is the moment you learn that the person
   *  you are about to name as Fahrer is under PA, and it read the same on both surfaces or on
   *  neither. Omitted ⇒ plain names. */
  personStatus?: (name: string) => { label: string; tone?: 'warn' | 'muted' | 'info' } | undefined
  /** …and the contradiction a FILLED roster field already carries, per field key (lib/roleAssignment
   *  · roleConflictHint) — printed under the field itself. Same call the Lage makes, just from a
   *  BoardAnno's parts, since a plan symbol is not an Entity. */
  fieldHints?: (symbol: string | undefined, label: string | undefined, fields: Record<string, string> | undefined) => Record<string, string | undefined> | undefined
  onRecent: (name: string) => void
  /** append to the unified journal with plan context (team link, plan coords). */
  log: (icon: string, text: string, extra?: PlanLogExtra) => void
  /** who is signed in — stamped on a «Gelöscht / erledigt» (lib/objectDone · markDone) */
  authorName?: string
  /** name the NEXT undo step in the operator's words («Feuer EG gelöscht») instead of «Plan …» */
  onStepLabel?: (label: string) => void
  /** symbol placed → App may offer logging it as Mittel (same hook as the Lage map) */
  /** record a plan mutation in the hash-chained audit trail (board.* ops). No-op
   *  default keeps the component usable standalone / in tests. */
  emit?: (op: string, payload?: Record<string, unknown>) => void
  /** expose this plan's per-document undo/redo so the GLOBAL TopBar control can drive
   *  it while the Plan is the active surface (App routes undo/redo by surface). */
  historyRef?: React.MutableRefObject<{ undo: (expect?: string) => boolean; redo: (expect?: string) => boolean } | null>
  /** ⚠️ The plan undo/redo STACKS, held by the caller: this component unmounts on every surface
   *  switch, so history kept in its own state was thrown away the moment you glanced at the
   *  Verlauf. Keyed by plan id, so it stays per-plan-document. See useBoardDoc · BoardHistory. */
  hist: BoardHistory
  setHist: React.Dispatch<React.SetStateAction<BoardHistory>>
  /** Tell the caller that this plan gained an undo step, so it lands on the ONE global timeline
   *  (lib/undoTimeline) in the same chronology as the Karte and the Atemschutz-Tafel. Every
   *  `setHist(pushBoardPast(…))` in this file owes it a call — the stacks and the timeline are
   *  two halves of one step and must never come apart. */
  onCheckpoint?: (planId: string, step: string) => void
  /** ⚠️ The per-plan zoom/pan memory, also held by the caller and for the same reason as `hist`:
   *  a glance at the Lage unmounts this component, and a board that reset to «eingepasst» every
   *  time you looked away is a board you have to re-find your way around on every return. A REF,
   *  not state — the Lage map keeps its live view out of state too, so panning re-renders the
   *  board and nothing above it. Omitted ⇒ every plan opens fitted (see useBoardView · memory). */
  views?: React.MutableRefObject<BoardViews>
  /** …and Messen's paths per sheet, for the same reason: a measurement stays until «Leeren»
   *  (usePlanMeasure · PlanMeasures). Omitted ⇒ they live as long as this board. */
  measures?: PlanMeasureMemory
  /** expose fit-to-view so the phone top bar can offer Fit instead of a floating cluster. */
  fitRef?: React.MutableRefObject<(() => void) | null>
  /** expose tool-pick + zoom so the global keyboard-shortcut layer (App) can drive the Plan
   *  surface, keeping Lage↔Plan shortcut parity. Semantic tool ids map to Plan tools inside. */
  keysRef?: React.MutableRefObject<{ pickTool: (tool: ToolCmd) => void; zoom: (f: number) => void; duplicate: () => void } | null>
  /** a Verlauf row asked to revisit a plan point — center + select on arrival. */
  /** `flash` shows the anno (a few-second outline) instead of selecting it — see the focus effect */
  /** `unfold` brings the point's storey back when this device has folded it away */
  /** `scale` (the Präsentationsmodus following a presenter) also sets the zoom, «eingepasst» = 1;
   *  `span` (its visible extent, board units) instead fits that whole extent into this screen */
  focus: { x: number; y: number; floor: number; annoId?: string; flash?: boolean; unfold?: boolean; scale?: number; span?: { w: number; h: number }; nonce: number } | null
  /** the jump unfolded its storey and landed: the owner of `focus` drops `unfold`, or a board mounted
   *  anew would unfold a storey the user has folded since */
  onUnfolded?: () => void
  /** the Präsentationsmodus on this sheet (workspace/usePresentation · BoardPresentation): the
   *  rings to draw, «Zeigen»'s tap catcher, and the follower's «panned by hand» signal */
  presentation?: BoardPresentation
  /** the Wiedergabe is showing a recorded sheet: chips that come and go with the scrub never
   *  unfold a storey (storeysToReveal), and the object's chips leave the bottom row to the scrubber */
  replay?: boolean
  /** currently monitored Atemschutz Trupps — offered when placing a team chip on the plan. */
  trupps?: Trupp[]
  /** trupp id → the colour it wears (useTruppActions · truppColors) – the «Welcher Trupp?» rows
   *  lead with it as the hollow identity ring, as the Lage's twin does */
  truppColors?: Record<string, string>
  /** every chip and marker name standing on ANY surface of this Einsatz — the Karte and every
   *  plan — so a new generic «Trupp N» draws from the one counter the Atemschutz board numbers
   *  from too (lib/placedTrupps · nextTruppNo). Absent: this board's own chips count alone. */
  placedTeamNames?: () => (string | undefined)[]
  /** Would renaming chip `id` to `label` say a «Trupp N» somebody holds? Then the rename pen
   *  refuses it (docs/trupp-naming.md §7 — a duplicate one device could see coming is never left
   *  for a merge to settle). Absent: this board's own chips are checked alone. */
  teamNameTaken?: (id: string, label: string) => boolean
  /** link a placed chip to a tracked Trupp (chip ↔ Trupp; sets the Trupp's annoId/planId). */
  onLinkTrupp?: (annoId: string, truppId: string) => void
  /** jump to the Atemschutz board for a linked Trupp ("show the trupp"). */
  onShowTrupp?: (truppId: string) => void
  /** «Trupp finden» on the Trupp dock — the workspace's shared TruppFinder (WbControls) */
  truppFinder?: TruppFinderDoor
  /** the incident's ghost «Spuren» recorded on THIS sheet (lib/truppTrails · planGhostTrails) —
   *  the searched area a removed Trupp chip left behind. Drawn read-only and grey, on the storey
   *  each point was walked on; `onGhostTrail` is the «Spur löschen» door (absent ⇒ no door). */
  ghostTrails?: TruppTrail[]
  onGhostTrail?: (id: string) => void
  /** «Marker und Spur löschen» (18.09.2026): ARM the incident's ghost reconciliation to write
   *  this chip's ghost already deleted, so the removal that follows leaves no searched area
   *  standing (lib/truppTrails · reconcileGhostTrails `dropped`). Disarmed again when the
   *  removal is called off, or the chip's NEXT removal would silently take its trail with it. */
  onTrailDrop?: (annoId: string, on: boolean) => void
  /** join this CHIP to an Atemschutz-Trupp — `undefined` lets go of the one it has. The plan twin
   *  of the map marker's «Atemschutz-Trupp» menu (MapMarkers · onTeamTrupp) and routed through the
   *  same action, so the takeover confirm and the «einrücken?» ask exist exactly once
   *  (useTruppActions · adoptTruppMarker / releaseTruppMarker). A chip dropped before anybody was
   *  registered finds its Trupp afterwards, instead of having to be deleted and re-placed — which
   *  on a plan chip would throw away its recorded trail. Absent ⇒ no picker (read-only / locked). */
  onTeamTrupp?: (annoId: string, truppId: string | undefined) => void
  /** «Neuer Trupp» on that same menu: open the Anmeldung for a Trupp that adopts this chip on
   *  save (IncidentWorkspace · newTruppFromMarker). Absent ⇒ no row. */
  onTeamNewTrupp?: (annoId: string) => void
  /** «Gehört zu Trupp …» in the line editor — undefined truppId unlinks. Omitted ⇒ row hidden.
   *  Also the call a Trupp chip dropped on a hose's free end makes (see chipUp). */
  onLinkLineTrupp?: (annoId: string, truppId: string | undefined) => void
  /** A Leitung end just docked onto something — handed up so the workspace can join the hose to
   *  an Atemschutz-Trupp when the thing it docked onto is that Trupp's chip (useTruppActions ·
   *  linkLineToAttachedTrupp). The Karte reports the identical fact from its own magnet
   *  (lib/useMapDrawing · onLineAttached). */
  onLineAttached?: (annoId: string, attachment: LineAttachment) => void
  /** open ONE step on the global ↶ timeline over several writes (lib/undoTimeline · group): a new
   *  hose and the Trupp link its end makes are one act, and so are a Drehung's re-glued marks and
   *  its turned footprint. Omitted ⇒ each write is its own step. */
  historyGroup?: () => () => void
  /** …and the reverse (15.09.): an end let go of its coupling («Lösen», or dragged off) – with
   *  the coupling it had, so the Trupp link that coupling made is dropped too. */
  onLineDetached?: (annoId: string, previous: LineAttachment) => void
  /** a hose line got a NEW number: the Trupp anchored to it carries a copy of the number (the
   *  AS chip prints it), so the renumber must reach the Trupp too (useTruppActions ·
   *  syncLineNoToTrupp). Fires AFTER the drawing itself was patched. */
  onLineRenumber?: (annoId: string, lineNo: number | undefined) => void
  /** per-Trupp contact-clock tier (atemschutz · AtemschutzAlarmState.severities) — tints the tag
   *  and halo of the Leitung that Trupp works on. Passed in so the 1 Hz clock never reaches this
   *  component (see AtemschutzAlarmHost). */
  truppSeverities?: Record<string, 1 | 2>
  /** the loaded Einsatzobjekt (manual pick or auto-surfaced nearest) — named on the surface,
   *  because it is what decides which plans these are. Null = none resolved yet. */
  objectName?: string | null
  /** the object's street address — what the chip over the plans reads (see objectChip) */
  objectAddress?: string | null
  /** set when the AUTO-surfaced object is only the nearest one with plans, not the incident's
   *  own address – the chip turns amber and reads the distance (lib/useObjectPlans) */
  objectNearby?: { distanceM: number; objectId: string } | null
  /** the Gebäude-Steckbrief (lib/api/building) — its chip joins this row beside the Objekt chip,
   *  the same chip the Karte's row carries (BuildingFloat, Lage ↔ Plan) */
  buildingInfo?: BuildingInfo | null
  /** the «Messungen» and «Personen» chips (components/ReadingsChip, PersonsChip), built by the
   *  workspace: they list the Karte's symbols too, and a row may leave this sheet. They join the
   *  bottom-left row after the Gebäude chips. */
  readingsChip?: ReactNode
  /** the Einsatz the banner's dismissal is remembered for, and the address it contrasts with */
  incidentId?: string
  incidentAddress?: string | null
  /** the Einsatz's own coordinate (null without one) — the pin on the Gebäude picker */
  incidentPos?: LngLat | null
  /** open the PlanPicker. Omitted (an Einsatz-Link, which is bound to one object's plans)
   *  hides the whole control — a read-out nobody may act on is chrome. */
  onObjectSwitch?: () => void
  /** per-plan distance calibration (planId → factor). A plan has no inherent scale; the user
   *  calibrates against a printed scale bar so line lengths read in metres. See lib/planScale. */
  planScale?: PlanScales
  /** persist a plan's hand calibration as one undo step; hands back the toast's «Rückgängig»
   *  (workspace/planCalibration). Rides the workspace blob. */
  onCalibrate?: (planId: string, scale: PlanScale) => () => boolean
  /** The Karte's live feed on this sheet — vehicles and shared responder positions, already
   *  projected and clipped by the caller (lib/planProjection · liveOverlay). Everything else
   *  the Karte holds is an OBJECT and arrives in `annos` like the sheet's own work. */
  live?: LiveMark[]
  /** The Karte's photo markers on this sheet, read-only (lib/planProjection · photoOverlay) */
  photos?: PhotoMark[]
  /** a live vehicle's Fahrer / Herkunft as the Karte holds them (its held overrides) – the read-only
   *  sheet a tap on the vehicle opens here reads them (ENT.6) */
  liveFacts?: (entityId: string) => { driver?: string; origin?: string }
  /** Drag a live VEHICLE on this sheet: the same held-in-place override the Karte writes. */
  onPlanLiveMove?: (entityId: string, coord: LngLat, phase: 'start' | 'move' | 'end') => void
  /** ⚠️ This gesture is OVER — called from every `phase === 'end'` path below. A gesture that
   *  reaches an object this sheet does not own is one step on the store's stack, and only the
   *  surface can say when it ended: the release writes its final frame from the same pointerup
   *  a listener would hear (lib/useObjectStore · endSheetStep). */
  onStepEnd?: () => void
  /** The Tafel's pages (10.10.2026, docs/board-templates.md): the station's template set, what a
   *  new page may be pre-filled with, and the live mini Karte for a «Lagekarte» box. Absent ⇒
   *  the Tafel is the free sheet only (an Einsatz-Link session). */
  tafel?: TafelPagesProps
  /** The Tafel's PHOTO pages (lib/tafelPhoto): what a photo page's sheet needs from outside it.
   *  Absent ⇒ no photo pages offered (an Einsatz-Link session). */
  tafelPhotos?: TafelPhotoPort
}

/**
 * What the Whiteboard needs for the Tafel's photo pages (lib/tafelPhoto, docs/board-templates.md ·
 * Foto-Seiten) – workspace/PlansSurface builds it. A photo page's ink is its own sheet
 * (`tafel:foto:<pageId>`), so while one is open `annos` is that sheet and the Tafel's pages –
 * the strip, a page act – come from here.
 */
export interface TafelPhotoPort {
  /** `board['tafel']` as rendered: its pages, for the strip on a photo sheet */
  sheet: readonly BoardAnno[]
  /** …and as the store holds it NOW: what a page act from a photo sheet checkpoints */
  sheetNow: () => BoardAnno[]
  /** write `board['tafel']` from a photo sheet, onto the live sheet */
  write: (fn: (sheet: BoardAnno[]) => BoardAnno[]) => void
  /** show another sheet: a photo page's, or the Tafel's own */
  open: (planId: string) => void
  /** what a photo page shows (lib/tafelPhoto · photoPageSrc) */
  background: (photo: TafelPhotoRef) => PhotoBackground
  /** a camera or library file, written as a one-photo Verlauf row (workspace/useJournalWriters ·
   *  takeTafelPhoto); resolves with that row's id – `null` when the board locked meanwhile */
  take: (file: File) => Promise<string | null>
  /** «Foto aus dem Verlauf»: the uploaded pictures, newest first (lib/tafelPhoto · uploadedPhotos) */
  uploaded: () => readonly { row: string; media: string; url: string }[]
}

export interface TafelPagesProps {
  /** read at the tap that adds a page */
  seed: () => FormSeed
  /** what the «Lagekarte» box's mini Karte draws (components/MiniKarte) */
  scene?: MiniKarteProps
  onOpenKarte?: () => void
  /** the Einsatz's title as it is now — the printed pages' caption and file name */
  title?: () => string
  /** the Einsatz's problems from the Checklisten (lib/problemLink) and the way the Tafel writes
   *  their ticks (a Tendenz, a deletion = an un-tick) – absent: the pages show their own only */
  problems?: { source: ProblemSource; writeTicks: (writes: readonly TickWrite[]) => void }
  /** the ONE undo timeline, as far as a page needs it: an act over the Tafel and the Checklisten
   *  is one step (`group`) */
  history?: { group: () => () => void }
  /** the «Aufträge / Pendenzen» page's view on the Verlauf (workspace/useTafelPendenzen) */
  pendenzen?: PendenzenPort
}

/**
 * Extra context a Whiteboard action attaches to its journal line — and the ONLY thing that makes
 * the row's chevron able to jump back.
 *
 * ⚠️ Every placement passes `annoId` + `x`/`y` + `floor`. Without them the row carried nothing but
 * the plan document, so «Symbol "Löschleitung" auf Plan gesetzt» opened the Gebäude at whatever
 * floor happened to be showing and selected nothing — the Lage's equivalents have always carried
 * their `entityId` and flown to it, and the Plan's simply did not. Rows written before 23.08. have
 * none of this and degrade to exactly that older behaviour (see IncidentWorkspace · focusEvent).
 */
export interface PlanLogExtra {
  kind?: 'symbol' | 'team' | 'history'; annoId?: string; x?: number; y?: number; floor?: number
  /** the sheet the row is about, when it is not the one shown now (a Notiz typed on a sheet that
   *  was left before its session ended) */
  planId?: string
  /** which object a row is ABOUT without making it a jump target — a removal (types ·
   *  TimelineEvent.subjectId), exactly what the Karte's removal row carries */
  subjectId?: string
}

/** `p`, a drag's patch (Whiteboard · showDrag), laid on `a`: a field it holds as `undefined` is
 *  removed, not stored as one (useWbSelectionBar · frameFields) */
function withDragPatch(a: BoardAnno, p: Partial<BoardAnno> | undefined): BoardAnno {
  if (!p) return a
  const out = { ...a, ...p }
  for (const k of Object.keys(p) as (keyof BoardAnno)[]) if (p[k] === undefined) delete out[k]
  return out
}

// Whiteboard / Tafel — pick a plan document as the background, then
// annotate it with draw / text / symbols and place resource chips whose
// timestamp updates each time they are moved. All annotation coordinates are
// normalized 0..1 in plan-image space so they stick across zoom/pan.

export function Whiteboard({ plans, activeId, annos: annosAll, symMul = 1, captionMode = 'off', mapSuppressedCaptions, onChange: onChangeAll, sheetNow, sheetOpen, building, storeysComing = false, floorPack, sheetFloors, onSelectBuilding, onBuildingFace, onReorient, onAddFloor, onRemoveFloor, readOnly: readOnlyProp = false, locked = false, sym, rosterNames = [], rosterRank, onRosterFields, personStatus, fieldHints, onRecent, log, authorName, onStepLabel, emit = () => {}, historyRef, hist, setHist, onCheckpoint, views, measures, fitRef, keysRef, focus, onUnfolded, trupps = NO_TRUPPS, truppColors, placedTeamNames, teamNameTaken, onLinkTrupp, onShowTrupp, truppFinder, ghostTrails = [], onGhostTrail, onTrailDrop, onTeamTrupp, onTeamNewTrupp, onLinkLineTrupp, onLineAttached, historyGroup, undoGroup, onLineDetached, onLineRenumber, truppSeverities, objectName, objectAddress, objectNearby, buildingInfo, readingsChip, incidentId, incidentAddress, incidentPos, onObjectSwitch, planScale = {}, onCalibrate, live = [], photos = [], liveFacts, onPlanLiveMove, onStepEnd, slimTools: slimToolsProp = false, linkViewer = false, planHead = false, verlaufBeside = false, railLabels, tafel, tafelPhotos, presentation, replay = false }: Props) {
  // ⚠️ RIDERS: what lives on a sheet but is not drawn ON it — the Tafel's pages (kind `form`,
  // lib/boardForm) and any board object this build does not understand (lib/workspace ·
  // isPassengerAnno). Nothing positional may see them: every drawing path below reads `annos` —
  // the sheet WITHOUT its riders — and every write is handed back with the riders put back on
  // (`withForms`), so an ink commit can never drop one. The history (useBoardDoc) snapshots the
  // WHOLE list, so ↶ restores both. On a sheet with no riders this is the identity.
  const formAnnos = useMemo(() => annosAll.filter((a) => !isDrawnBoardKind(a.kind)), [annosAll])
  // A symbol's name while it is typed in its panel (ContextPanel · onPatch 'typing'): DRAWN with
  // the sheet, so the glyph's label follows the keystrokes, and written to the sheet once, on the
  // blur – ONE ↶ step with the Anwesenheit filing it causes (patchSymbol). A write per keystroke
  // needed its step laid at the first one, before the filing that only the blur knows.
  const [titleDraft, setTitleDraft] = useState<{ id: string; label: string } | null>(null)
  /** The geometry a drag on the sheet holds, per anno – a vertex, a stroke's body, a turn or size
   *  grip, an Absperrkreis on the stack, the selection bar's ✥ / ⟳. DRAWN with the sheet, so the
   *  ink, its Länge, its grips and the ends attached to it follow the finger, and written to the
   *  sheet ONCE, on release (`landDrag`), onto the sheet as it is then: a write per move rendered
   *  the whole workspace and fed the sync a sample per frame (KP phone 29.11.2026, the Karte's
   *  twin is lib/liveGeometry). `dragLive` is the same map for the release, which may run before
   *  the last move has rendered. It holds only the geometry a move set, never a whole copy, so a
   *  field another device changes during the drag survives the release.
   *  ⚠️ The one thing a user can see: this object's Karte twin (built through the object store and
   *  the georef fit) moves on release, not with the finger – as a Karte object's twin here does. */
  const [dragShown, setDragShown] = useState<Readonly<Record<string, Partial<BoardAnno>>> | null>(null)
  const dragLive = useRef(dragShown)
  const annos = useMemo(() => {
    const drawn = formAnnos.length ? annosAll.filter((a) => isDrawnBoardKind(a.kind)) : annosAll
    const titled = titleDraft ? drawn.map((a) => (a.id === titleDraft.id ? { ...a, label: titleDraft.label } : a)) : drawn
    if (!dragShown) return titled
    // …and a Durchgang rides along with the Wand being dragged, as the write will seat it
    return carryDoors(titled, titled.map((a) => withDragPatch(a, dragShown[a.id])), tileAspectOf(building))
  }, [annosAll, formAnnos, titleDraft, dragShown, building])
  const withForms = (next: BoardAnno[]) => (formAnnos.length ? [...next.filter((a) => isDrawnBoardKind(a.kind)), ...formAnnos] : next)
  // the baked placard glyphs (Kemler auto-derived via lookupUN): the ADR table loads once a
  // numbered Tafel is on the sheet, and they repaint when it lands — see lib/useHazardData.
  const hazardVersion = useHazardData({ un: useMemo(() => anyPlacardUn(annosAll), [annosAll]) })
  const active = plans.find((p) => p.id === activeId) ?? plans[0]
  // The live OSM outline sheet is a SELECTION surface: it exists to pick the building that becomes
  // the Gebäude view, and nothing else — it is the picking FACE of the one «Gebäude» rail tile
  // (lib/useObjectPlans · railPlanTiles). So it carries no drawing apparatus at all —
  // no tool rail, no armable tool, no dock, no draw-on-tap; the footprint tap is the one thing
  // that happens here. See lib/useObjectPlans · isSelectOnlySurface for why it is keyed on the
  // catalog's `osm` property rather than on the tile's name.
  // ⚠️ A DELIBERATE exception to Lage↔Plan tool parity, not drift: a surface that cannot be drawn
  // on must not offer tools that quietly do nothing. Don't "fix" the rail back in.
  // Anything already drawn here before this rule still RENDERS (read-only, no handles) — the
  // board is a synced document and nothing may silently disappear from it.
  const selectOnly = isSelectOnlySurface(active)
  /** THE SHEET, as opposed to the Modul slot `activeId` names — every Einsatzobjekt has a «Modul
   *  2», and everything that belongs to one concrete building's paper (its reference, its measured
   *  shape) is keyed on this. Read this high up because the aspect hook below already needs it. */
  const activeGeorefKey = active?.georefKey ?? activeId
  /** the object sheet on screen, the same before and after the incident binds it (document effect);
   *  on the Gebäude what its storeys come from: another building's stack is another drawing */
  const activeSheet = active?.floorStack && building ? stackSheet(building) : sheetOfGeorefKey(activeGeorefKey)
  // A viewer-only plan (e.g. PV/documentation PDF) is read-only regardless of role: plain
  // pan/zoom, no drawing tools or annotation surface. Folds into the existing readOnly gates.
  const sheetReadOnly = readOnlyProp || active?.viewer === true || selectOnly
  // A photo page takes ink only once its picture is on the board (docs/board-templates.md ·
  // Foto-Seiten): drawn on the placeholder sheet, a mark would land elsewhere on the photo. The
  // strip – going to a page, «+ Seite», «Seite entfernen» – keeps `sheetReadOnly`. Ready means
  // THIS picture has loaded. The loaded queue image stays beneath its incoming rendition;
  // switching to any other picture or page waits for its own dimensions.
  const photoBg = active?.photo && tafelPhotos ? tafelPhotos.background(active.photo) : null
  const localKey = `${activeId}|local`
  const photoKey = photoBg && ('src' in photoBg ? `${activeId}|${photoBg.src}` : 'blob' in photoBg ? localKey : null)
  const [photoShown, setPhotoShown] = useState<string | null>(null)
  const localShowing = photoShown === localKey && photoBg && 'src' in photoBg
  if (photoShown !== null && photoShown !== photoKey && !localShowing) setPhotoShown(null)
  const photoWaiting = !!active?.photo && !localShowing && (photoKey === null || photoShown !== photoKey)
  const readOnly = sheetReadOnly || photoWaiting
  // ── the Tafel's pages (10.10.2026): «Skizze» (this very sheet) plus the template pages added
  // to the Einsatz. Which one THIS device looks at is device-local (lib/tafelPages); a page that
  // went away (↶, another device) falls back to the Skizze by construction.
  // A PHOTO page is not drawn on this sheet: it has a sheet of its own (`active.tafelPage` names
  // its page there), so every page resolves to one of three kinds first – the Skizze (this
  // board), a form (TafelFormPage, `formOpen`) or a photo (the board over its picture, on ITS
  // sheet). On a photo sheet the pages come from the Tafel's own sheet (`tafelPhotos.sheet`).
  const photoPage = active.tafelPage
  const photoSheet = !!photoPage
  const onTafel = (active.id === TAFEL_ID || photoSheet) && !!tafel
  const tafelAnnos = photoSheet ? tafelPhotos?.sheet ?? NO_ANNOS : formAnnos
  const pages = useMemo(() => (onTafel ? findForms(tafelAnnos) : []), [onTafel, tafelAnnos])
  /** «Konzept», «Konzept 2» … — what each page is called (lib/boardForm · pageTitles) */
  const titles = useMemo(() => pageTitles(tafelAnnos), [tafelAnnos])
  // the public demo opens its seeded Einsatz on the first (filled) page, not the empty Skizze;
  // every real Einsatz starts on the Skizze (lib/tafelPages · fallback)
  const [pageSel, setPageSelRaw] = useTafelPage(incidentId, isDemoMode() ? pages[0]?.id : undefined)
  const photoPageIds = useMemo(() => new Set(pages.filter(isPhotoPage).map((p) => p.id)), [pages])
  const page = !onTafel ? SKIZZE
    : photoPage ?? (pages.some((p) => p.id === pageSel && !photoPageIds.has(p.id)) ? pageSel : SKIZZE)
  const formOpen = !photoSheet && page !== SKIZZE
  /** go to a page of the strip – a photo page opens its own sheet, every other the Tafel's – and
   *  keep the open sheet and this device's page together (lib/tafelPhoto · useTafelPhotoSheet) */
  const setPageSel = useTafelPhotoSheet({
    activeId: active.id, photoPage, picked: pageSel, setPicked: setPageSelRaw, photoPageIds, open: onTafel ? tafelPhotos?.open : undefined,
  })
  /** «+ Seite › Foto aus dem Verlauf» is open */
  const [photoPicker, setPhotoPicker] = useState(false)
  // the station's template set — read once the Tafel is first shown (never on the boot path);
  // the bundled FKS set answers until it lands
  const [templates, setTemplates] = useState<readonly BoardTemplate[]>(BUNDLED_TEMPLATES)
  useEffect(() => {
    if (!onTafel) return
    let live = true
    void warmBoardTemplates().then((t) => { if (live) setTemplates(t) })
    return () => { live = false }
  }, [onTafel])
  const georef = useGeorefMode()
  const georefArmed = georef.planId === activeId
  const oneLineHead = useMediaQuery(PHONE_LANDSCAPE_QUERY) && planHead && !georefArmed
  /** the top lane the fit keeps clear: the floating bar, and on the Tafel its page strip too */
  // (the Tafel's page strip stands in the bottom row the chip reserve already keeps clear —
  // `botRes`, lib/whiteboard · bottomInset — so the top reserve is the top bar's alone)
  // …the plan's own head is one line on a phone held sideways, except while «Karte verknüpfen» is armed
  // …and the bar hangs under the phone's own status bar (the iPhone app runs up behind it)
  const headRes = useSafeTop() + (oneLineHead ? TOP_INSET_SIDEWAYS : TOP_INSET)
  // The slim read-only rail (Auswahl · Messen) — never on a viewer-only or selection-only
  // document, which has no tool rail for ANYONE, so a locked editor and a viewer keep seeing the
  // same surface.
  const slimRail = readOnly && slimToolsProp && active?.viewer !== true && !selectOnly
  // Messen left the Plan rail on 29.08. («a distance worth keeping is a drawn Linie») and came
  // BACK on 02.09.: the field kept reaching for the quick throwaway «wie weit?» glance, and a
  // drawn Linie is a journal-logged act, not a glance. See usePlanMeasure's header.
  const planTools = useMemo(() => appConfig.copy.planTools, [])
  const slimPlanTools = useMemo(() => slimTools(planTools, PLAN_READONLY_TOOLS), [planTools])
  const isPhone = useIsPhone()

  // ⚠️ `tool` is DERIVED, not raw state. The armed tool survives a plan switch (this component
  // does not remount between documents), so a Linie armed on the Tafel would arrive still armed
  // on the selection-only Umrisse sheet — with no rail left to disarm it. Forcing the rest tool
  // there closes every create path at once (they all gate on `tool`) instead of gating each.
  // …and what it will place next (components/usePlanTool). Placing one at a time by default (drop
  // to pan + select it after each), or holding the lock to keep placing several, is identical to
  // the Lage map placement model.
  const {
    tool: armedTool, setTool, armTool, pending, pendingLabel, setPending, pendingShape, setPendingShape, placeLock, setPlaceLock,
    paletteOpen, setPaletteOpen, truppPick, setTruppPick,
  } = usePlanTool()
  /** measure node currently in the hand — its cumulative label (25px over the fingertip) steps
   *  aside and the fixed .measure-readout carries the number instead (mirrors MapView) */
  const [measDragNode, setMeasDragNode] = useState<number | null>(null)
  // released ANYWHERE ends the readout — the node drag itself is window-tracked (usePlanMeasure),
  // so the button that started it never reliably sees the up
  useEffect(() => {
    if (measDragNode == null) return
    const clear = () => setMeasDragNode(null)
    window.addEventListener('pointerup', clear, true)
    window.addEventListener('pointercancel', clear, true)
    return () => {
      window.removeEventListener('pointerup', clear, true)
      window.removeEventListener('pointercancel', clear, true)
    }
  }, [measDragNode])
  const tool: BoardTool = selectOnly ? 'pan' : armedTool
  // a plan tool takes the taps: the toasts give way to the top lane meanwhile (lib/toastLane)
  usePlacementLane(tool !== 'pan' && !readOnlyProp)
  const [selId, setSelIdRaw] = useState<string | null>(null)
  // the live vehicle whose read-only sheet is open (ENT.6) – one sheet at a time: selecting
  // anything closes it, and so does the stationary tap on empty paper (useBoardGestures, below)
  const [liveOpen, setLiveOpen] = useState<string | null>(null)
  // ⚠️ While the Trupp form's Ziel is picked on this plan (lib/zielPick) a tap that would select
  // answers instead: a symbol hands over its name, anything else is no pick. Here, at the one
  // setter, so every way in – the chip press, a body tap, a label – keeps the same rule.
  const setSelId = (id: string | null) => {
    if (id && zielPicking()) {
      const a = annosAll.find((x) => x.id === id)
      if (a?.kind === 'symbol') answerZielPick(a)
      return
    }
    if (id) setLiveOpen(null); setSelIdRaw(id)
  }
  // marquee (Mehrfach/lasso) group selection — parity with the Lage map. A separate
  // set from the single selId (which still drives the symbol editor / team actions).
  const [selIds, setSelIds] = useState<string[]>([])
  // …and the mirrored Karte objects the same box caught (D-09), by their twin key
  // (lib/georefTwins · `drawing:<id>` / `content:<id>`). The bar's writers fold each one back
  // through the fit and write the ONE source object on the Karte.
  const [editId, setEditId] = useState<string | null>(null)
  // After ↶, ↷ or a merge from another device the selection stays while its object is on the
  // sheet, and what went drops out (lib/pruneSelection – the Lage's rule too, useMapActions).
  // Arming any tool but Auswahl ends it – the Lage's rule («reaching for a tool means you are
  // done with the detail panel», useMapActions · pick): the rail, a key, the Mehrfach toggle, the
  // palette, Messen's dock alike. Until then the Plan only hid the panel, brought it back after
  // ✕, and the Delete key still reached for the hidden object (usePlanRemoval).
  usePruneSelection({ objects: annos, one: selId, setOne: setSelIdRaw, many: selIds, setMany: setSelIds })
  // «Nothing selected» – a live vehicle's open sheet is a selection too. Arming a tool and the
  // «Leitung zeigen» flash (the focus effect below) both end here.
  const endSelection = () => {
    // unconditional: a prune in the same render may have queued a group's lone member (the
    // `selId` read here is the render's, still null)
    setSelIdRaw(null)
    if (selIds.length) setSelIds([])
    if (liveOpen) setLiveOpen(null)
  }
  useEndSelectionOnArm(tool, 'pan', endSelection)
  // which note has its detail panel open. Since 29.08. TAPPING a note opens it (chipDown) —
  // the same grammar as a symbol, unified across Karte and Plan. Still separate from selId:
  // a freshly PLACED note goes straight into typing (editId) and must not mount the panel
  // over the keyboard, so placement selects without opening this.
  const [notePanelId, setNotePanelId] = useState<string | null>(null)
  // …and which of them was just PLACED, so its panel opens with the caret in the text field
  // (the Karte's twin — IncidentWorkspace · notePlacedId). A one-shot: a later reopen is a read.
  const [notePlacedId, setNotePlacedId] = useState<string | null>(null)
  // style the NEXT note carries, chosen in the armed-tool dock before anything is placed
  const [noteDefaults, setNoteDefaults] = useState<{ size: NoteSize; plain: boolean; color: string }>(
    { size: 'm', plain: false, color: '' },
  )
  // which Georeferenz twin has its source-backed editor open — the Karte's object, mirrored onto
  // this sheet. Its open panel gives the projection the source object's normal selection halo.
  /** The rail and its keys. A second tap puts the tool down – except «Symbol», armed or not: it puts
   *  the picked symbol down and opens the palette afresh (the Lage's pick, GESTURES.14). */
  const pickTool = (id: BoardTool) => {
    if (id === 'symbol') setPending(null)
    armTool(tool === id && id !== 'symbol' ? 'pan' : id)
  }
  /** Where the selected anno was TAPPED (client px), paired with its id so a selection that
   *  arrived some other way can't borrow a stale point. Read only by the panel nudge. */
  const [annoTap, setAnnoTap] = useState<{ id: string; x: number; y: number } | null>(null)
  /** the FIRST of a Rotation's two points, while the second is still being looked for (lib/shapes
   *  · SHAPE_TWO_POINT). Lives and dies with one placement gesture. */
  const [rotStart, setRotStart] = useState<BoardPoint | null>(null)
  // h/w of the document box, plus «is that a measurement of THIS sheet or the A4 seed» — one hook,
  // keyed on the sheet rather than on the Modul slot, because the two questions go wrong together
  // (components/useMeasuredSheet). Seeded and reseeded there; nothing else may set it.
  const { aspect, takeAspect, measured: aspectMeasured } = useMeasuredSheet(activeGeorefKey, active?.orientation)
  const [vp, setVp] = useState({ w: 0, h: 0 })
  // per-team trail visibility, the same as the Karte's (lib/useHiddenTrails)
  const { hiddenTrails, toggleTrail } = useHiddenTrails()
  // Plan-Maßstab (calibration) + Messen (ephemeral distance/area) own their state end to end in
  // usePlanMeasure — see the hook call below, which needs toNorm/floorAt and so cannot sit here.

  const canvasRef = useRef<HTMLDivElement | null>(null)
  // The canvas element as STATE, so effects that attach observers/listeners re-run when it
  // (re)mounts. The viewer-only early return renders WITHOUT the canvas — if the Whiteboard
  // first mounts on a viewer plan, a mount-once ([]) effect sees canvasRef.current === null
  // and never recovers: vp stays 0×0, every later board doc renders collapsed (empty
  // Gebäude, PDFs stuck on «wird geladen»). Stable callback — an inline ref would detach/
  // re-attach every render and loop through setState.
  const [canvasEl, setCanvasEl] = useState<HTMLDivElement | null>(null)
  const setCanvas = useCallback((el: HTMLDivElement | null) => { canvasRef.current = el; setCanvasEl(el) }, [])
  const boardRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  // rail tool buttons, so a tool's option dock can be top-aligned to its button
  const toolBtn = useRef<Record<string, HTMLButtonElement | null>>({})
  // `origin` + `attached` + `detach` are the RELEASE half of the ring language (see the Lage map's
  // EndpointDrag — same shape, board coords instead of lng/lat).
  const [planEndpointDragState, setPlanEndpointDragState] = useState<PlanEndpointDrag | null>(null)
  const planEndpointDrag = useRef<PlanEndpointDrag | null>(null)
  const planDwellTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const setPlanEndpointDrag = (next: PlanEndpointDrag | null) => { planEndpointDrag.current = next; setPlanEndpointDragState(next) }
  // which text note is mid-edit in its field on the sheet (so we checkpoint undo once per edit
  // session, then stream each keystroke live into the anno — like the Lage note title), the
  // sheet it is typed on, its text when the session began and its text so far (typeText … endTextEdit)
  const textEdit = useRef<{ id: string; planId: string; from: string; text: string } | null>(null)
  // …a field that went without a blur, settled after the commit (settleTextEdit), and the
  // leave-document end of an open session, re-pointed every commit like releaseRef
  const textFieldGone = useRef<string | null>(null)
  const leaveTextRef = useRef(() => {})
  // zoom/pan view state (layout-based zoom + focal wheel-zoom) lives in a hook, which also
  // remembers it per plan across a surface switch — `signature` says when a remembered view has
  // gone stale (the plan's image / floor stack / calibration changed under it).
  const viewMemory = views
    ? { views, planId: activeId, signature: boardViewSignature(active, building, planScale[activeId]) }
    : undefined
  // floor-stack: a vertical stack of footprint sheets (top = highest storey). Read before the
  // view hook because the stack zooms one step deeper than a sheet does (see MAX_SCALE_STACK).
  const stack = !!(active.floorStack && building && building.floors.length)
  // the Gebäude also keeps its «+ UG» off the bottom-left chip row (lib/whiteboard ·
  // STACK_CHIP_ROW), and an ordinary sheet keeps its foot off it and off the view bar
  // (bottomInset, sweep B8 + staging review 06.11.2026);
  // `vShift` is where the centre of the lane between bar and row lies — the board transform,
  // the zoom focus (useBoardView) and «centre on» all read it
  /** every storey the building HAS, top-to-bottom – what the eye toggles list, what the document
   *  keeps ink for, and what the Rapport prints, whatever this device has folded away */
  const allFloorsTTB = useMemo(() => (stack ? [...building!.floors].sort((a, b) => b - a) : []), [stack, building])
  // …and which of them THIS DEVICE is looking at (lib/floorPrefs, 16.09.2026). Device-local on
  // purpose: folding a Geschoss away is a way of reading the stack, so it never reaches the synced
  // workspace – the Karte, the other tablets and the Rapport keep the whole building.
  const [hiddenFloors, setHiddenFloors] = useState<number[]>(() => (incidentId ? loadHiddenFloors(incidentId) : []))
  useEffect(() => { setHiddenFloors(incidentId ? loadHiddenFloors(incidentId) : []) }, [incidentId])
  const veryWide = useMediaQuery(VERY_WIDE_QUERY)
  // where the storeys may stand side by side, a gesture keeps the ones it started among
  const floorsTTB = useHeldWhilePressed(useMemo(() => shownFloors(allFloorsTTB, hiddenFloors), [allFloorsTTB, hiddenFloors]), () => stack && veryWide && !isPhone)
  const N = floorsTTB.length || 1
  /** under the one-line head the row stands beside the sheet, not under it (lib/whiteboard ·
   *  besideInsets), and so do the Gebäude's «+ OG» and «+ UG». Not in the Wiedergabe… */
  const beside = oneLineHead && !replay && (stack || chipsBeside(aspect))
  /** …whose scrubber stands LEFT of the plan there (ReplayBar.module.css): the canvas is the room
   *  beside it, and with no chip row and no «+ UG» a sheet runs down to the nav bar. The Tafel keeps
   *  its row of pages, the building picker its way back */
  const besideReplay = oneLineHead && replay && !onTafel && !active.osm
  /** In both, the stack keeps room above and below only for its folded storeys (two strips an end),
   *  and at the top at least for the stair mark, which straddles the edge of the top storey */
  const lowStack = stack && (beside || besideReplay)
  const foldedRoom = (strips: number) => (lowStack ? Math.min(strips, 2) * FOLDED_H : 0)
  const foldedBelow = allFloorsTTB.length - 1 - allFloorsTTB.indexOf(floorsTTB[N - 1])
  const topRes = headRes + Math.max(foldedRoom(allFloorsTTB.indexOf(floorsTTB[0])), lowStack ? 12 : 0)
  // (+ 8: a strip's touch area is 44px, 8px more than the strip on each side – the canvas ends here)
  const botRes = beside || besideReplay ? foldedRoom(foldedBelow) + (lowStack && foldedBelow > 0 ? 8 : 0) : stack ? STACK_CHIP_ROW : bottomInset(isPhone)
  const vShift = (topRes - botRes) / 2
  /** …and where the free lane starts NOW, under the message strip while one stands (Meldeleiste) */
  const stripAt = useSyncExternalStore(stripFoot.subscribe, stripFoot.get, () => null)
  // (+ topRes − headRes: the folded storeys of a sideways stack stand under the strip as well)
  const laneTop = stripAt == null ? topRes : Math.max(headRes, stripAt + STRIP_GAP) + topRes - headRes
  // ⚠️ A sheet drawn from tiles zooms by its PAPER size (lib/planTiles · paperMaxScale): the fit it
  // is measured against is computed further down, so the ceiling lives in state and the view hook
  // reads it through a ref.
  const [paperScale, setPaperScale] = useState<number | null>(null)
  // …and a Gebäude whose storeys are tiled reports how dense its drawings lie on the board
  // (FloorPage · onDensity, board px per paper mm AT FIT), which gives the stack the same rule.
  const [stackDensity, setStackDensity] = useState<number | null>(null)
  const maxScale = stack
    ? (stackDensity ? paperMaxScale(stackDensity, 1, MAX_SCALE_STACK) : MAX_SCALE_STACK)
    : Math.max(MAX_SCALE, paperScale ?? 0)
  const view = useBoardView(canvasRef, canvasEl, viewMemory, maxScale, vShift)
  const { scale, pos, scaleRef, posRef, restRef, applyView, fitView, zoomTo, zoom, clamp: clampScale } = view

  const osm = active.osm
  // the Gebäude's Messungen beside the storeys (ReadingParts · StackReadings): every Messpunkt on a
  // shown storey, once per storey it spans. Not on a phone – there is no lane beside the stack.
  const stackReadings = useMemo(
    () => (stack && !isPhone ? annos.filter((a) => a.kind === 'symbol' && isMeasuredSymbol(a)).flatMap((a) => stackInstances(a, floorsTTB)) : []),
    [stack, isPhone, annos, floorsTTB],
  )
  const putHidden = useCallback((next: number[]) => {
    setHiddenFloors(next)
    if (incidentId) saveHiddenFloors(incidentId, next)
  }, [incidentId])
  /** Fold a storey away, or bring it back. ⚠️ The LAST visible one cannot be folded: a stack with
   *  no tile has nothing left to tap, and the way back would be gone with it. */
  const toggleFloor = (f: number) => {
    if (hiddenFloors.includes(f)) { putHidden(hiddenFloors.filter((x) => x !== f)); return }
    if (floorsTTB.length <= 1) return
    putHidden([...hiddenFloors, f])
  }
  /** Bring a storey back because something is SENDING us there – a stair mark tapped on the tile
   *  below, a Leitung climbing into it. Being sent to a storey that is not on the board would
   *  otherwise pan the view into empty space (or, for the climb, do nothing at all). */
  const revealFloor = (f: number) => { if (hiddenFloors.includes(f)) putHidden(hiddenFloors.filter((x) => x !== f)) }
  /** Every Trupp chip on the stack that is still IN (an out one no longer stands anywhere), with
   *  its alarm tier – what the folded strip names (M7) and what unfolds a storey (F4). */
  const storeyTeams = useMemo<StoreyTeam[]>(() => (stack ? annos.flatMap((a) => {
    if (a.kind !== 'resource' || (a.truppId && trupps.some((t) => t.id === a.truppId && truppOut(t)))) return []
    const tone = truppMarkerTone(a.truppId, trupps, truppSeverities)
    return [{ id: a.id, floor: a.floor ?? 0, name: a.text ?? '', color: a.color, tone: tone === 'warn' || tone === 'crit' ? tone : null }]
  }) : []), [stack, annos, trupps, truppSeverities])
  const teamsOnFolded = useMemo(() => foldedStoreyTeams(storeyTeams, hiddenFloors), [storeyTeams, hiddenFloors])
  // F4 (rare-user round 17.11.2026): a Trupp SET onto a folded storey – here or on another device –
  // or one there whose alarm goes critical brings the storey back; a fold over a Trupp that was
  // already standing there stays. The last look is per incident and sheet, and the first look
  // after a mount, a sheet switch or the Wiedergabe only seeds.
  const lastTeams = useRef<{ key: string; teams: Map<string, Pick<StoreyTeam, 'floor' | 'tone'>> } | null>(null)
  useEffect(() => {
    const key = `${incidentId ?? ''}|${activeId}|${replay}`
    const before = lastTeams.current?.key === key && !replay ? lastTeams.current.teams : null
    const reveal = storeysToReveal(before, storeyTeams, hiddenFloors)
    if (reveal.length) putHidden(hiddenFloors.filter((f) => !reveal.includes(f)))
    lastTeams.current = { key, teams: new Map(storeyTeams.map((t) => [t.id, { floor: t.floor, tone: t.tone }])) }
  }, [storeyTeams, hiddenFloors, incidentId, activeId, replay, putHidden])
  /** The folded-away storeys as strips: where each one belongs between the drawn tiles (`seam` =
   *  how many drawn tiles are above it) and how many folded storeys share that seam. */
  const folded = useMemo(() => {
    let seam = 0, order = 0
    const rows = allFloorsTTB.flatMap((f) => {
      if (floorsTTB.includes(f)) { seam += 1; order = 0; return [] }
      return [{ floor: f, seam, order: order++ }]
    })
    // how many share each seam – the group ABOVE the top tile grows upwards, so it needs to know
    // its own size to keep the storeys in order (the highest one furthest from the board)
    const sizes = new Map<number, number>()
    for (const r of rows) sizes.set(r.seam, (sizes.get(r.seam) ?? 0) + 1)
    return rows.map((r) => ({ ...r, count: sizes.get(r.seam)! }))
  }, [allFloorsTTB, floorsTTB])
  /** how many PDF regions the stack bakes, which is what shares the device's pixel budget – a
   *  storey drawn as two wings is two rasters, not one (lib/pdfRenderBudget · pageCanvasBudget) */
  const drawings = Math.max(N, floorPack ? floorsTTB.reduce((n, f) => n + (floorPack.tiles[f]?.length ?? 0), 0) : 0)
  // (a photo page's sheet has no imageUrl either: its picture is PhotoViewport's, never a PDF)
  const blank = !active.imageUrl && !osm && !stack && !active.photo

  // Active footprint view: buildings picked since auto-orientation carry `src`, so the
  // rendered rings/aspect are derived for the current orientation (oriented by default,
  // or north-up when toggled). Older docs fall back to their stored rings (north-up only).
  /** What the Gebäudeview TURNS: a picked footprint, or – since 16.09.2026 – the plan pack's own
   *  frame as a rectangle in isotropic page space (lib/stackFit · packFrameRing). One ring either
   *  way, so the rotation, the annotation re-glue and the north dial are the same machinery for a
   *  Geschossplan as for an outline. */
  const orientSrc = useMemo(
    () => (building?.pack ? packFrameRing(building.pack) : building?.src?.length ? (building.src as Ring[]) : null),
    [building],
  )
  // a pack's «Längsachse» is its frame's long side; an outline's is its principal axis, computed
  // once when it was picked
  const orientDeg = useMemo(
    () => (building?.pack ? principalAngleDeg(packFrameRing(building.pack)) : building?.orientDeg ?? 0),
    [building],
  )
  const viewAngle = building ? activeViewDeg(building) : 0
  // A8 (29.08.): a DRAG on the north dial rotates the building continuously. While the finger
  // is down this holds the live preview angle – the backdrop AND every annotation turn with it
  // (`previewAnnos`, 28.10.2026); the commit (one reorientTo, through the same remap + undo path
  // as the tap) happens on release, so annotations are WRITTEN exactly once. The release is the
  // Slider's `onCommit`; a gesture cancelled instead drops the preview again (OrientSlider).
  const [dialDragDeg, setDialDragDeg] = useState<number | null>(null)
  const shownAngle = dialDragDeg ?? viewAngle
  /** the turned view of `orientSrc` – present whenever there is something to turn */
  const packView = useMemo(() => (orientSrc ? buildView(orientSrc, shownAngle) : null), [orientSrc, shownAngle])
  const fpView = useMemo(
    () => (packView ?? (building ? { rings: building.rings ?? [building.ring], aspect: building.ringAspect } : null)),
    [packView, building],
  )
  // the align-longest-axis compass only makes sense on the Gebäude floor-stack (whose storeys are
  // drawn from the building footprint). On a module/PDF plan the page is already aligned, so even
  // though a building may be selected at the incident level, the compass must NOT appear there.
  // ⚠️ A PACK may always be turned: its pages are drawn the way the architect's sheet happened to
  // lie, which is exactly what the operator needs to be able to correct. A footprint is only worth
  // offering when its auto-orientation found something to straighten.
  const canOrient = stack && (!!building?.pack || (!!building?.src?.length && Math.abs(orientDeg) > 0.001))
  /** where north is on the paper this stack shows: for an outline, the view angle itself (0 = north
   *  up, by construction); for a pack, the page's own bearing from its map fit, turned by the view.
   *  Null when a pack has no approved fit – then nothing here knows where north is, and the dial
   *  says so instead of pointing somewhere. */
  const northDeg = building?.pack
    ? floorPack?.fit ? floorPack.fit.rotationDeg + shownAngle : null
    : shownAngle

  // the placement press in flight on the ink overlay (components/usePlanCreate · InkTap) — the
  // create tools write it, the rotor's claim ring reads it
  const inkTap = useRef<InkTap | null>(null)
  // …and on a plain sheet that shows a floor pack (Modul 6, its storeys drawn side by side or one
  // per page): the storey drawings, laid onto the board as the board lays its pages, so a symbol
  // placed or moved into one takes its storey, as on the stack (lib/floorPackBinding ·
  // sheetDrawings, withDrawingStorey). Empty on every other sheet and on the stack.
  // The pages come from the renderer's own successful load (PdfViewport · onPages), so a sheet
  // whose first load failed gets its drawings back with «Erneut laden» (Sol review round 2, S3).
  // They are kept on EVERY sheet, whether its floors are known yet or not: the binding can arrive
  // after the load without changing the URL, and the load does not tell twice (round 3, S1).
  const [shownPages, setShownPages] = useState<{ url: string; pages: readonly PageSize[] } | null>(null)
  const storeyDrawings = !stack && sheetFloors?.length && active?.imageUrl && shownPages?.url === active.imageUrl
    ? sheetDrawings(sheetFloors, shownPages.pages) : []

  // Leaving Linie/Fläche mid-shape never silently drops a committable draft: it asks «Speichern ·
  // Verwerfen · Weiterzeichnen» (27.10.2026; the A6 auto-commit of 29.08. before it). The
  // tool-change release lives in usePlanDraft, next to the commit machinery it needs.
  // The half-laid Maßstab tap is ephemeral and usePlanMeasure clears it itself.
  // `releaseRef` serves the release this board's own lifecycle makes — arming the Georeferenz,
  // leaving the DOCUMENT: an effect cleanup's closure is stale (from the render its effect last
  // ran in), while this ref — re-pointed by an every-commit effect below usePlanDraft — still
  // holds the OLD document's closure when the cleanups of the next commit run.
  const releaseRef = useRef<(from: BoardTool, opts?: { ask?: boolean }) => void>(() => {})
  // the tool the live draft was laid under (the release must classify by the tool being LEFT)
  const prevTool = useRef<BoardTool>('pan')

  // measure viewport so the board can be sized to "contain" the plan exactly — keyed to the
  // canvas ELEMENT, not mount, so it attaches when the canvas appears after a viewer-only doc.
  // A LAYOUT effect: measured after the paint, the first frame drew the board at 0 × 0 – every
  // storey label on one spot, the blank sheet's hint a word wide – and jumped to its size (22.12.2026)
  useLayoutEffect(() => {
    const el = canvasEl; if (!el) return
    const ro = new ResizeObserver(() => setVp({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el); setVp({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [canvasEl])

  // warm every plan's bitmap in the background once the viewport is measured, so
  // switching documents is an instant blit rather than a fresh rasterization
  useEffect(() => {
    if (!vp.w || !vp.h) return
    prewarmPlans(plans.filter((p) => p.imageUrl).map((p) => planUrl(p.imageUrl)), vp.w, vp.h)
  }, [plans, vp.w, vp.h])
  // …and the sheets that have a tile pyramid are fetched WHOLE for offline use (lib/planTilePrefetch)
  useEffect(() => {
    const t = setTimeout(() => prefetchPlanTiles(plans.filter((p) => p.imageUrl).map((p) => planUrl(p.imageUrl))), 4000)
    return () => clearTimeout(t)
  }, [plans])

  // in stack mode the board's aspect is driven by the floor count and the BUILDING's own storey
  // band – a flat hall gets flat cards, so the stack is as tall as its drawings need (16.09.2026)
  const tileAR = tileAspectOf(building)
  const effAspect = stack ? N * tileAR : aspect
  /** The sheet's annotations as the held orientation slider shows them: the commit's own re-glue
   *  (lib/reorientAnnos) at the preview angle, onto the board ON SCREEN – the band only follows a
   *  pack's turned frame at the commit, so during the drag the backdrop is drawn into this one.
   *  RENDER ONLY: every write still reads `annos`, and the board takes no presses while it stands
   *  (`previewing` below), so nothing can hit-test or commit a previewed position. Null when no
   *  preview is live. */
  const previewAnnos = useMemo(
    () => (dialDragDeg != null && stack && orientSrc
      ? reorientAnnos(annos, { src: orientSrc, fromDeg: viewAngle, toDeg: dialDragDeg, layout: { boardW: 1, boardH: N * tileAR, floors: N } })
      : null),
    [dialDragDeg, stack, orientSrc, annos, viewAngle, N, tileAR],
  )
  const previewing = previewAnnos != null
  /** what the board DRAWS: the live preview while the slider is held, else the sheet */
  const shownAnnos = previewAnnos ?? annos
  // "contain" the plan in the area below the top bar: full width, but the usable
  // height excludes the top reserve so the fitted plan never sits behind the bar. In the
  // floor-stack we also reserve STACK_VPAD top & bottom so the +OG / −UG pills (which
  // straddle the stack edges) stay fully visible at the default fit.
  // …and the rails: the WINDOW decides whether they are floating side rails or bottom bars, not
  // the canvas width — during the «Karte verknüpfen» split the canvas is half a screen wide with
  // both rails still in place (lib/whiteboard · sideInsets).
  const stackSide = useMemo(() => {
    const base = sideInsets(vp.w, isPhone)
    if (!stack) return base
    // the stack keeps its storey-label gutter free on the left (STACK_LABEL_LANE), and with
    // Messpunkte it moves over for their list too (StackReadings)
    return { ...base, l: base.l + STACK_LABEL_LANE + (stackReadings.length ? STACK_READINGS_LANE : 0) }
  }, [vp.w, isPhone, stack, stackReadings.length])
  const pad = !beside && stack && !lowStack ? STACK_VPAD : 0
  const stackInset = useMemo(() => ({
    ...(beside ? besideInsets(vp.w, stack) : { l: stackSide.l, r: stackSide.r }), top: topRes + pad, bottom: botRes + pad,
  }), [vp.w, stack, stackSide, botRes, topRes, beside, pad])
  // From VERY_WIDE_QUERY up the storeys may stand side by side (lib/floorArrangement, the one owner of
  // where each stands). There the names stand above their storeys, so the label gutter is free.
  const gridSide = useMemo(() => ({ l: GRID_SIDE + (stackReadings.length ? STACK_READINGS_LANE : 0), r: GRID_SIDE + (verlaufBeside ? VERLAUF_LANE : 0) }), [stackReadings.length, verlaufBeside])
  const laidOut = useMemo(() => {
    const w = vp.w - gridSide.l - gridSide.r, h = vp.h - stackInset.top - stackInset.bottom
    const grid = !stack || !veryWide || isPhone ? null
      : floorGrid({ count: N, tileAR, room: { w, h }, stackW: containFit(vp, effAspect, stackInset).w, folded: folded.length })
    return { grid, room: vp, inset: grid ? { ...stackInset, ...gridSide } : stackInset, side: grid ? gridSide : stackSide }
  }, [stack, veryWide, isPhone, vp, stackInset, stackSide, gridSide, N, tileAR, effAspect, folded.length])
  // a gesture measures by the storeys' places and size: they change with its release, not under it
  const { grid, room, inset, side } = useHeldWhilePressed(laidOut, (was, next) => !!(was.grid || next.grid))
  // one identity per layout, so the memo'd PlanAnno (annoBoard below) holds across renders
  const geo = useMemo(() => boardGeometry(stack, floorsTTB, N, grid), [stack, floorsTTB, N, grid])
  const { mapX, mapY, stackY, localY, floorAt, toStack, toDrawn, place, localAt, apart, spanX, spanY } = geo
  const boardAspect = grid ? (spanY * effAspect) / spanX : effAspect
  /** what one storey's width, and the height of all of them, measure at «eingepasst» (px) – in the
   *  stack that is the board itself, in the grid the board is `spanX` × `spanY` of it */
  const fit = useMemo(() => {
    const board = containFit(room, boardAspect, inset)
    return { w: board.w / spanX, h: board.h / spanY }
  }, [room, boardAspect, inset, spanX, spanY])
  // «eingepasst» under a message strip: a view of that fit, not another fit, so a message never moves
  // a sheet somebody has zoomed – nor one a tool, a selection or the georef mode works on
  const rest = { ...restView(room, boardAspect, inset, laneTop + pad), x: 0, top: laneTop, cols: geo.cols, shiftX: apart ? (side.l - side.r) / 2 : 0 }
  useBoardRest(view.takeRest, rest, armedTool !== 'pan' || !!selId || selIds.length > 0 || !!liveOpen || georefArmed)
  const remembered = views?.current[activeId]
  useArrangedView({ view, planId: activeId, geo, floorsTTB, fit, savedCols: remembered && (remembered.cols ?? 1) })
  const atRest = scale === rest.scale && pos.x === 0 && pos.y === rest.y
  // a storey says its density at the CURRENT zoom; the ceiling wants it at fit. Rounded, so the
  // sub-pixel wobble of a re-layout cannot move the ceiling under a finger.
  const takeStackDensity = (now: number) => {
    // `scale` of THIS render – the one the storey measured itself in – never the ref, which a
    // pinch has already moved on
    const atFit = Math.round((now / (scale || 1)) * 100) / 100
    if (atFit > 0) setStackDensity((was) => (was === atFit ? was : atFit))
  }
  const paperMm = usePlanPaperMm(!stack && active.imageUrl ? planUrl(active.imageUrl) : null)
  useEffect(() => {
    setPaperScale(paperMm && fit.w ? paperMaxScale(fit.w, paperMm, MAX_SCALE) : null)
  }, [paperMm, fit.w])
  // Zoom by LAYOUT, not by a CSS scale transform: the board's real pixel size is
  // fit × scale. This re-rasterizes the PDF + SVG symbols + text crisply at the
  // actual zoom instead of bitmap-scaling a 100% texture (which pixelates them).
  const sW = fit.w * scale, sH = fit.h * scale
  const boardW = sW * spanX, boardH = sH * spanY

  /** the board on the glass: its corner, and the client px of one storey's width / of all their heights
   *  (the board rect reflects the transform) */
  const boardUnit = () => {
    const r = boardRef.current?.getBoundingClientRect()
    return r?.width ? { left: r.left, top: r.top, w: r.width / spanX, h: r.height / spanY } : null
  }
  // client point → normalized 0..1 in plan space (stack space, whatever the arrangement)
  const toNorm = (clientX: number, clientY: number): [number, number] | null => {
    const u = boardUnit()
    return u && toStack((clientX - u.left) / u.w, (clientY - u.top) / u.h)
  }
  /** client point → board px, also beside the storeys (toNorm keeps to the nearest one) */
  const toBoardPx = (clientX: number, clientY: number): [number, number] | null => {
    const u = boardUnit()
    return u && [((clientX - u.left) / u.w) * sW, ((clientY - u.top) / u.h) * sH]
  }
  /** a stored point → where it is on the glass */
  const toClient = (floor: number | undefined, x: number, y: number): { x: number; y: number } | null => {
    const u = boardUnit()
    return u && { x: u.left + mapX(floor, x) * u.w, y: u.top + mapY(floor, y) * u.h }
  }

  // --- Plan-Maßstab + Messen (calibration and ephemeral measurement) ---
  // One hook, because both halves share the measurement space: a calibration is only meaningful
  // in the space its reference was drawn in, and a measured path has to be converted into that
  // same space before it can become metres. Nothing here is ever written to the board document.
  // The alignment and the ruler solve the same physical factor. Resolve the live/stored fit
  // before the measuring hook so a linked sheet measures immediately and says «Ref. auto»;
  // there is no second persisted calibration that could drift away from the reference points.
  useGeorefStorage()
  // Opening a sheet is the moment its station data has to be current: the Massstab and the
  // Georeferenz are set by whoever happens to be holding a device, and every OTHER device only
  // read the document once, at boot. Re-reads on plan switch (and on focus, from main.tsx);
  // an unchanged answer notifies nobody, so this costs a render only when something really moved.
  useEffect(() => { void refreshStationPlanScales() }, [activeGeorefKey])
  // …never on a Tafel photo: the picture is not a plan of the object (nothing but Messen asks
  // for its scale, docs/board-templates.md · Foto-Seiten)
  const canGeoref = !osm && !blank && !stack && active?.viewer !== true && !active.photo
  const measureARForGeoref = stack ? 1 / tileAR : 1 / aspect
  // Armed ⇒ the live pairs; otherwise what is stored. Deliberately NOT memoised: both sides are
  // a reference to an array somebody else owns (the mode store, or the station document), so the
  // identity is already stable between renders and a memo would only add a dependency the linter
  // cannot see. `useGeorefStorage()` above is what makes the stored read re-run.
  // measureAR is the plan's width/height — exactly the `planAspect` the fit is taken at. Solved
  // per render rather than memoised: it is a closed-form fit over at most a handful of points,
  // and a memo here would depend on an array identity the linter cannot reason about.
  const georefPairs = georefArmed ? georef.pairs : georefForPlan(activeGeorefKey)?.pairs ?? []
  const georefFit = canGeoref ? fitSimilarity(georefPairs, measureARForGeoref) : null
  // A7 (29.08.): the Gebäude floor-stack is excluded from the georef fit (one similarity can't
  // mean anything across a column of storey copies), but its scale needs no fit at all — the
  // footprint's ground size is known since georeferencing shipped (`geo.spanM`), so the Massstab
  // is derived from geometry alone and a fresh Gebäude measures immediately. Committed view
  // angle on purpose (not the drag preview): the derived factor must match the document the
  // measured lines are glued to. Legacy buildings without `geo` keep the manual calibration
  // path (SrcGeoref's contract: nothing may misbehave without it).
  // …and a PACK stack knows it from the pack's map fit (lib/stackFit): tile → frame → page → ground
  // is one similarity, whose metres per tile unit are the Massstab – «Ref. auto», like a linked sheet.
  const packMPerU = stack && building?.pack && floorPack?.fit ? stackGroundFit(building, floorPack.fit)?.scaleMPerU ?? null : null
  const stackMPerU = packMPerU ?? (stack && building?.src?.length && building.geo
    ? stackScaleMPerU(building.src, building.geo.spanM, viewAngle, N, measureARForGeoref)
    : null)
  const autoScale: PlanScale | undefined = georefFit
    ? { mPerU: georefFit.scaleMPerU, refM: 0, ar: measureARForGeoref }
    : stackMPerU
      ? { mPerU: stackMPerU, refM: 0, ar: measureARForGeoref }
      : undefined
  /**
   * ⚠️ …and this surface tells the station document what SHAPE the sheet is.
   *
   * It is the only one that can. The app shell solves every plan's fit through an aspect recovered
   * from the plan's stored calibration (georefTwins · planAspect), and that number goes stale the
   * moment a Modul PDF is replaced by a differently-shaped sheet — undetectably, because
   * staleness is measured against the very aspect being looked for and the pairs were fitted at
   * the same wrong one. Here the bitmap is on screen and measured. Once per sheet per session,
   * only for a sheet that HAS a reference (the fit is what the number is for), only when it
   * really disagrees, and never from a read-only session: `noteMeasuredAspect` holds all four
   * conditions, so this is just the offer.
   */
  useEffect(() => {
    if (readOnlyProp || !canGeoref || !active || !aspectMeasured) return
    if (!georefForPlan(activeGeorefKey)?.pairs.length) return
    noteMeasuredAspect(activeGeorefKey, measureARForGeoref, planAspect(active, getStationPlanScales(), planScale[activeId]))
  }, [readOnlyProp, canGeoref, active, aspectMeasured, activeId, activeGeorefKey, measureARForGeoref, planScale])
  // which drawing a kept Messen path belongs to (usePlanMeasure · measureSheetKey)
  const measureSheet = useMemo(() => measureSheetKey(active, building, floorsTTB, floorPack), [active, building, floorsTTB, floorPack])
  const planMeasure = usePlanMeasure({ activeId, sheet: measureSheet, stack, aspect, tileAR, planScale, geo, tool, setTool, toNorm, log, onCalibrate, canCalibrate: !readOnly, memory: measures, autoScale })
  const {
    calNodes, calPrompt, refMInput, setRefMInput, savePrompt, setSavePrompt,
    measMode, setMeasMode,
    measureAR, activeScale, scaleAuto, scaleStale, calibrated, planMetres,
    measPath, setMeasPath, measFresh, measMpts, measLenM, measAreaM2, measPerimM, resetEphemeral,
    measNodeDown, measMove, measUp, measDragging, measInsert, measDelete, measPress,
    closeCalPrompt, commitCalibration,
  } = planMeasure
  /**
   * The sheet's own ground width in metres — one normalized sheet width is `mPerU · measureAR`,
   * because the measurement space is `(nx · measureAR, ny)` (lib/planScale's header) and a stored
   * `x`/`sizeN` is a fraction of the WIDTH. Identical to `georefTwins · planGroundWidthM` for a
   * georeferenced sheet (`activeScale.mPerU` is then the fit's `scaleMPerU`), but it also answers
   * for a Gebäude stack and for a hand-calibrated plan, which is exactly what «the plan knows its
   * scale» has to mean. Null on a sheet that does not know.
   */
  const planWidthM = activeScale ? activeScale.mPerU * measureAR : null
  /** …so a Rotation on a scaled sheet states the same 300 m / 20–45 m / 20 km the Karte does
   *  (lib/shapes · rotationBoundsN). Read by the placement tap, the two end grips and the ±
   *  «Länge» stepper, so all three agree with each other and with the map. */
  const rotN = rotationBoundsN(planWidthM)

  // --- Karte verknüpfen (Georeferenz) — components/usePlanGeoref ------------------------------
  const {
    georefApproved, georefState, georefChipShown, beginGeoref,
    qualityFor, setQualityFor, georefQuality, georefTransferOpen, setGeorefTransferOpen, georefTransferTargets, transferGeoref,
  } = usePlanGeoref({
    plans, active, activeId, activeGeorefKey, georef, georefArmed, georefPairs, georefFit, canGeoref, readOnly, linkViewer,
    measureAR, boardRef, replay,
  })
  /** The Massstab pill's own lamp (18.09.2026) — the phone pill is icon + lamp and nothing else,
   *  so this dot is all that is left of «Ref. 25 m» / «nicht kalibriert» / «Massstab neu prüfen».
   *  The mapping is a pure helper (planScale · scaleLampTone) so the tones cannot drift from the
   *  branches the chip below actually renders. A scale DERIVED from the Kartenverknüpfung is only
   *  as trustworthy as that fit, so it borrows the georef chip's own warn state. */
  const scaleTone = scaleLampTone({
    auto: scaleAuto, autoFromFit: !!georefFit, fitWarn: georefState.warn, stale: scaleStale, calibrated,
  })
  // ⚠️ ONE mode at a time — the same clean slate a document switch makes (see the reset above).
  // Arming hides the tool rail, and until 26.08. that was ALL it did: the tool stayed armed
  // underneath, so a Messen path kept its handles, a create tool kept its `.wb-ink` layer and a
  // selected object kept its vertex grips — every one of them drawn ABOVE the pairing layer
  // (z 7/8 vs the capture's z 6). A tap meant for a reference point then dragged a node or
  // extended a line, and a hold armed a node delete. The rail being gone is exactly why this has
  // to be a real reset and not a visual one: there is no way back to «Auswahl» while the mode runs.
  useEffect(() => {
    if (!georefArmed) return
    // …and arming the mode leaves the draft: a committable one is SAVED (with a toast) rather than
    // asked about — «Weiterzeichnen» could not re-arm a tool under the running Georeferenz
    releaseRef.current(tool, { ask: false })
    setSelId(null); setSelIds([]); setEditId(null)
    resetEphemeral() // the calibration nodes usePlanMeasure owns
    armTool('pan')
  }, [georefArmed]) // eslint-disable-line react-hooks/exhaustive-deps
  const georefView: PlanViewApi = { toNorm, applyView, zoomTo, scaleRef, posRef, canvasEl, boardRef }

  // --- Zwillinge: what the Karte lends this sheet ---------------------------------------------
  // Projected HERE, against this sheet's own `georefFit`, so a twin can never disagree with the
  // reference crosses drawn beside it — the app shell resolves a plan's aspect from its stored
  // calibration, while this surface has actually measured the bitmap (usePlanMeasure · measureAR).
  //
  /** A live VEHICLE dropped on the paper: folded back through this sheet's own fit and handed to
   *  the Karte's writer, which turns it into the same held-in-place override the Karte writes.
   *  `georefFit.toMap` is the exact inverse of the projection that drew the mark, so it lands
   *  where it was dropped. Gated on `readOnly`: a viewer may look and nothing more. */
  const moveLiveMark = useCallback((id: string, pt: { x: number; y: number }, phase: 'start' | 'move' | 'end') => {
    if (readOnly || !georefFit || !onPlanLiveMove) return
    const c = georefFit.toMap(pt)
    onPlanLiveMove(id, [c.lng, c.lat], phase)
  }, [readOnly, georefFit, onPlanLiveMove])


  // Annotation document + per-plan undo/redo (the set/commit mutation funnel, audit-emitting CRUD,
  // and the global-TopBar history wiring) live in useBoardDoc; the gesture handlers and render
  // below call the returned mutators exactly as before. The keyed history MAP itself is passed
  // through from the caller — it has to outlive this component's unmount (see Props · hist).
  // which drawing's label is being typed right now (one undo step per edit, not per keystroke)
  const labelLive = useRef<string | null>(null)
  // …and the same for a note's TEXT in the detail panel: the panel streams every keystroke
  // (ContextPanel · onPatch 'typing') so the note updates under the finger, exactly as it does on
  // the Lage. Checkpoint once when typing starts, emit once on blur — otherwise «Sicherung» is
  // nine undo steps and nine audit rows. (A symbol's name is a draft instead: `titleDraft`.)
  // `from` is the Notiz's text when the typing began and `planId` the sheet it began on, for its
  // Verlauf row; `steppedOver` once a ↶ / ↷ on the board ran while it was open (onRestore)
  const titleLive = useRef<{ id: string; planId: string; from: string; steppedOver?: boolean } | null>(null)
  /** ↶ / ↷ on the Tafel lands where the step was: the page it changed, else the Skizze. Any ↶ / ↷
   *  also closes the Notiz editor on the sheet (useBoardDoc · undo) and takes its typing session
   *  with it, so the field's end (endTextEdit) writes no row with the text the step took back. */
  const onRestore = (from: BoardAnno[], to: BoardAnno[]) => {
    textEdit.current = null
    // …and the panel's typing session writes no row with a text the step may have taken back
    if (titleLive.current) titleLive.current = { ...titleLive.current, steppedOver: true }
    if (!onTafel) return
    const was = new Map(from.filter((a) => a.kind === 'form').map((a) => [a.id, JSON.stringify(a)]))
    const changed = to.find((a) => a.kind === 'form' && was.get(a.id) !== JSON.stringify(a))
    if (changed) { setPageSel(changed.id); return }
    const gone = [...was.keys()].some((id) => !to.some((a) => a.id === id))
    if (gone || formOpen) setPageSel(SKIZZE)
  }
  // every board write leaves through here: a Durchgang rides along with the Wand that write moved,
  // and lets go of one it deleted (lib/grundriss · carryDoors) – ↶ / ↷ restores are left as they are
  const writeBoard: typeof onChangeAll = (next, ...opts) =>
    onChangeAll(opts[0]?.gesture === false ? next : carryDoors(annosAll, next, tileAR), ...opts)
  const boardDoc = useBoardDoc({
    annos: annosAll, onChange: writeBoard, emit, activeId, selId, setSelId, editId, setEditId, historyRef, hist, setHist, onCheckpoint, onStepEnd, onRestore, locked,
  })
  const { pushPast, add, patch, patchCommit, remove: removeOne } = boardDoc
  /** set once the sheet's unmount wrote the drag it was holding (below). A release that still
   *  arrives after it – the armed ✥ / ⟳ closes its gesture in a PASSIVE cleanup, after this layout
   *  one (lib/useArmedTransform) – finds the gesture written and writes nothing: it wrote twice,
   *  and logged rows the unmount never does (review of #904, 29.11.2026). Only a real unmount
   *  holding a drag sets it, so StrictMode's mount-time cleanup cannot. */
  const dragWritten = useRef(false)
  /** a frame that holds the WHOLE drag: replaces what was shown (the selection bar, whose frame
   *  is every member's patch against the press – useWbSelectionBar · frameFields) */
  const showDragFrame = (shown: Readonly<Record<string, Partial<BoardAnno>>>) => {
    if (dragWritten.current) return
    boardDoc.track()
    dragLive.current = shown
    setDragShown(shown)
  }
  /** a drag's move: shown, not written (see `dragShown`) – `p` adds to what the drag holds */
  const showDrag = (shown: Readonly<Record<string, Partial<BoardAnno>>>) => {
    const next = { ...dragLive.current }
    for (const [id, p] of Object.entries(shown)) next[id] = { ...next[id], ...p }
    showDragFrame(next)
  }
  const showDragOf = (id: string, p: Partial<BoardAnno>) => showDrag({ [id]: p })
  /** a drag's release: what it holds, written once onto the sheet as it is now (an anno another
   *  device removed meanwhile is not brought back, a field it changed stays – the patch holds
   *  only the geometry). Hands back every anno the write touched AS STORED, for the audit row –
   *  the dragged ones and the Durchgänge it seated on a moved Wand (lib/grundriss · carryDoors),
   *  so a row names what the sheet stores, not the last rendered frame; a removed one is not in
   *  it, so it gets no row. `null`: the gesture was written already (the unmount below) – the
   *  caller writes and logs nothing more.
   *  ⚠️ «As it is now» is the STORE's sheet (`sheetNow`), not this render's: a removal that had
   *  not rendered yet was written back from the stale props, with a board.move row (third review
   *  of #904, 29.11.2026). */
  const landDrag = (): Readonly<Record<string, BoardAnno>> | null => {
    if (dragWritten.current) return null
    const shown = dragLive.current
    if (!shown) return {}
    dragLive.current = null
    const now = sheetNow?.() ?? annosAll
    const next = now.map((a) => withDragPatch(a, shown[a.id]))
    // writeBoard carries the same doors again and finds them seated: a no-op
    const seated = carryDoors(now, next, tileAR)
    boardDoc.set(seated)
    setDragShown(null)
    return Object.fromEntries(seated.flatMap((a, i) => (shown[a.id] || a !== next[i] ? [[a.id, a]] : [])))
  }
  // A drag the sheet unmounts under (the Karte/Plan switch, another Einsatz opened) is written as
  // it was last shown: what the user saw is what the sheet stores, as when every move was written.
  // Dropping it left its undo step behind with nothing in it (review of #904, 29.11.2026). No audit
  // row, as before – that is the release's, and the release never came.
  useCommitDraftOnUnmount(() => {
    if (!dragLive.current) return
    landDrag()
    dragWritten.current = true
  })
  const set = (next: BoardAnno[]) => boardDoc.set(withForms(next))
  const commit = (next: BoardAnno[]) => boardDoc.commit(withForms(next))

  // ── a Tafel page: added, written on, printed, removed — components/usePlanTafelPages ─────────
  const { addPage, addPhotoPage, editPage, viewOf, printPages, printing, removePage } = usePlanTafelPages({
    onTafel, pages, titles, page, setPageSel, readOnly: sheetReadOnly, tafel, incidentId, add, patchCommit, annos: annosAll, commit: boardDoc.commit, emit, log, onStepLabel,
    photoSheet, photos: tafelPhotos, setHist, onCheckpoint, onStepEnd,
  })
  /** «+ Seite › Foto aufnehmen / aus der Mediathek»: the picture becomes its Verlauf row first
   *  (the quick photo's path), then the page that names that row */
  const takePhotoPage = (file: File) => {
    if (!tafelPhotos || sheetReadOnly) return
    // `null`: the board locked (replay, the tab lock) while the picture was prepared
    void tafelPhotos.take(file).then((row) => { if (row) addPhotoPage({ row }) })
  }
  // expose fit-to-view (the phone top bar's Fit button calls it; tablet/desktop use the view bar)
  useEffect(() => { if (fitRef) fitRef.current = fitView; return () => { if (fitRef) fitRef.current = null } })
  /**
   * Cmd/Ctrl+D — duplicate the ONE selected annotation, a small nudge away so the copy is visibly
   * offset and separately selectable (A22). The Karte's own semantics (useMapActions ·
   * duplicateSelection) and the same copy rules (lib/duplicate · duplicateAnno): one object at a
   * time, one undo step, one «Objekt dupliziert» row, and the selection moves to the copy.
   *
   * Deliberately NOT wired for a Mehrfach group or for a mirrored object — neither is on the
   * Karte either. A group would need a per-item id remap (and, on the Kroki, would have to decide
   * what a copied attachment points at); a twin's source lives in the other document, and this
   * surface's `add` writes only its own.
   */
  const duplicateSelection = () => {
    if (readOnly || selIds.length > 1) return
    const src = annos.find((a) => a.id === selId)
    if (!src) return
    const id = newId(DUP_PREFIX[src.kind])
    // the nudge may carry the copy across a storey drawing's edge: it takes that drawing's storey,
    // as a move from the source's place would (Sol review round 2, S4)
    const copy = withDrawingStorey(src, duplicateAnno(src, id, () => [...annos.filter((a) => a.kind === 'resource').map((a) => a.text), ...(placedTeamNames?.() ?? [])]), storeyDrawings)
    add(copy)
    setSelId(id); setSelIds([])
    log('layers', appConfig.copy.log.duplicated, { annoId: id, x: copy.x ?? copy.pts?.[0]?.[0], y: copy.y ?? copy.pts?.[0]?.[1], floor: copy.floor })
  }

  useEffect(() => {
    if (isPhone && active.id === 'tafel' && tool === 'measure') setTool('pan')
  }, [isPhone, active.id, tool, setTool])

  // expose tool-pick + zoom + duplicate to the keyboard-shortcut layer. Semantic ids (from App) →
  // Plan tools; the rest tool is 'pan' (the plan pans on empty canvas), 'note'→'text',
  // 'team'→'resource'. No dep array (mirrors fitRef) so the handle always closes over live state.
  useEffect(() => {
    if (!keysRef) return
    const MAP: Partial<Record<ToolCmd, BoardTool>> = { select: 'pan', lasso: 'lasso', symbol: 'symbol', line: 'line', area: 'area', circle: 'circle', note: 'text', team: 'resource', measure: 'measure' }
    keysRef.current = {
      pickTool: (cmd) => {
        if (formOpen || truppPick || georefArmed) return // a Tafel PAGE is a form, «Welcher Trupp?» a dialog, Georeferenz takes the taps: no tool to arm
        if (selectOnly || (isPhone && active.id === 'tafel' && cmd === 'measure')) return // the Umrisse sheet arms nothing — by keyboard either (see selectOnly)
        const id = MAP[cmd]
        // on a parked or locked sheet only what its rail still offers, if it stands there at all.
        // A photo page whose picture still loads is neither: its tool arms now and its overlay
        // follows (see `creating`)
        if (id && (!sheetReadOnly || (slimRail && isPlanReadOnlyTool(id)))) pickTool(id)
      },
      zoom: (f) => zoom(f),
      duplicate: () => duplicateSelection(),
    }
    return () => { if (keysRef) keysRef.current = null }
  })

  // every tap-to-place tool needs the .wb-ink capture overlay mounted — INCLUDING 'shape'
  // (the palette's Rauch/Rechteck/Pfeil forms). Omitting 'shape' left its overlay off the
  // Plan, so arming a shape froze the surface: the tap placed nothing and, with no overlay,
  // the board couldn't pan either. placeNode already handles 'shape'.
  // …but none on a photo page before its picture is there (`photoWaiting`): a tool armed by key or
  // on another sheet would place its mark on the placeholder
  // …and on a sheet nobody may write (`readOnly`) only Messen, which writes nothing: a tool armed
  // before the plan was locked or parked must not take the taps meant for looking
  const creating = !photoWaiting && (tool === 'measure' || (!readOnly && (tool === 'line' || tool === 'area' || tool === 'circle' || tool === 'text' || tool === 'symbol' || tool === 'shape' || tool === 'resource' || tool === 'scale')))
  /** a two-point shape (Rotation) is armed: each of its two taps may claim a symbol, and it does
   *  so by dwelling — press, hold until the ring closes, let go (lib/shapes · SHAPE_TWO_POINT) */
  const rotPlacing = tool === 'shape' && !!pendingShape && SHAPE_TWO_POINT[pendingShape] && !readOnly
  // Derived guard, not per-exit bookkeeping (the Lage map has the same one): the moment the
  // two-point gesture stops being armed, its first point is meaningless — left behind, it drew
  // an orphaned anchor dot in pan mode and silently became one end of the NEXT Rotation.
  useEffect(() => {
    if (!rotPlacing) { setRotStart(null); clearRotMagnet() }
  }, [rotPlacing]) // eslint-disable-line react-hooks/exhaustive-deps
  // symbols/notes are sized smaller on the Gebäude floor-stack (small storey tiles) than on the
  // full-page module plans, so they don't dwarf the building outline — closer to the Lage map feel
  // Symbol/note size: on a PDF plan, scale it to the board WIDTH (= one page's width, since stitched
  // multi-page plans stack pages vertically at the same width). A fixed px size looked right on a
  // single page but went gigantic on a tall multi-page stitch (where the board is narrow); this keeps
  // a symbol ~the same fraction of a page whether the plan is 1 page or 6. The Gebäude floor-stack
  // keeps its own tuned sizes. (~0.085·fit.w ≈ 42 on a typical single A4 portrait.)
  // ⚠️ The stack never draws a symbol under the Lage's floor (lib/mapView · SYM_MIN, 28 px): the
  // board slider's 0.7 default is sized for Modul sheets and took the stack's glyphs to ~20 px,
  // smaller than their own caption plates (hill climb r19, Opus 1). The slider still grows them;
  // below 1 it has nothing left to shrink here. Draw size only – nothing stored changes.
  const symBase = stack ? SYM_MIN * Math.max(1, symMul) : Math.max(16, Math.min(52, fit.w * 0.085)) * symMul
  // …but a stack NOTE's text is the Lage note's --fs-1 (12.5), and its box never wraps narrower
  // than the Lage's either (lib/notes · stackNoteBoxPx): at 10 px it sat under the app's floor
  const txtBase = stack ? 12.5 : Math.max(7, Math.min(16, fit.w * 0.026))

  // Resolve every magnetic Plan line once in stacked-board screen space. The optional floor on
  // each point lets one polyline cross storeys while legacy two-tuples inherit anno.floor.
  // The dragged endpoint follows the FINGER, fed into resolution with its own attachment ignored, so
  // attached branch lines follow the node live (move + carry) rather than snapping only on release.
  const attachmentLines: AttachableLine<BoardPoint>[] = shownAnnos
    .filter((a) => a.kind === 'draw' && (a.pts?.length ?? 0) >= 2)
    .map((a) => {
      const drag = planEndpointDragState?.id === a.id ? planEndpointDragState : null
      // side by side the storey decides where a point stands, also for what couples to it: one without
      // its own is on the line's
      const pts = apart ? a.pts!.map(([x, y, f]): BoardPoint => [x, y, f ?? a.floor ?? 0]) : a.pts!
      if (!drag) return { id: a.id, points: pts, teilstueck: a.teilstueck, width: a.width, startAttachment: a.startAttachment, endAttachment: a.endAttachment }
      const idx = drag.endpoint === 'start' ? 0 : a.pts!.length - 1
      return {
        id: a.id, points: pts.map((p, i) => (i === idx ? drag.point : p)), teilstueck: a.teilstueck, width: a.width,
        startAttachment: drag.endpoint === 'start' ? undefined : a.startAttachment,
        endAttachment: drag.endpoint === 'end' ? undefined : a.endAttachment,
      }
    })
  // Which drawn Leitungen carry a Trupp whose contact clock has run out — the halo map for the ink
  // layer. Keyed by anno id; only warn/crit appear, so a quiet plan builds an empty object.
  const truppTones = useMemo(() => {
    const out: Record<string, 'warn' | 'crit'> = {}
    for (const a of annos) {
      if (a.kind !== 'draw') continue
      const tr = truppForLine(a, trupps)
      if (!tr) continue
      const tone = truppLineTone(tr, truppSeverities?.[tr.id] ?? 0)
      if (tone === 'warn' || tone === 'crit') out[a.id] = tone
    }
    return out
  }, [annos, trupps, truppSeverities])
  // The Trupp chips whose Trupp is out (anno ids): their trail – breadcrumbs and polyline – wears
  // the chip's done dim (`.raus`), so the whole group recedes together.
  const outTrails = useMemo(() => new Set(annos
    .filter((a) => a.kind === 'resource' && a.truppId && trupps.some((t) => t.id === a.truppId && truppOut(t)))
    .map((a) => a.id)), [annos, trupps])

  const resolvedPts = new Map<string, BoardPoint[]>()
  const { chipSizes, chipRef } = useWbChipSizes()
  /** The box a plan object offers an attaching line, in board px. A team chip is a left-anchored
   *  STRIP — its stored point is the DOT, so its body hangs to the RIGHT of that point rather than
   *  around it (see the wb-anno transform); `dx` puts the box back over the chip. Its size is the
   *  chip as RENDERED (useWbChipSizes, 11.10.2026): the resting strip is as wide as its name, the
   *  selected pill is two rows under a 1.12 scale about its own centre, and the old fixed ~76×44
   *  guess put a docked arrow's tip on the selected pill's name. 76×44 stays the fallback for a
   *  chip not measured yet (first frame, jsdom). */
  const attachBox = (a: Pick<BoardAnno, 'kind' | 'id'>) => {
    if (a.kind !== 'resource') return { width: symBase, height: symBase, dx: 0 }
    const m = chipSizes[a.id]
    if (!m) return { width: 76, height: 44, dx: 76 / 2 - TEAM_DOT_PX / 2 }
    const sel = selId === a.id
    const k = sel ? CHIP_SEL_SCALE : 1
    // the anchor offset of the wb-anno transform: the dot's centre at rest, the cap when selected
    return { width: m.w * k, height: m.h * k, dx: m.w / 2 - (sel ? TEAM_PILL_CAP_PX : TEAM_DOT_PX / 2) }
  }
  /** Lines whose END wears an arrowhead — an attached arrow end stops at the glyph's edge
   *  (lib/lineAttachments · arrowEdgePadPx) instead of tucking under it. */
  const arrowLines = new Set(annos.flatMap((a) => (a.kind === 'draw' && a.arrow ? [a.id] : [])))
  /**
   * Every MIRRORED Karte object this sheet offers a docking Leitung — the same kinds a native
   * plan symbol/chip offers (lib/lineAttachments · MAGNET_ANNO_KINDS). A hose that reaches the
   * mirrored TLF has reached the TLF; nothing on the surface said why it could not (D-08).
   * ⚠️ The stored attachment names an object in the KARTE's document. See the Lage's twin of this
   * list (MapView · twinMagnets) for what that costs: the live surfaces resolve it, print and
   * a far-side delete fall back to the stored point, which resolveLinePoints already does safely.
   */
  const objectPoint = (id: string, toward: BoardPoint, attachment: LineAttachment, source: AttachableLine<BoardPoint>): BoardPoint | null => {
    const target = shownAnnos.find((a) => a.id === id && isMagnetAnno(a)) ?? null
    if (!target || target.x == null || target.y == null || !sW || !sH) return null
    const floor = target.floor ?? 0
    const box = attachBox(target)
    const center: [number, number] = [mapX(floor, target.x) * sW + box.dx, mapY(floor, target.y) * sH]
    const tp: [number, number] = [mapX(toward[2] ?? floor, toward[0]) * sW, mapY(toward[2] ?? floor, toward[1]) * sH]
    // negative padding = the endpoint lands just INSIDE the glyph, so the stroke disappears
    // under the symbol instead of stopping short of it (see attachInsetPx) — except an ARROW end:
    // its head is painted above the objects, so it stops at the edge instead (arrowEdgePadPx)
    const arrowEnd = attachment === source.endAttachment && arrowLines.has(source.id)
    const pad = arrowEnd ? arrowEdgePadPx(source.width ?? 5) : -attachInsetPx(source.width)
    const p = boundaryPoint({ shape: 'rect', center, width: box.width, height: box.height, rotation: target.rotation }, tp, pad)
    return [...localAt(floor, p[0] / sW, p[1] / sH), floor]
  }
  const linePoint = (target: AttachableLine<BoardPoint>, endpoint: LineEndpoint, attachment: LineAttachment, resolved: BoardPoint): BoardPoint => {
    if (!(endpoint === 'end' && target.teilstueck) || attachment.port == null || target.points.length < 2) return resolved
    const q = target.points[target.points.length - 2], floor = resolved[2] ?? q[2] ?? 0
    const ppx: [number, number] = [mapX(resolved[2], resolved[0]) * sW, mapY(resolved[2], resolved[1]) * sH], qpx: [number, number] = [mapX(q[2], q[0]) * sW, mapY(q[2], q[1]) * sH]
    const port = forkPortPoint(ppx, qpx, target.width ?? 4, attachment.port)
    return [...localAt(floor, port[0] / sW, port[1] / sH), floor]
  }
  for (const l of attachmentLines) resolvedPts.set(l.id, resolveLinePoints(l, { lines: attachmentLines, objectPoint, linePoint }))
  // ⚠️ seeded from a selected symbol, never a Trupp chip – the Lage's rule (MapView · relationship)
  const relationship = relationshipNetwork(attachmentLines, selId && attachmentLines.some((l) => l.id === selId) ? [selId] : [], selId && annos.some((a) => a.id === selId && a.kind === 'symbol') ? [selId] : [])
  // resolvedPts already carries the dragged endpoint at the finger position (attachmentLines injects
  // it above), so the anno list needs no second override.
  const renderAnnos = shownAnnos.map((a) => (resolvedPts.has(a.id) ? { ...a, pts: resolvedPts.get(a.id)! } : a))
  // the Leitungen's end tags, each on the first spot of its line that covers no symbol, Trupp chip
  // or earlier tag (lib/endTagSpots · planEndTagSpots, sweep 28.10.2026 #8b)
  const tagSpots = planEndTagSpots(renderAnnos, renderAnnos.flatMap((a) => {
    if (a.kind !== 'symbol' && a.kind !== 'resource') return []
    const { width, height, dx } = attachBox(a)
    const cx = mapX(a.floor, a.x ?? 0.5) * sW + dx, cy = mapY(a.floor, a.y ?? 0.5) * sH
    return [{ x: cx - width / 2, y: cy - height / 2, w: width, h: height }]
  }), sW, sH, geo)

  /** Every placed Trupp chip on this sheet, as the one-Trupp rule reads them (a Plan's `resource`
   *  is the Karte's team marker — lib/truppLines · TruppMarker). */
  const planTruppMarkers = () => annos.flatMap((a) => (a.kind === 'resource' ? [{ id: a.id, truppId: a.truppId }] : []))
  const planCandidatesAt = (sourceId: string, pointer: [number, number], floor: number, draftStart?: LineAttachment): MagneticTarget[] => {
    // where the storeys stand apart, only what is on the pointer's own – the next one is a gap away
    const reach = (f: number | undefined) => !apart || (f ?? 0) === floor
    // ── EINE Leitung, EIN Trupp, schon am Magneten (lib/truppLines · markerTakesLineEnd) ──
    // The Plan's twin of the Lage rule (MapView · candidatesAt): a hose that already has a crew
    // does not see another Trupp's chip as a target at all — only its own, so a coupling pulled
    // off can be put back. A draft is judged by the claim its first end already made.
    const srcLine: LinkableLine | undefined = annos.find((a) => a.id === sourceId && a.kind === 'draw')
      ?? (sourceId === '__draft__' ? { id: sourceId, truppId: truppIdForAttachment(draftStart, planTruppMarkers()) } : undefined)
    const objects: MagneticTarget[] = annos
      .filter((a) => isMagnetAnno(a) && a.x != null && a.y != null && reach(a.floor)
        && (a.kind !== 'resource' || markerTakesLineEnd(srcLine, trupps, { id: a.id, truppId: a.truppId })))
      .map((a) => {
        const box = attachBox(a)
        const center: [number, number] = [mapX(a.floor, a.x!) * sW + box.dx, mapY(a.floor, a.y!) * sH]
        const edge = boundaryPoint({ shape: 'rect', center, width: box.width, height: box.height, rotation: a.rotation }, pointer)
        return { key: `object:${a.id}`, target: { kind: 'object', id: a.id }, point: edge, defaultRouting: DEFAULT_OBJECT_ROUTING, ...(a.kind === 'resource' ? { trupp: true as const } : {}) }
      })
    const lines = lineEndTargets(renderAnnos
      // a Wand is layout: no Leitung couples onto its end
      .filter((a) => a.kind === 'draw' && !a.role && a.id !== sourceId && (a.pts?.length ?? 0) >= 2)
      .map((a) => {
        const pts = a.pts!, px = (p: BoardPoint): [number, number] => [mapX(p[2] ?? a.floor, p[0]) * sW, mapY(p[2] ?? a.floor, p[1]) * sH]
        return { id: a.id, teilstueck: a.teilstueck, width: a.width, start: [px(pts[0]), px(pts[1])], end: [px(pts[pts.length - 1]), px(pts[pts.length - 2])] }
      }), attachmentLines, sourceId).filter(({ target }) => {
      // by the storey the end is drawn on: a docked end stands on its target's
      const line = target.kind === 'line' ? renderAnnos.find((a) => a.id === target.id) : undefined
      return !line || target.kind !== 'line' || reach(line.pts?.[target.endpoint === 'start' ? 0 : line.pts.length - 1]?.[2] ?? line.floor)
    })
    return [...objects, ...lines]
  }
  const planAttachmentFor = (c: MagneticTarget): LineAttachment => candidateAttachment(c, attachmentLines)

  // --- the draft in the hand, its magnet, the commit funnel, the leave release and the Grundriss
  // presets — components/usePlanDraft ---
  const planDraft = usePlanDraft({
    tool, setTool, sheetKey: activeSheet, annos, add, log, setSelId, onLineAttached, historyGroup,
    sW, sH, geo, stack, outlinePx: (f) => stackOutlinePx(f),
    planCandidatesAt, planAttachmentFor, planEndpointDragState, prevToolRef: prevTool, locked, sheetOpen,
    onContinue: () => setPaletteOpen(false),
  })
  const {
    lineMode, areaMode, draft, setDraft, circleDraft, setCircleDraft,
    draftFloorRef, noding, draftActive, planDraftMagnetState, planJoinPreview,
    addLine, addArea, finishShape, releaseDraft, grundriss, pickInput, tapDraftVertex, snapWallVertex, snapDraftVertex, snapMoveOf, ring, showRing, openName,
  } = planDraft
  // Arriving on the selection-only sheet also DISARMS what was carried over: its dock went with
  // the rail, so a still-pending symbol would be an invisible armed state that fires on the next
  // document opened.
  // A lock while a tool is armed (Wiedergabe, tab lock lost, Einsatz closed elsewhere) puts it down
  // to what the locked rail still offers – the Karte's rule (IncidentWorkspace · disarmMapTool).
  // Its dock is gone, so an armed Notiz stood unseen over a recorded sheet and wrote a Verlauf row
  // for an object that never existed. The open drawing goes with it (usePlanDraft · releaseDraft).
  useEffect(() => {
    if (!selectOnly && !locked) return
    if (locked) { setTruppPick(null); setEditId(null) }
    if (!selectOnly && isPlanReadOnlyTool(tool)) return
    armTool('pan')
    if (selectOnly) { setDraft(null); setCircleDraft(null) }
  }, [selectOnly, locked, tool, armTool, setTruppPick, setDraft, setCircleDraft])
  // the armed tool's readout, the first tile of its dock (ToolDock · armed, lib/armedTool) – the
  // Lage's own (MapToolDocks); every dock but Messen's, whose results panel names the tool
  const armed = armedReadout(tool, appConfig.copy.planTools, { symbol: pending, label: pendingLabel, svg: pending ? sym.byName[pending] : undefined, shape: pendingShape })
  // Back from the background (C3, 17.11.2026 · lib/useOnResume): the armed tool, symbol or shape is
  // put down – a line draft is released through the same `setTool('pan')` Escape uses, so a
  // committable one asks – a half-laid Rotation goes, and «Mehrere platzieren» goes off.
  useOnResume(() => {
    if (rotStart) { setRotStart(null); clearRotMagnet() }
    if (tool !== 'pan') setTool('pan') // an open palette, its search included, stays
  })
  // Escape peels ONE layer per press, in the Lage's order (lib/hotkeyRoute · routeEscape – one
  // ladder for the Lage, the Plan and the Karte viewer, 17.11.2026): the Passung dock, then what is
  // half-made, then the armed tool – with no draft too (GESTURES.3: an armed Notiz, Trupp, Mehrfach
  // or Messen stayed armed whatever Esc did), then the note panel, then the selection.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !keysFor('page')) return
      // a field keeps its Esc (it leaves the field and nothing more), and a dialog or menu with the
      // focus owns it – the Trupp picker, the Massstab entry, every overlay (lib/hotkeys)
      if (keyOwnedElsewhere(e.target instanceof Element ? e.target : null)) return
      const step = routeEscape({
        // the Passung dock is deliberately not an Overlay (it must not trap the board behind a
        // scrim while a fit is being judged), so it has no Escape of its own
        layerOpen: !!qualityFor,
        draft: !!(rotStart || pending || pendingShape || draft || circleDraft),
        toolArmed: tool !== 'pan',
        panelOpen: !!notePanelId,
        selected: !!selId || selIds.length > 0,
      })
      if (step !== 'none') markEscapeUsed(e)
      switch (step) {
        case 'closeLayer': setQualityFor(null); break
        // a rotation being laid, then a symbol or shape being placed (with «Mehrere platzieren» on,
        // the Plan had no way out, round 2, 27.10.2026), then a line or circle being drawn.
        // Putting the tool down releases a line draft, and a committable one asks «Speichern ·
        // Verwerfen · Weiterzeichnen» (27.10.2026 – until then Escape was the one silent discard)
        case 'dropDraft':
          if (rotStart) { setRotStart(null); clearRotMagnet() }
          else if (pending || pendingShape) armTool('pan')
          else if (draft) setTool('pan')
          else setCircleDraft(null)
          break
        case 'disarmTool': setTool('pan'); break
        case 'closePanel': setNotePanelId(null); break
        case 'clearSelection': setSelId(null); setSelIds([]); break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // `rotStart` belongs here: without it the handler kept the null from before the first tap,
    // and Escape skipped a half-laid Rotation (review sweep 23.09.2026). `clearRotMagnet` is
    // left out on purpose: it is declared further down (useWbRotor), and every render's copy
    // touches the same refs and setter, so an older one does the same.
  }, [rotStart, draft, circleDraft, qualityFor, selId, selIds, notePanelId, pending, pendingShape, tool, setTool, armTool])

  // reset transient state when switching document. Sits BELOW usePlanMeasure and usePlanDraft
  // because it clears the state they own — above them, resetEphemeral and setDraft are not yet
  // declared.
  // ⚠️ The ASPECT is no longer seeded here, and deliberately: this effect was keyed on the Modul
  // SLOT alone, which does not change when the operator switches Einsatzobjekt — so the seed never ran
  // for the new building and the previous one's shape carried over into its fit. It is reseeded
  // per SHEET now (components/useMeasuredSheet), which covers a plan switch as well.
  // ⚠️ The VIEW is no longer reset here: useBoardView restores the plan's remembered zoom/pan
  // (falling back to fit on a first visit), and a reset here would run after it and undo it.
  // …and the armed tool goes down, whichever it is (UX sweep 29.11.2026 #14 – a Notiz, Linie or
  // Trupp stayed armed into Modul 2 and the next tap to look placed one there; a surface switch
  // always put every tool down). Keyed on the SHEET too (`activeSheet`): another Einsatzobjekt's
  // Modul 1 keeps the slot id, and the tool stayed armed over the new drawing – but not on the
  // incident's binding arriving for the same sheet, which would cut a line being drawn, unless it
  // pins another PDF revision than the one on screen (`imageUrl`): that is another drawing. Only after the cleanup below has settled a half-drawn line on the
  // sheet it was drawn on. A Messen path stays with its sheet (usePlanMeasure · PlanMeasures).
  useEffect(() => {
    setSelId(null); setSelIds([]); setEditId(null); setDraft(null)
    resetEphemeral() // the calibrate state usePlanMeasure owns
    armTool('pan'); setCircleDraft(null)
    // Leaving the DOCUMENT (plan switch, or unmounting the whole surface) is a tap-away too
    // (A6, 29.08.). Through releaseRef, because this cleanup's own closure is from the render
    // the document was OPENED in, when the draft did not exist yet — the ref, re-pointed every
    // commit and read before any new effect runs, still holds the old document's closure, so
    // the auto-commit lands on the sheet the shape was actually drawn on.
    // …and a Notiz being typed in its field ends its session here, on the sheet it was typed on,
    // before the field could read the next sheet (leaveTextEdit)
    // ⚠️ …and the release is THIS cleanup's alone: `prevTool` goes to rest with it, so the tool-change
    // effect below cannot release the same draft again. On the selection-only Umrisse the tool reads
    // `pan` in the very render of the switch, and that effect asked about the draft just saved –
    // «Speichern» wrote it a second time, onto the Umrisse (Sol review of #14).
    return () => { releaseRef.current(prevTool.current, { ask: false }); prevTool.current = 'pan'; leaveTextRef.current() }
  }, [activeId, activeSheet, active?.imageUrl]) // eslint-disable-line react-hooks/exhaustive-deps

  /** A keystroke in a Notiz's field on the sheet (PlanAnno): the session's first lays its ↶ step. */
  const typeText = (id: string, p: Partial<BoardAnno> & { text: string }) => {
    const open = textEdit.current
    if (open?.id === id) open.text = p.text
    else {
      const from = annos.find((a) => a.id === id)?.text ?? ''
      textEdit.current = { id, planId: activeId, from, text: p.text }
      pushPast()
    }
    patch(id, p)
  }
  /** The session's one audit edit, on the sheet it was typed on. It keeps the note even if empty
   *  (a placed note must persist, mirroring the Lage map). */
  const writeTextEdit = (open: { id: string; planId: string; from: string }, value: string) => {
    emit('board.edit', { id: open.id, patch: { text: value }, planId: open.planId })
    // …and the Verlauf gets what it SAYS, not that a note exists (the Lage's row, lib/entityEdit ·
    // noteTextRow). Once per editing session, on the way out, against the text the session began
    // with — a row per keystroke would be a wall.
    // On the sheet it was typed on: the session can end after another sheet is shown (leaveTextEdit).
    const row = noteTextRow(open.from, value)
    if (row) log('type', row, { planId: open.planId, annoId: open.id })
  }
  /** The blur ends the session now. Once per session: a later end finds the marker cleared. */
  const endTextEdit = (a: BoardAnno, value: string) => {
    const open = textEdit.current
    if (open?.id !== a.id) return
    textEdit.current = null
    writeTextEdit(open, value)
  }
  /** The field went without a blur (PlanAnno · NoteField). Its closure is the last render's, which
   *  cannot tell whether the Notiz left the sheet (another device removed it), so the end is
   *  settled after the commit (settleTextEdit). */
  const textFieldEnded = (id: string) => { if (textEdit.current?.id === id) textFieldGone.current = id }
  /** After every commit, against the sheet as it now stands. A session whose Notiz no longer holds
   *  the text it typed ends with NO row: the history moved under it – a ↶ / ↷ of either history (a
   *  Notiz the Karte lends to the sheet steps on the Karte's, which never calls onRestore), another
   *  device's write, the Notiz removed. Otherwise a field that went ends its session with its row. */
  const settleTextEdit = () => {
    const gone = textFieldGone.current
    textFieldGone.current = null
    const open = textEdit.current
    if (!open) return
    if (annos.find((a) => a.id === open.id)?.text !== open.text) { textEdit.current = null; return }
    if (gone !== open.id) return
    textEdit.current = null
    writeTextEdit(open, open.text)
  }
  /** Leaving the sheet or closing the board (the document effect's cleanup): the open session
   *  ends on the sheet it was typed on. */
  const leaveTextEdit = () => {
    const open = textEdit.current
    textEdit.current = null
    textFieldGone.current = null
    if (open) writeTextEdit(open, open.text)
  }
  // re-point the leave-document release every commit (see releaseRef above for why a ref), and
  // release on a TOOL change — below usePlanDraft, whose commit machinery the release is.
  // …and settle a Notiz field that went in this commit, against the sheet as it now stands
  useEffect(() => { releaseRef.current = releaseDraft; leaveTextRef.current = leaveTextEdit; settleTextEdit() })
  useEffect(() => {
    const from = prevTool.current
    prevTool.current = tool
    if (from !== tool) releaseDraft(from)
    // …and a half-dragged cordon goes with the tool: its overlay unmounts with it, so nothing
    // would ever end the gesture and the preview ring would hang on the sheet
    if (from !== tool) setCircleDraft(null)
  }, [tool]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- drag-to-rotate / resize / the Rotation's ends and its claim ring — components/useWbRotor ---
  // (above the create tools, which claim through it)
  const rotor = useWbRotor({
    tool, readOnly, annos, inkTap, toNorm, toClient, boardUnit, geo, sW, rotN, pushPast, show: showDragOf, land: landDrag, emit, activeId, onStepEnd,
  })
  const { rotMagnet, clearRotMagnet, rotDown, rotMove, rotUp } = rotor

  // --- create-tool interactions (on the ink overlay) — components/usePlanCreate ---
  const { inkLayer, inkDown, inkMove, inkUp, placeTeamChip, doorGhost, clearDoorGhost } = usePlanCreate({
    tool, setTool, pending, pendingLabel, pendingShape, placeLock, setPaletteOpen, stack, drawings: storeyDrawings,
    toNorm, toClient, boardUnit, geo, sW, sH, tileAR, scale, posRef, scaleRef, applyView, zoomTo, canvasRef, inkTapRef: inkTap,
    planDraft, rotor, measure: planMeasure, rotPlacing, rotStart, setRotStart, rotN, noteDefaults, txtBase, setNotePanelId, setNotePlacedId,
    sym, onRecent, annos, trupps, placedTeamNames, onLinkTrupp, setTruppPick, add, log, setSelId,
    tapZoomPress: (e, allow) => tapZoomPress(e, allow),
    tapZoomOwns: (id) => tapZoomOwns(id),
  })

  // --- the ink's body drags: a stroke, an Absperrkreis, a Linie's label — components/useWbBodyDrag ---
  // the storey tile a move would drop its selection onto – lit while the drag is over it
  const [dropFloor, setDropFloor] = useState<number | null>(null)
  const { drawDrag, drawDown, drawMove, drawUp, circleDrag, circleDown, circleMove, circleUp, labelDown, labelMove, labelUp, labelEnd } = useWbBodyDrag({
    tool, readOnly, annos, selId, setAnnoTap, setSelId, setSelIds, boardRef, boardUnit, toNorm, sW, sH, geo, stack, floorsTTB, setDropFloor, pushPast, patch, show: showDragOf, land: landDrag, emit, activeId, snapMove: snapMoveOf,
    // lazy: the board's pan lives in useBoardGestures, further down
    panFrom: (e) => panFrom(e), stopPan: () => stopPan(),
  })

  // --- vertex editing of a selected line/area and of the in-progress node draft (drag a node,
  // insert on a segment, delete a node, grow an end, take the stairs) — components/useWbVertexEdit.
  // ⚠️ Called HERE, where the handlers used to be defined: everything it reads is declared above,
  // except centerOnceLaidOut (further down), which is handed over as a lazy wrapper.
  const {
    vertDrag, draftVert, vertDown, vertMove, vertUp, climbLine, extendLine, insertVertex, deleteVertex,
    draftVertDown, draftVertMove, draftVertUp, draftInsert, draftDeleteVertex,
  } = useWbVertexEdit({
    annos, selId, tool, readOnly, stack, toNorm, toBoardPx, geo, sW, sH,
    resolvedPts, attachmentLines, planCandidatesAt, pushPast, patch, patchCommit, show: showDragOf, land: landDrag, emit, activeId,
    onLineAttached, onLineDetached, planEndpointDrag, setPlanEndpointDrag, planDwellTimerRef: planDwellTimer,
    allFloorsTTB, revealFloor, centerOnceLaidOut: (x, y, floor, atScale) => centerOnceLaidOut(x, y, floor, atScale), scaleRef,
    draftFloor: draftFloorRef, setDraft, tileAR, snapWallVertex, snapDraftVertex,
  })

  // --- chip dragging (resource / symbol / text in pan mode) — components/useWbChipDrag ---
  // The pile under a press (GESTURES.9, the Lage's MapMarkers · pileUnder): the compact chips –
  // symbols and Trupps, never a wide note or a sheet-sized Form – whose finger pad it landed in,
  // as `id:floor` instances in client px, nearest centre first. The pad is the Lage's: the glyph
  // plus 20px, never under 44.
  const pileUnder = (clientX: number, clientY: number, self: BoardAnno) => {
    const piles = (a: BoardAnno) => (a.kind === 'symbol' || a.kind === 'resource') && !a.locked
    if (!piles(self)) return []
    return pileAt({ x: clientX, y: clientY }, shownAnnos.filter(piles).flatMap((a) => stack ? stackInstances(a, floorsTTB) : [a]).flatMap((a) => {
      const at = toClient(a.floor, a.x ?? 0, a.y ?? 0)
      return at ? [{ id: `${a.id}:${a.floor ?? 0}`, ...at, pad: a.kind === 'symbol' ? Math.max(symBase + 20, 44) : 44 }] : []
    }))
  }
  const { chipDrag, chipDown, chipMove, chipUp, fan } = useWbChipDrag({
    tool, readOnly, annos, selId, editId, setSelId, setSelIds, setNotePanelId, toNorm, stack, drawings: storeyDrawings, geo, sW, sH, tileAR,
    attachmentLines, pushPast, set, emit, activeId, onLinkLineTrupp,
    panFrom: (e) => panFrom(e), stopPan: () => stopPan(), scale, pileUnder,
  })

  // object-manipulation hand-off for the stage dispatcher in useBoardGestures: when no
  // pan/pinch/marquee gesture owns the pointer, route move/up to the active chip/draw/vertex
  // drag (each no-ops if its ref is null — same fall-through the inline dispatcher had).
  const manipMove = (e: React.PointerEvent) => {
    if (chipDrag.current) chipMove(e)
    else if (circleDrag.current) circleMove(e)
    else if (drawDrag.current) drawMove(e)
    else if (vertDrag.current) vertMove(e)
    else if (draftVert.current) draftVertMove(e)
    else if (measDragging()) measMove(e)
    // once an object is really travelling (past the shared deadzone), the phone detail sheet
    // peeks down to its grip line so the board isn't reduced to a strip — lib/sheetPeek
    if (chipDrag.current?.moved || circleDrag.current?.moved || drawDrag.current?.moved || vertDrag.current?.moved) beginSheetPeek()
  }
  const manipUp = () => { endSheetPeek(); chipUp(); circleUp(); labelEnd(); drawUp(); vertUp(); draftVertUp(); measUp(); onStepEnd?.() }

  // pan / pinch-zoom / marquee multi-select + the shared stage pointer dispatcher live in
  // useBoardGestures; object manipulation is reached through manipMove/manipUp above.
  const { marquee, pointers, stageDown, stageMove, stageUp, trackDown, trackUp, tapZoomPress, tapZoomOwns, panFrom, stopPan } = useBoardGestures({
    tool, annos, setSelId: (id) => { if (id == null) setLiveOpen(null); setSelId(id) }, setSelIds, setTool, applyView, zoomTo, scaleRef, posRef, restRef, canvasRef, toClient, manipMove, manipUp,
    // a Von/Bis symbol stands on several storeys: apart, any of them in the Rahmen takes it
    shownOn: (a) => (apart ? stackInstances(a, floorsTTB).map((i) => i.floor) : [a.floor]),
  })
  useBoardSettled(pointers, scale, pos)


  // the ONLY way a position is recorded: stamp the current spot + time into the trail
  const markPosition = () => {
    const a = annos.find((x) => x.id === selId)
    if (!a || a.kind !== 'resource') return
    const now = formatTime(new Date(serverNow()))
    patchCommit(a.id, { t: now, trail: [...(a.trail ?? []), { x: a.x ?? 0, y: a.y ?? 0, floor: a.floor ?? 0, t: now }] })
    // «Position markieren» names a PLACE, so on a stack it names the storey too — a row that
    // says only «Trupp 3: Position markiert» cannot be read back as a position at all
    const where = stack ? ` · ${floorLabel(a.floor ?? 0)}` : ''
    log('flag', fillTemplate(appConfig.copy.whiteboard.positionMarked, { name: a.text ?? '' }) + where, { kind: 'team', annoId: a.id, x: a.x, y: a.y, floor: a.floor ?? 0 })
    // no toast (20.09.2026): the dot lands under the finger and the Verlauf has the row
  }
  // one mis-tap must not SILENTLY wipe the recorded Truppverfolgung (Lage parity): it goes at once
  // and the ↶ takes it back (the delete rule, lib/removal) — one plan step, no toast
  const clearTrail = () => {
    const a = annos.find((x) => x.id === selId)
    if (!a || a.kind !== 'resource' || !a.trail?.length) return
    const line = fillTemplate(appConfig.copy.whiteboard.trailCleared, { name: a.text ?? '' })
    onStepLabel?.(line)
    patchCommit(a.id, { trail: [] })
    log('cross', line)
  }
  // ⚠️ No recolouring of a team chip any more (04.09.): a colour is changed on the Karte's
  // marker or not at all, so there is nothing here to write and nothing to carry to the card.

  /**
   * «Gelöscht / erledigt» on the plan (lib/objectDone) — the same prop edit the Karte makes
   * (IncidentWorkspace · setEntityDone): one checkpoint on this plan's history, the `board.edit`
   * audit event (`done: null` for «Wieder aktiv», which JSON would otherwise drop), the write-
   * through onto the map body through the store fold, and ONE Verlauf row, with the storey the
   * symbol stands on — on the Gebäude that is its tile (or its Von/Bis span).
   */
  const setAnnoDone = (a: BoardAnno, on: boolean) => {
    if (readOnly) return
    const from = stack ? a.floorFrom ?? a.floor ?? 0 : a.floorFrom ?? a.storey
    const act = doneAct(a, on, {
      atIso: serverNowIso(), by: authorName,
      place: donePlace(from, stack ? a.floorTo ?? from : a.floorTo),
      // this sheet's view — a projected Karte symbol has no anno in the recorded board, and the
      // event folds to nothing there, while its `entity.edit` greys the map view (lib/objectDone)
      sheetPlanId: activeId,
      cat: sym.symbols.find((x) => x.name === a.symbol)?.cat,
    })
    if (!act) return
    onStepLabel?.(act.text) // the ↶ says «Feuer EG gelöscht», the Karte's way, not «Plan …»
    commit(annos.map((x) => (x.id === a.id ? { ...x, done: act.done } : x)))
    for (const [op, payload] of act.events) emit(op, payload)
    log(on ? 'check' : 'undo', act.text, { annoId: a.id, x: a.x, y: a.y, floor: a.floor })
  }

  /**
   * A symbol's fields committed in the plan's panel – the Karte's `commitEntityFields`
   * (useMapActions), on this surface: for a Messpunkt the reading that comes of it rides in the
   * same checkpoint, names the step and writes its Verlauf row (lib/readingLog · readingAct), with
   * the storey the point stands on – on the Gebäude its tile. `again` = «Gleich gemessen».
   */
  const commitAnnoFields = (a: BoardAnno, fields: Record<string, string>, again = false) => {
    if (readOnly) return
    const from = stack ? a.floorFrom ?? a.floor ?? 0 : a.floorFrom ?? a.storey
    const act = readingAct(a, fields, { now: serverNow(), place: donePlace(from, stack ? a.floorTo ?? from : a.floorTo), again })
    if (again && !act) return
    if (act) onStepLabel?.(act.text)
    patchCommit(a.id, { ...(again ? {} : { fields }), ...(act && { readings: act.readings }) })
    if (act) log(READING_ICON, act.text, { annoId: a.id, x: a.x, y: a.y, floor: a.floor })
  }
  /**
   * The symbol panel's one write door (ContextPanel · onPatch), in the sheet's words: the panel's
   * `floor` is the Stockwerk badge, which a sheet stores as `storey` — and on the Gebäude stack,
   * where the tile IS the storey, not at all. A typed name is a draft (`titleDraft`); every commit
   * is ONE ↶ step together with the Anwesenheit filing it causes, as on the Lage (MapDetailPanels ·
   * patchSelected).
   */
  const patchSymbol = (a: BoardAnno, p: SymbolPatch, phase: PatchPhase) => {
    if (phase === 'typing') { setTitleDraft({ id: a.id, label: p.label ?? '' }); return }
    const { floor, label, fields, ...rest } = p
    const edit: Partial<BoardAnno> = stack || !('floor' in p) ? rest : { ...rest, storey: floor }
    const end = undoGroup?.() ?? (() => {})
    try {
      if (label !== undefined) {
        setTitleDraft(null)
        patchCommit(a.id, { label })
        // the Fahrer's Bemerkung is «Fahrer {Label}» – a renamed vehicle re-files its driver
        onRosterFields?.({ ...a, label }, a.fields ?? {}, { force: true })
      }
      if (fields) { commitAnnoFields(a, fields); onRosterFields?.(a, fields) }
      if (Object.keys(edit).length) patchCommit(a.id, edit)
    } finally { end() }
  }
  /** The panel's typing session ends (its blur, the panel or field going, «Entfernen»): its audit
   *  row and, for a text that changed from the one it began with, its one Verlauf row
   *  (lib/entityEdit · noteTextRow), on the sheet the typing began on – the panel of a Notiz the
   *  Karte lends to two sheets stays open across a sheet switch. No row when a ↶ / ↷ stepped over
   *  the session or the Notiz no longer holds the text (the Karte's ↶ of a Notiz it lends the
   *  sheet), nor with `row: false` – the Notiz is being removed, and the removal's row says the
   *  text. Answers whether a session was open. */
  const endNoteTyping = (n: BoardAnno, label: string, { row = true }: { row?: boolean } = {}) => {
    const live = titleLive.current?.id === n.id ? titleLive.current : null
    if (!live) return false
    titleLive.current = null
    // …with the width the typing fitted (patchNote · autoFit), so the record and the Wiedergabe lay
    // the note out as the sheet does
    emit('board.edit', { id: n.id, patch: { text: label, ...(n.noteAutoW && n.wN != null ? { wN: n.wN } : null) }, planId: activeId })
    const line = row && !live.steppedOver && (n.text ?? '') === label ? noteTextRow(live.from, label) : null
    if (line) log('type', line, { planId: live.planId, annoId: n.id })
    return true
  }
  /** …and a note's: its TEXT is the panel's title. One checkpoint when typing starts, one audit
   *  row on blur — the live `patch` writes without a checkpoint, so committing again on blur used
   *  to snapshot the ALREADY typed text and «Rückgängig» after renaming a note did nothing at all.
   *  The session's end (endNoteTyping) also writes its one Verlauf row.
   *  Each style edit is remembered as the NEXT note's default too («D pur», 09.09.: the Notiz dock
   *  carries no style controls any more — this is the stickiness).
   *  While the note follows its text (`noteAutoW`), the panel's typing re-measures its width as the
   *  inline editor does (PlanAnno) – else a fresh note kept the empty box's width and wrapped a
   *  letter per line. */
  const patchNote = (n: BoardAnno, p: SymbolPatch, phase: PatchPhase) => {
    const autoFit = (text: string, size = n.noteSize) => n.noteAutoW ? { wN: autoNoteWN(text, txtBase * scale * noteScale(size), sW) } : null
    if (phase === 'typing') {
      // …a fresh session once a ↶ / ↷ stepped over the open one: what is typed next is its own edit
      const open = titleLive.current
      if (open?.id !== n.id || open.steppedOver) { titleLive.current = { id: n.id, planId: activeId, from: n.text ?? '' }; pushPast() }
      patch(n.id, { text: p.label, ...autoFit(p.label ?? '') })
      return
    }
    const { label, noteSize, ...rest } = p
    if (label !== undefined && !endNoteTyping(n, label)) patchCommit(n.id, { text: label, ...autoFit(label) })
    // a width set by hand ends the auto-fit; the size-slider step keeps it and re-measures
    if ('noteSize' in p) {
      patchCommit(n.id, { noteSize, ...autoFit(n.text ?? '', noteSize) })
      setNoteDefaults((d) => ({ ...d, size: noteSize ?? 'm' }))
    }
    if (Object.keys(rest).length) patchCommit(n.id, rest)
    if ('notePlain' in p) setNoteDefaults((d) => ({ ...d, plain: !!p.notePlain }))
    if ('color' in p) setNoteDefaults((d) => ({ ...d, color: p.color ?? '' }))
  }

  const planWorkRect = (canvas: DOMRect, panelEl?: Element | null): NudgeBox => {
    // The default fitted view already reserves these permanent lanes; use the same geometry for
    // focus so “centre” never means underneath a rail, the floating top bar or the message strip.
    const surface = {
      minX: canvas.left + side.l, maxX: canvas.right - side.r,
      minY: canvas.top + laneTop, maxY: canvas.bottom - botRes,
    }
    if (!panelEl) return visibleWorkRect(surface, null, false)
    const panel = panelEl.getBoundingClientRect()
    if (!panel.width) return visibleWorkRect(surface, null, false)
    const obstruction = { minX: panel.left, maxX: panel.right, minY: panel.top, maxY: panel.bottom }
    return visibleWorkRect(surface, obstruction, isBottomSheet(panel.width, canvas.width))
  }

  // pan (no zoom change) so a normalized plan point lands at the centre of the unobscured work area
  /**
   * Move a whole Leitung to another Geschoss — the «Geschoss» stepper in its detail sheet.
   *
   * ⚠️ It used to patch `anno.floor` alone, and on the stack that changes NOTHING: every vertex
   * of a line drawn here carries its own storey (`pts[i][2]`, stamped at draw time) and the
   * renderer reads the point before the anno. The stepper stepped, the sheet said the new storey,
   * and the hose stayed where it was (Bastian, 17.09.2026).
   *
   * Every vertex moves by the SAME step, so a Leitung that climbs keeps its climb. A step that
   * would take any vertex off the building is refused; a storey the building does not have is
   * resolved to the next one it does (a pack with EG and +2 steps straight from one to the
   * other), and a folded-away target is unfolded, because a hose that moved somewhere invisible
   * has simply gone missing.
   */
  const moveLineToStorey = (id: string, to: number | undefined) => {
    if (to == null || readOnly) return
    const a = annos.find((x) => x.id === id)
    if (!a?.pts?.length) return
    const from = a.pts[0][2] ?? a.floor ?? 0
    const target = storeyTowards(allFloorsTTB, from, to)
    if (target == null) return
    const delta = target - from
    const moved = a.pts.map(([x, y, f]): BoardPoint => [x, y, (f ?? a.floor ?? 0) + delta])
    if (moved.some((p) => !allFloorsTTB.includes(p[2] as number))) return
    revealFloor(target)
    patchCommit(id, { floor: from + delta, pts: moved })
  }

  /** Brings a spot of the drawn board (lib/floorArrangement) to the middle of the free area. */
  const centerOnDrawn = (x: number, y: number, atScale?: number) => {
    const s = atScale ?? scaleRef.current, w = fit.w * s, h = fit.h * s
    const canvas = canvasRef.current?.getBoundingClientRect()
    if (!w || !h || !canvas) return
    const target = rectCenter(planWorkRect(canvas, lanePanel('page')))
    const baseX = canvas.left + canvas.width / 2 + (side.l - side.r) / 2
    const baseY = canvas.top + canvas.height / 2 + vShift
    applyView(s, {
      x: target.x - baseX - (x - spanX / 2) * w,
      y: target.y - baseY - (y - spanY / 2) * h,
    })
  }
  /** the same for a stored point */
  const centerOnPoint = (x: number, y: number, floor: number, atScale?: number) =>
    centerOnDrawn(mapX(floor, x), mapY(floor, y), atScale)
  const centerNow = useLatest(centerOnPoint)
  /** …after a storey was unfolded in the same tap: the next frame, through the layout that then stands */
  const centerOnceLaidOut = (x: number, y: number, floor: number, atScale?: number) => {
    requestAnimationFrame(() => centerNow.current(x, y, floor, atScale))
  }

  // keep the tapped object visible: the shared .ctx editor overlay covers the right band of
  // the stage — same minimal nudge as the Lage map (parity), see lib/panelNudge. Keyed on the
  // selection id only so moving the chip/symbol never re-triggers a pan; the rAF lets the
  // panel mount so its real rect is measured. boardRef's rect already reflects the layout
  // zoom, so an anno's viewport point is a plain lerp over it.
  useEffect(() => {
    if (!selId) return
    const raf = requestAnimationFrame(() => {
      const a = annos.find((x) => x.id === selId)
      const unit = boardUnit()
      const canvas = canvasRef.current?.getBoundingClientRect()
      const panelEl = lanePanel('page')
      if (!a || !unit || !canvas || !panelEl) return
      const work = planWorkRect(canvas, panelEl)
      // anchored annos (symbol/text/resource) give one point; a draw/area gives its whole
      // vertex set — the box nudge clears the full extent (map parity), capped so an
      // extent wider than the open area never slides fully off the stage.
      const norm: BoardPoint[] = a.pts?.length ? a.pts : a.x != null && a.y != null ? [[a.x, a.y]] : []
      if (!norm.length) return
      const pts = norm.map(([px, py, pf]) => ({ x: unit.left + mapX(pf ?? a.floor, px) * unit.w, y: unit.top + mapY(pf ?? a.floor, py) * unit.h }))
      const box = {
        minX: Math.min(...pts.map((p) => p.x)), maxX: Math.max(...pts.map((p) => p.x)),
        minY: Math.min(...pts.map((p) => p.y)), maxY: Math.max(...pts.map((p) => p.y)),
      }
      // a note text box is anchored at its CENTRE but occupies a real width — nudging on the
      // anchor alone would leave the long half of a wide note sitting under the panel
      if (a.kind === 'text') {
        // (…and on the stack it is drawn clear of the storey-label gutter – lib/notes · stackNoteShiftPx)
        const storedPx = noteWN(a.wN) * unit.w
        const boxPx = stack ? stackNoteBoxPx(storedPx, a.text || appConfig.copy.whiteboard.text, txtBase * scaleRef.current * noteScale(a.noteSize)) : storedPx
        const shift = stack ? stackNoteShiftPx((a.x ?? 0) * unit.w, boxPx) : 0
        box.minX += shift - boxPx / 2; box.maxX += shift + boxPx / 2
      }
      const tap = annoTap?.id === selId ? { x: annoTap.x, y: annoTap.y } : null
      const nudge = nudgeSelectionIntoRect(box, tap, work)
      if (nudge) applyView(scaleRef.current, { x: posRef.current.x - nudge[0], y: posRef.current.y - nudge[1] })
    })
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selId, notePanelId])


  // Messen's path as the board draws it: a leg between two storeys that stand apart is not drawn
  const measDrawn = measPath.map(toDrawn)
  const measGap = (a: readonly [number, number], b: readonly [number, number]) => apart && floorAt(a[1]) !== floorAt(b[1])
  const measRuns = measDrawn.reduce<[number, number][][]>((runs, p, i) => {
    if (!i || measGap(measPath[i - 1], measPath[i])) runs.push([p])
    else runs[runs.length - 1].push(p)
    return runs
  }, [])

  /** the spot in the middle of the canvas, in stack space */
  const viewCentre = (): [number, number] => {
    const w = fit.w * scaleRef.current, h = fit.h * scaleRef.current
    return toStack(Math.min(spanX, Math.max(0, ((w * spanX) / 2 - posRef.current.x) / w)), Math.min(spanY, Math.max(0, ((h * spanY) / 2 - posRef.current.y) / h)))
  }
  // the Präsentationsmodus: report the current view centre (tile-local x/y + floor) upward
  useEffect(() => {
    if (!fit.w || !fit.h) return
    if (!presentation) return
    const s = scaleRef.current, w = fit.w * s, h = fit.h * s
    const [nx, ny] = viewCentre()
    const floor = stack ? floorAt(ny) : 0
    const c = { x: nx, y: stack ? localY(ny, floor) : ny, floor }
    // the Präsentationsmodus sends the centre of the FREE area (no rail, no open panel) and its
    // extent in board units, which a follower fits into its own (lib/presentation · fitScale)
    const canvas = canvasRef.current?.getBoundingClientRect()
    const work = canvas ? planWorkRect(canvas, lanePanel('page')) : null
    const mid = work && toNorm((work.minX + work.maxX) / 2, (work.minY + work.maxY) / 2)
    if (!work || !mid) { presentation.onView({ ...c, scale: s, w: null, h: null }); return }
    const box = { w: (work.maxX - work.minX) / w, h: (work.maxY - work.minY) / h }
    // storeys side by side go out as the storeys in sight, in stack space (lib/floorArrangement · spanOf):
    // the follower's screen may stand them on top of each other
    const [dx, dy] = toDrawn(mid)
    const seen = geo.spanOf({ x: dx, y: dy, ...box }) ?? { x: mid[0], y: mid[1], ...box }
    const my = clamp01(seen.y), mf = stack ? floorAt(my) : 0
    presentation.onView({
      x: clamp01(seen.x), y: stack ? clamp01(localY(my, mf)) : my, floor: mf, scale: s,
      w: Math.min(50, Math.max(1e-3, seen.w)), h: Math.min(50, Math.max(1e-3, seen.h)),
    })
  }, [pos, scale, fit.w, fit.h, laneTop, activeId, stack, N, geo]) // eslint-disable-line react-hooks/exhaustive-deps

  // «Zeigen» (Präsentationsmodus): a one-finger tap is a pointer in plan space, a drag a line,
  // nothing else; a follower's pan by hand detaches it (lib/useZeigen)
  const planPoint = (cx: number, cy: number, onFloor?: number) => {
    const n = toNorm(cx, cy), u = boardUnit()
    if (!n || !u) return null
    // the air between storeys that stand apart is no place on a plan
    if (apart && onFloor == null && !geo.onTile((cx - u.left) / u.w, (cy - u.top) / u.h)) return null
    const ny = clamp01(n[1]), floor = onFloor ?? (stack ? floorAt(ny) : 0)
    const [x, y] = stack ? place([n[0], ny], floor) : [n[0], ny]
    return { x: clamp01(x), y: clamp01(y), floor }
  }
  const lineFloor = useRef(0)
  useZeigen(canvasEl, !!presentation?.pointing, (cx, cy) => {
    const at = planPoint(cx, cy)
    if (at) presentation?.onPoint(at)
  }, {
    handOver: true,
    onDraw: {
      start: (cx, cy) => { const at = planPoint(cx, cy); if (at) { lineFloor.current = at.floor; presentation?.draw.start(at) } },
      move: (cx, cy) => { const at = planPoint(cx, cy, lineFloor.current); if (at) presentation?.draw.add([at.x, at.y]) },
      end: () => presentation?.draw.end(),
    },
  })
  useUserMoved(canvasEl, !!presentation?.onUserMove, () => presentation?.onUserMove?.())
  // the detail open here goes to the presenter's followers; a follower opens the presenter's (once
  // per request – adjusted while rendering, React's way for state that follows a prop)
  const reportSel = presentation?.onSelect
  useEffect(() => { reportSel?.(selId) }, [selId, reportSel])
  const [selectSeen, setSelectSeen] = useState<number | null>(null)
  const wantSel = presentation?.select
  if (wantSel && wantSel.nonce !== selectSeen) {
    setSelectSeen(wantSel.nonce)
    if (wantSel.id !== selId) setSelId(wantSel.id && annos.some((a) => a.id === wantSel.id) ? wantSel.id : null)
  }

  // a Verlauf row asked to revisit a plan point. Apply once per request (tracked
  // by nonce); if it arrives mid mode-switch before the stage is measured, the
  // fit deps re-run this once fit lands. Declared after the activeId reset effect
  // so it wins when both fire in the same render. While the storeys are still coming there is
  // nothing to go to yet: it waits for them (a follower's presenter may be zoomed in already).
  const appliedFocus = useRef(0)
  // `focus.flash` asks to SHOW an anno rather than open it: outlined for a few seconds, nothing
  // selected. «Leitung zeigen» on an Atemschutz card uses it — the operator wants to know where
  // the hose is, not to edit it, and a selected line puts draggable nodes under their finger.
  const [flashId, setFlashId] = useState<string | null>(null)
  useEffect(() => {
    if (!focus || focus.nonce === appliedFocus.current || !fit.w || !fit.h || storeysComing) return
    // its storey is folded away: unfolded first, this runs again on the board as it then stands
    if (focus.unfold && stack && hiddenFloors.includes(focus.floor)) { revealFloor(focus.floor); return }
    setTool('pan')
    // …and the flash ends an earlier selection, as the Lage's «Leitung zeigen» does
    // (IncidentWorkspace · focusMapDrawing): shown, not opened, and nothing else left open
    if (focus.annoId && focus.flash) { setFlashId(focus.annoId); endSelection() }
    else if (focus.annoId) setSelId(focus.annoId)
    // ⚠️ No twin branch any more: a Karte object shown on this sheet IS an anno with the same
    // id, so «zeigen» finds it through `focus.annoId` like anything else the sheet draws.
    // Selection mounts its panel as state settles. Measure on the next frame so an explicit
    // “show” centres in the space that remains visible, not under the newly opened panel.
    requestAnimationFrame(() => {
      // a follower fits the presenter's whole extent into its own free area (owner pick 06.11.)
      const canvas = canvasRef.current?.getBoundingClientRect()
      const work = focus.span && canvas ? planWorkRect(canvas, lanePanel('page')) : null
      const fitted = work && focus.span ? fitScale(focus.span, { w: work.maxX - work.minX, h: work.maxY - work.minY }, fit) : null
      const at = fitted ?? focus.scale
      // the presenter shows several storeys: all of them, however they stand here
      const box = work && focus.span && geo.framed({ x: focus.x, y: stackY(focus.floor, focus.y), ...focus.span })
      if (work && box) {
        const all = fitScale(box, { w: work.maxX - work.minX, h: work.maxY - work.minY }, fit)
        centerOnDrawn(box.x, box.y, all == null ? undefined : clampScale(all))
        return
      }
      centerOnPoint(focus.x, focus.y, focus.floor, at == null ? undefined : clampScale(at))
    })
    appliedFocus.current = focus.nonce
    if (focus.unfold) onUnfolded?.()
  }, [focus, fit.w, fit.h, storeysComing, hiddenFloors]) // eslint-disable-line react-hooks/exhaustive-deps
  // the outline fades out on its own — it is a pointing gesture, not a state
  useEffect(() => {
    if (!flashId) return
    const t = setTimeout(() => setFlashId(null), appConfig.drawing.flashMs)
    return () => clearTimeout(t)
  }, [flashId])

  // the Durchgang on the Gebäude stack places «mehrere» by default: 20 doors are 20 taps (owner, 27.10.2026)
  const pickSymbol = (name: string, label?: string) => {
    setPending(name, label); setPaletteOpen(false); onRecent(name)
    if (stack && name === DOOR_SYMBOL) setPlaceLock(true)
  }
  const pickShape = (kind: ShapeKind) => { setPendingShape(kind); setPaletteOpen(false) }
  /**
   * ⚠️ The Plan has no Ebenen of its own any more (15.09.2026). It used to share the slot with
   * the selected object's details — the layer list said which projection that object belonged to
   * — but the unified object model took the plan's twin rows away (`planRasterRows` is the
   * Karte's alone), and the panel has been an empty room ever since: the rail's button opened
   * nothing at all, and on a phone it hid the detail panel to do it. Either a section lists
   * something or it is not in the sidebar — so the button is gone, and the detail slot is the
   * plan's whole business. `tool === 'pan'` remains the long-standing selection-only gate.
   */
  // the live vehicle whose sheet is open, and what the Karte holds about it (ENT.6)
  const liveSheet = liveOpen ? live.find((x) => x.id === liveOpen) : undefined
  const liveSheetFacts = (liveSheet && liveFacts?.(liveSheet.entity.id)) || {}
  const editorSlotFree = tool === 'pan'
  // a selected plan symbol gets the SAME editor as the map (label / fields / notes /
  // count / rotation) — floor is omitted because on the plan it's the tile, not a badge
  const selSymbol = annos.find((a) => a.id === selId && a.kind === 'symbol')
  // A note reaches the SAME ContextPanel, and since 29.08. a TAP opens it (chipDown) — the
  // symbol grammar, on both surfaces. `notePanelId` stays separate from `selId` for the one
  // exception: a freshly PLACED note goes straight into typing without the panel in the way.
  const selNote = annos.find((a) => a.id === notePanelId && a.kind === 'text')
  // …and closes on the Karte's three rules: deselected, a tool armed, the placed mark spent
  useNotePanelClosing({ selectedId: selId, tool, rest: 'pan', notePanelId, setNotePanelId, notePlacedId, setNotePlacedId })
  // a selected stroke / Linie / Fläche — drives the shared DrawEditor (style + presets) panel
  // ⚠️ 'circle' rides along: an Absperrkreis is styled, locked, measured and deleted through the
  // same DrawEditor as a Linie/Fläche (the Karte does exactly this — MapView · editDraw). It is
  // the one member with no `pts`, so every geometry path below asks for them before using them.
  const selDraw = annos.find((a) => a.id === selId && (a.kind === 'draw' || a.kind === 'area' || a.kind === 'circle'))
  /** The selected Absperrkreis's radius in REAL metres — only once the sheet is calibrated
   *  against its printed Maßstab (lib/planScale · circleRadiusM). Undefined on an uncalibrated
   *  Kroki, which is what keeps the editor's metre stepper and its subtitle away (DrawEditor). */
  const selCircleM = selDraw?.kind === 'circle' && calibrated && activeScale
    ? circleRadiusM(selDraw.radiusN ?? 0, activeScale.mPerU, measureAR)
    : undefined
  /** The selected line/Fläche AS AN EDIT TARGET — null whenever the surface may not be written.
   *  Read-only never gets handles, the same rule the Karte states at MapView · editDraw: grips
   *  that look grabbable but move under the finger and snap back are the worst kind of 3am lie.
   *  ⚠️ `readOnly` here is BROADER than the onChange guard upstream (tacticalLocked alone), so on
   *  a phone with the Verlauf open these handles did not merely lie — they wrote. */
  // a LOCKED one opened from its 🔒 chip (LockChip · onOpen) gets its editor, not its handles:
  // the editor is where it unlocks, and the tap that opened it must not arm a move
  const editDraw = readOnly || selDraw?.locked ? undefined : selDraw
  // Explicit detach for a plan line endpoint (the × chip on the canvas + the Verbindung lösen button
  // in the editor both call this) — materialize the endpoint at its resolved point, drop the link.
  const detachPlanEndpoint = (endpoint: LineEndpoint) => {
    if (readOnly || !selDraw?.pts?.length) return
    const a = endpoint === 'start' ? selDraw.startAttachment : selDraw.endAttachment
    if (!a) return
    // resolved endpoint (where it visually sits, on the target)
    const resolved = renderAnnos.find((x) => x.id === selDraw.id)?.pts ?? selDraw.pts
    const idx = endpoint === 'start' ? 0 : selDraw.pts.length - 1
    const here = resolved[idx] ?? selDraw.pts[idx]
    const nb = resolved[endpoint === 'start' ? 1 : resolved.length - 2] ?? here
    // retract ~0.02 board units toward its own body so it visibly pops off the target
    const dx = nb[0] - here[0], dy = nb[1] - here[1], len = Math.hypot(dx, dy) || 1
    const off: BoardPoint = [here[0] + (dx / len) * 0.02, here[1] + (dy / len) * 0.02, here[2] ?? selDraw.floor ?? 0]
    const pts = selDraw.pts.map((p, i): BoardPoint => (i === idx ? off : p))
    const patch = { pts, ...(endpoint === 'start' ? { startAttachment: undefined } : { endAttachment: undefined }) }
    // the freed end and the Trupp link it parts are ONE ↶ step, as on the Lage (review of #742)
    const endStep = historyGroup?.() ?? (() => {})
    try {
      // ⚠️ the audit row carries the freed end as `null` (lineAttachments · wireFreed): JSON drops
      // the live `undefined`, and replay kept the coupling (hunt 24.11.2026, frontend-state F8)
      patchCommit(selDraw.id, patch, { patch: wireFreed(patch) })
      onLineDetached?.(selDraw.id, a)
    } finally { endStep() }
  }
  // a selected generic shape — colour via the same ShapeEditor sheet as the Lage map
  const selShape = annos.find((a) => a.id === selId && a.kind === 'shape')

  // --- the selection bar's transform target — components/useWbSelectionBar -----------------
  const { barIds, barActive, barMove, barRotate, barDone, barCanRotate, barTurn, arm } = useWbSelectionBar({
    tool, readOnly, georefArmed, annos, selIds, editDraw, selShape, setSelId, setSelIds, setNotePanelId, setEditId, setAnnoTap,
    sW, sH, geo, boardUnit, stack, drawings: storeyDrawings, floorsTTB, setDropFloor, snapMove: snapMoveOf, pushPast, show: showDragFrame, land: landDrag, emit, activeId, canvasRef, onStepEnd,
  })
  // --- removing objects: with their coupled Leitungen, with a Trupp's trail, a group, the Delete
  // key — components/usePlanRemoval
  const { removeWithConnections, removeWithTrail } = usePlanRemoval({
    readOnly, tool, annos, renderAnnos, selId, setSelId, selIds, setSelIds, barIds, remove: removeOne, commit, emit, log, onStepLabel, activeId, onTrailDrop,
  })

  /**
   * «Richtung umkehren» on the plan — the twin of the Lage's useMapDrawing · reverseDrawing, built
   * on the SAME rule (lib/lineAttachments · flipLine): the point order turns around so the
   * Abschluss and the end tag move to the other end, the drawn line stays exactly where it is, and
   * every attachment — this line's own two AND every other line hooked to one of its ends — keeps
   * the coordinate it was sitting on. One `commit` = one undo step for all of it.
   * (The end tag's own nudge, `endDx`/`endDy`, is a RELATIVE offset from wherever the tag belongs,
   * so unlike the Lage's absolute `endLabelAt` it survives the flip unchanged.)
   */
  const reverseAnno = () => {
    if (!selDraw?.pts || selDraw.pts.length < 2 || selDraw.kind !== 'draw') return
    const lines = annos.filter((a) => a.kind === 'draw' && (a.pts?.length ?? 0) >= 2)
      .map((a) => ({ id: a.id, points: a.pts!, startAttachment: a.startAttachment, endAttachment: a.endAttachment }))
    const flip = flipLine({ id: selDraw.id, points: selDraw.pts, startAttachment: selDraw.startAttachment, endAttachment: selDraw.endAttachment }, lines)
    // a Wassertransport riding along keeps its water source at the same end (lib/hydraulics · flippedRelay)
    const relay = selDraw.relay ? { relay: flippedRelay(selDraw.relay) } : null
    commit(annos.map((a) => {
      if (a.id === selDraw.id) return { ...a, pts: flip.points, startAttachment: flip.startAttachment, endAttachment: flip.endAttachment, ...relay }
      const mine = flip.incoming.filter((i) => i.lineId === a.id)
      return mine.reduce((acc, i) => ({ ...acc, [i.endpoint === 'start' ? 'startAttachment' : 'endAttachment']: i.attachment }), a)
    }))
    emit('board.edit', { id: selDraw.id, patch: wireFreed({ pts: flip.points, startAttachment: flip.startAttachment, endAttachment: flip.endAttachment, ...relay }), planId: activeId })
    flip.incoming.forEach((i) => emit('board.edit', { id: i.lineId, patch: { [i.endpoint === 'start' ? 'startAttachment' : 'endAttachment']: i.attachment }, planId: activeId }))
  }

  const changePlanEnding = (ending: LineEnding) => {
    if (!selDraw) return
    const incoming = selDraw.teilstueck && ending !== 'teilstueck' ? annos.flatMap((a) => (['start', 'end'] as const).filter((endpoint) => {
      const rel = endpoint === 'start' ? a.startAttachment : a.endAttachment
      return rel?.target.kind === 'line' && rel.target.id === selDraw.id && rel.target.endpoint === 'end'
    }).map((endpoint) => ({ id: a.id, endpoint }))) : []
    const resolved = renderAnnos.find((a) => a.id === selDraw.id)?.pts
    const fallback = resolved?.[resolved.length - 1] ?? selDraw.pts?.[selDraw.pts.length - 1]
    // the ends that hung on the «E» let go where it stood — one patch per line, both ends in it,
    // applied here and sent as ONE board.edit (lib/lineAttachments · detachAnnos)
    const released = fallback
      ? detachAnnos(annos.filter((a) => a.id !== selDraw.id), (a, endpoint) => (incoming.some((x) => x.id === a.id && x.endpoint === endpoint) ? fallback : null))
      : new Map<string, AnnoDetachPatch>()
    // the lines on the «E» go loose at once, no toast (the delete rule, lib/removal – the Karte's
    // changeMapEnding does the same): the one plan step brings every end back on ↶
    commit(annos.map((a) => (a.id === selDraw.id
      ? { ...a, arrow: ending === 'arrow' || ending === 'arrowStop' || undefined, arrowStop: ending === 'arrowStop' || undefined, teilstueck: ending === 'teilstueck' || undefined }
      : withDetach(a, released))))
    emit('board.edit', { id: selDraw.id, patch: endingWireFlags(ending), planId: activeId })
    released.forEach((patch, id) => emit('board.edit', { id, patch: wireFreed(patch), planId: activeId }))
  }


  /** «Art: Linie | Wand» in the line editor (round 3; on every sheet since 28.10.2026, round 4 –
   *  the Karte has the same row): the drawn line becomes a Wand or a Linie again – one patch, one
   *  ↶, one board.edit (lib/grundriss · wallRolePatch); its Durchgänge let go in the board funnel.
   *  A Trupp on the line, or a line that climbs storeys, keeps it a Linie (lib/grundriss ·
   *  wandBlock; the editor disables «Wand»). No Verlauf row – a sheet's line edits are silent. */
  const setWallRole = (a: BoardAnno, wand: boolean) => {
    if (readOnly || wand === (a.role === 'wand') || (wand && wandBlock(a, trupps, a))) return
    // a Teilstück with lines on its «E» stays one – letting go of them is the Abschluss row's ask
    const hung = !!a.teilstueck && annos.some((x) => [x.startAttachment, x.endAttachment].some((r) => r?.target.kind === 'line' && r.target.id === a.id && r.target.endpoint === 'end'))
    const p = wallRolePatch(a, wand, GRUNDRISS_STYLE.wand, INK_DEFAULTS, hung)
    patchCommit(a.id, p, { patch: wallRoleWire(p) })
  }

  // removing a storey: the confirm is the OWNER's (workspace/useGebaeudeActions · removeFloor →
  // lib/storeyRemoval), because only the store knows which annos on this tile are the stack's own
  // and which are the Karte's, merely shown here — and only the own ones can be lost
  /** a storey's word on its label («4. OG», «EG», or the name the Gebäude gave it) */
  const storeyName = (f: number) => building?.floorNames?.[String(f)] ?? floorLabel(f)
  /** a custom name («Hauptebene») hides the storey's order, so its label brings the signed chip */
  const customStorey = (f: number) => {
    const own = building?.floorNames?.[String(f)]?.trim()
    return !!own && own !== floorLabel(f)
  }
  const removeFloor = (f: number) => {
    if (readOnly || building?.pack || floorPack?.tiles[f]) return
    onRemoveFloor(f)
  }
  // «Kopieren nach …» (27.10.2026): the storey whose label menu asked, and the act itself – the
  // storey's Grundriss as independent copies on every picked storey, ONE commit = one ↶
  const [copyFrom, setCopyFrom] = useState<number | null>(null)
  const isGebaeudeSymbol = (name: string) => sym.symbols.some((x) => x.name === name && x.cat === GEBAEUDE_CATEGORY)
  const copyStorey = (from: number, targets: number[]) => {
    if (readOnly) return
    // top to bottom, the way the stack and the chips read
    const order = allFloorsTTB.filter((f) => targets.includes(f))
    const { added, counts } = copyGrundriss(annos, from, order, isGebaeudeSymbol, newId)
    const C = appConfig.copy.whiteboard.storeyCopy
    // everything the source holds is already on the picked storeys (a Treppe spanning them):
    // the sheet still closes, but never without a word
    if (!added.length) { toast(C.nothingNew, { icon: 'info' }); return }
    // no toast (owner pick 28, 17.11.2026): the operator just picked the storeys in the sheet,
    // and the ↶ – named by what landed where – takes the copies back in one step
    onStepLabel?.(fillTemplate(C.done, { list: counts.map((c) => fillTemplate(C.doneItem, { n: c.n, floor: storeyName(c.floor) })).join(' · ') }))
    commit([...annos, ...added])
    added.forEach((a) => emit('board.add', { id: a.id, anno: a, planId: activeId }))
  }

  // footprint draw box per floor tile: fill most of the tile, preserving the
  // building's true aspect (the SVG inside stretches the 0..1 ring to this box).
  // Mirror of lib/footprint · fpBoxFrac (kept here in px for layout).
  const fpBox = (() => {
    if (!stack || !fpView) return null
    const tileH = sH / N
    const availW = sW * BOX_W, availH = tileH * BOX_H
    let w = availW, hgt = availW * fpView.aspect
    if (hgt > availH) { hgt = availH; w = availH / fpView.aspect }
    return { w, h: hgt }
  })()

  /** The building outline of storey `f` as rings in board px — laid as the <FloorPage> tiles lay
   *  their footprint box (centred in the tile, lib/storeyClip · storeySections). What the
   *  Grundriss snap catches (usePlanDraft); none for a pack, whose frame is no outline. */
  const stackOutlinePx = (f: number): [number, number][][] => {
    const idx = floorsTTB.indexOf(f)
    if (!stack || !fpBox || !building || building.pack || idx < 0) return []
    const tileH = sH / N, bx = mapX(f, 0) * sW + (sW - fpBox.w) / 2, by = mapY(f, 0) * sH + (tileH - fpBox.h) / 2
    return (fpView?.rings ?? building.rings ?? [building.ring]).map((ring) => ring.map(([u, v]): [number, number] => [bx + u * fpBox.w, by + v * fpBox.h]))
  }

  /** Each drawn storey's VISIBLE SECTION in board px (lib/storeyClip, 24.09.2026): the drawings the
   *  tile shows — laid exactly as the <FloorPage>s below lay them — cut to the footprint box, or
   *  the whole tile where there is no Geschossplan. Ink, Flächen and Absperrkreise are cut to it
   *  and wear an edge mark where they leave; a Karte hose no longer runs through the blank band
   *  into the next storey's plan. Null off the stack. */
  const sections = stack && building && sW && sH ? storeySections({
    tiles: geo.tiles.map((t) => ({ floor: t.floor, x: t.x * sW, y: t.y * sH })), w: sW, h: sH / N, box: fpBox,
    drawings: (f) => {
      const parts = floorPack?.tiles[f]
      if (!parts?.length || !fpBox) return []
      if (building.pack) return packView ? parts.map((tile) => regionCorners(packPagePlacement(packView, building.pack!.aspect, tile), tile.clip)) : []
      const corners = floorPack?.fit && building.src?.length ? pagePlacement(building, shownAngle, floorPack.fit) : null
      return corners ? [corners] : []
    },
  }) : null
  /** is a board-px point on its storey's visible section? (true off the stack) — what decides
   *  whether a line's arrowhead, tag, label or stair mark still has somewhere to stand */
  const onSection = (floor: number | undefined, p: [number, number]) => {
    const s = sections?.get(floor ?? 0)
    return !s || inSection(p, s)
  }
  /** The zones — Absperrkreise and Flächen — whose interior holds ALL of their paper: the storey's
   *  section on the stack, the whole sheet off it (lib/storeyClip · enclosesSection). Not drawn,
   *  nor labelled, nor lock-chipped: everything visible is inside them, so they say nothing here,
   *  and their wash only tinted the storey (the demo's 100 m Absperrkreis on the EG, 11.10.2026).
   *  The record is untouched — the Karte and the Objekte list still show them. */
  const paperZones = new Set(sW && sH ? renderAnnos.flatMap((a) => {
    if (!((a.kind === 'circle' && (a.radiusN ?? 0) > 0) || (a.kind === 'area' && (a.pts?.length ?? 0) >= 3))) return []
    const ring: [number, number][] = a.kind === 'circle'
      ? circleRing(mapX(a.floor, a.x ?? 0) * sW, mapY(a.floor, a.y ?? 0) * sH, (a.radiusN ?? 0) * sW)
      : a.pts!.map(([x, y, f]) => [mapX(f ?? a.floor, x) * sW, mapY(f ?? a.floor, y) * sH])
    return enclosesSection(ring, sections?.get(a.floor ?? 0) ?? [rectPoly(0, 0, sW, sH)]) ? [a.id] : []
  }) : [])
  const drawnAnnos = paperZones.size ? renderAnnos.filter((a) => !paperZones.has(a.id)) : renderAnnos

  // Rotate the Gebäudeview to `toDeg`. Re-derives the footprint view and re-glues every
  // floor-stack annotation (x/y, freehand pts, team trails) so they stay on the same
  // real-world spot — see lib/footprint · remapPoint — and the VIEW with them (the pan at the
  // end). The single commit path: the north dial's popover, its slider and the two named-angle
  // chips inside it.
  const reorientTo = (toDeg: number) => {
    if (!building || !orientSrc || !onReorient || readOnly || !sW || !sH) return
    const fromDeg = viewAngle
    if (Math.abs(toDeg - fromDeg) < 0.01) return
    const view = buildView(orientSrc, toDeg)
    const layout = { boardW: sW, boardH: sH, floors: N }
    // …and the board the turn lands on: a pack's card follows its frame, so turning a flat frame
    // upright makes every storey band taller. The ink is stored against the box inside that band,
    // so the re-glue has to know both boards (lib/footprint · remapPoint).
    const nextTileAR = building.pack ? bandAspect(view.aspect) : tileAR
    const toLayout = { boardW: sW, boardH: sW * N * nextTileAR, floors: N }
    const mv = pointRemapper(orientSrc, fromDeg, toDeg, layout, toLayout)
    // where the view is looking, in tile coordinates, re-glued the same way (see the pan below)
    const anchor = (() => {
      const s = scaleRef.current, w = fit.w * s, h = fit.h * s
      if (!w || !h) return null
      if (s <= 1 && Math.abs(posRef.current.x) < 1 && Math.abs(posRef.current.y) < 1) return null
      const [nx, ny] = viewCentre()
      const floor = floorAt(ny)
      const [x, y] = mv([nx, localY(ny, floor)])
      return { x, y, floor }
    })()
    // ⚠️ the BEARINGS turn with the paper too (lib/stackFit · reorientBearings, 15.09.2026):
    // a stored rotation is relative to the sheet, and the sheet is what just moved. Without it
    // a Fahrzeug DRAWN on a tile stayed pointing where it was while the identical one placed
    // on the Karte — projected through the stack's fit — swung with the building. The same
    // re-glue drew the live preview while the slider was held (`previewAnnos`).
    const remapped = reorientAnnos(annos, { src: orientSrc, fromDeg, toDeg, layout, toLayout })
    // ⚠️ the re-glued marks and the turned footprint are ONE ↶ step: one ↶ used to put the
    // footprint back under marks still turned for the new view (hunt 24.11.2026,
    // frontend-state F3). The group also holds the store's step, where a mark is the Karte's.
    const endStep = historyGroup?.() ?? (() => {})
    try {
      commit(remapped) // re-glued annotations go through undo/redo + sync
      // `northUp` stays in sync (0° IS north-up) so pre-dial clients keep their binary read — on a
      // PACK it would be a lie (0° is the page as drawn, which is north-up only by luck), and the
      // rings would be the frame rectangle, which a pack deliberately has none of. Only the aspect
      // crosses over: it is what makes the tile box follow the turned frame.
      onReorient(building.pack
        ? { ...building, viewDeg: toDeg, ringAspect: view.aspect, tileAR: nextTileAR }
        : { ...building, viewDeg: toDeg, northUp: toDeg === 0, rings: view.rings, ring: view.rings[0], ringAspect: view.aspect })
    } finally { endStep() }
    emit('building.reorient', { northUp: toDeg === 0, deg: toDeg, planId: activeId })
    // …and the VIEW is re-glued too. The board keeps its size through a rotation (a stack's
    // aspect is the floor count, not the footprint's — see effAspect), so the storey cards stay
    // centred in their tiles; what moves is the content INSIDE them, around the footprint's own
    // bbox centre. Zoomed in on one corner of the building, that swings the corner off the
    // screen. Take the point the operator is looking at, re-glue it exactly like an annotation,
    // and pan it back under their eyes. At the fitted view there is nothing to hold — the whole
    // stack is on screen and centred by definition — so that one is left alone.
    if (anchor) centerOnPoint(anchor.x, anchor.y, anchor.floor)
  }
  // ── rotation popover (30.08., replaces the A8 dial drag) ── a hidden drag on a 44px dial was
  // «hard to control»; the north dial now opens a small popover with a
  // degree SLIDER instead. Within ~5° of the two meaningful angles — north-up and the long
  // axis — the slider snaps, live in the preview (shownAngle) so the catch is visible before
  // release; the two named angles are also one-tap chips.
  const DIAL_SNAP_DEG = 5
  const normDeg = (d: number) => { let x = d % 360; if (x > 180) x -= 360; if (x <= -180) x += 360; return x }
  /** The angle that puts real north up. For an outline that is 0 by construction (`src` is stored
   *  north-up); for a PACK it is the negative of the page's own bearing, which only its approved
   *  map fit knows — without one there is no such angle, and no chip offering it. */
  const northUpDeg = building?.pack ? (floorPack?.fit ? normDeg(-floorPack.fit.rotationDeg) : null) : 0
  const snapDial = (d: number) => {
    const n = normDeg(d)
    for (const target of [0, orientDeg, northUpDeg]) {
      if (target != null && Math.abs(normDeg(n - target)) <= DIAL_SNAP_DEG) return target
    }
    return n
  }
  const commitOrient = (deg: number) => { setDialDragDeg(null); reorientTo(snapDial(deg)) }
  // ⚠️ The popover is portalled to <body>, but React bubbles its events through the COMPONENT
  // tree — for the north dial's door that is the board's canvas, whose pointerdown pans and takes
  // pointer capture. Captured, a chip's click landed on the canvas («Norden oben» did nothing with
  // a mouse, rarely something on the iPad) and the slider's drag panned the board. Nothing inside
  // the popover is the board's (24.09.2026).
  const orientControls = (
    <div className="wb-orient-pop" onPointerDown={(e) => e.stopPropagation()}>
      <div className="wb-orient-row">
        <span className="wb-orient-lbl" aria-hidden>{appConfig.copy.whiteboard.orientSliderLabel}</span>
        {/* ⚠️ a cancelled gesture (iOS: the touch became a scroll) or the popover closing drops
            the preview instead of leaving the backdrop turned uncommitted (24.09.2026) */}
        <OrientSlider
          value={Math.round(normDeg(dialDragDeg ?? viewAngle))}
          label={appConfig.copy.whiteboard.orientSliderLabel}
          onPreview={(deg) => setDialDragDeg(snapDial(deg))}
          onCommit={commitOrient}
          onAbandon={() => setDialDragDeg(null)}
        />
        <b className="wb-orient-val">{Math.round(normDeg(dialDragDeg ?? viewAngle))}°</b>
      </div>
      <div className="wb-orient-chips">
        {/* «Wie gezeichnet» is the pack's own 0°: the sheet as the architect drew it, which is a
            meaningful place to come back to and is NOT north-up (that is the chip beside it) */}
        {building?.pack && (
          <Chip className="wb-orient-chip" selected={normDeg(shownAngle) === 0}
            onClick={() => commitOrient(0)}>{appConfig.copy.whiteboard.orientAsDrawn}</Chip>
        )}
        {northUpDeg != null && (
          <Chip className="wb-orient-chip" selected={normDeg(shownAngle) === northUpDeg}
            onClick={() => commitOrient(northUpDeg)}>{appConfig.copy.whiteboard.orientNorthUp}</Chip>
        )}
        {Math.abs(orientDeg) > 0.001 && (
          <Chip className="wb-orient-chip" selected={normDeg(shownAngle) === normDeg(orientDeg)}
            onClick={() => commitOrient(orientDeg)}>{appConfig.copy.whiteboard.orientLongAxis}</Chip>
        )}
      </div>
    </div>
  )
  // The plan's VIEW controls – Einpassen · the Gebäude's north dial · + − – ONE set for both
  // places they stand: the rail's view bar (ToolRail · controls), and on a tablet a plan with NO
  // rail (the Wiedergabe, a viewer-only plan) puts them in the same ViewBar in the same bottom-right
  // corner (owner, Üben feedback 27.11.2026: «every UI has the core elements at the same place»).
  // `railed`: the set stands in the rail's view bar, where + − are mouse-only like the Karte's;
  // without a rail they stay on touch too (owner pick 25.11.2026: the Karte & Objekte plan reader
  // keeps «Einpassen + −» – it has no other way to zoom but a pinch).
  const viewControls = (railed: boolean) => (
    <>
      {/* ⚠️ NO Ebenen row here (15.09.2026). The map's view bar opens a panel with
          the deployment's layers in it; this one opened an empty room — the Plan's twin
          rows went with the unified object model, and the sheet is lent nothing that can
          be switched. A word that answers a press with nothing is worse than no word. */}
      {/* «Einpassen» — where the map's view bar carries its compass / views button: the
          one control that puts the whole surface back in front of you. */}
      <button className="vrail-nbtn vrail-fit" title={appConfig.copy.nav.fit} aria-label={appConfig.copy.nav.fit} disabled={atRest} onClick={fitView}><span className="vrail-glyph"><Icon id="cross" /></span><span className="vrail-label">{appConfig.copy.nav.fit}</span><RailKey k={FIT_KEY} /></button>
      {/* the Gebäude's north dial (PlanCompass) – where the Karte's view bar carries its
          compass, and on a phone in the bottom bar beside «Einpassen» (20.10.2026, UX sweep
          M7; it floated top-right until then). It turns with the view, and where the building
          can be turned it is THE door to «Gebäude drehen» on every device – one door, so the
          rail's old separate compass tile (gone 29.09.2026, sweep K6) does not come back. */}
      {stack && fpView && (
        <PlanCompass variant="rail" deg={northDeg ?? shownAngle} northUnknown={northDeg == null}
          controls={canOrient && !readOnly ? orientControls : undefined} onFit={fitView} />
      )}
      {/* zoom ±: in a rail mouse only (.vrail-zoom is hidden under 1024px and on a coarse
          pointer) — the plan pinches on every touch form factor, and «Einpassen» above covers
          the one state that matters; without a rail always (see `railed`). «+» first, like the
          Karte's (owner pick C9, 05.11.2026). In a rail the pair is its own group behind the
          rails' one hairline (owner pick C12): the view bar draws it before the first
          .vrail-zoom (07-toolrail), hidden with them. */}
      <button className={cx('vrail-nbtn', railed && 'vrail-zoom')} title={appConfig.copy.nav.zoomIn} aria-label={appConfig.copy.nav.zoomIn} disabled={scale >= maxScale} onClick={() => zoom(1.3)}><span className="vrail-glyph"><Icon id="plus" /></span><span className="vrail-label">{appConfig.copy.nav.zoomIn}</span></button>
      <button className={cx('vrail-nbtn', railed && 'vrail-zoom')} title={appConfig.copy.nav.zoomOut} aria-label={appConfig.copy.nav.zoomOut} disabled={scale <= MIN_SCALE} onClick={() => zoom(1 / 1.3)}><span className="vrail-glyph"><Icon id="minus" /></span><span className="vrail-label">{appConfig.copy.nav.zoomOut}</span></button>

    </>
  )

  // WHICH object's plans these are, on the surface the plans are used — the one thing about a
  // plan set that cannot be read off any of its pages. It sits at the top-left of the stage,
  // beside the module tabs in the rail, so the tab strip and the name of what it lists are one
  // glance apart; it opens the same PlanPicker the [[O]] shortcut does. It is a floating chip
  // rather than a header row because the stage is deliberately full-bleed (the plan pans up
  // behind the top bar), and a solid bar would take that away from every plan to state
  // something that changes once an Einsatz.
  // It sits in the stage's BOTTOM-LEFT pill row beside the Maßstab and wears that pill, so the
  // two read-outs about «what am I looking at» share one corner — it used to be a hero-elevated
  // card in the TOP-left, stating from the corner of the plan that is actually looked at a thing
  // that changes once an Einsatz.
  // ⚠️ The READ-OUT and the SWITCH are two different things, and gating both on `onObjectSwitch`
  // meant the one session that is bound to a single object — a link-scoped viewer — was the only
  // one never told which object it is looking at. It reads either way; it is only tappable when
  // there is somewhere to tap to.
  // the ADDRESS, not the name: «Mühlemattstrasse 8» is shorter than «Schloss Bottmingen» and is
  // what the Einsatz is called by. The name is still what the picker and its toast say, because
  // that is where an object is searched for. Name is the fallback when there is no address.
  const objectChipName = objectAddress ?? objectName ?? appConfig.copy.whiteboard.objectNone
  // The chip is dropped whole on exactly two surfaces. The Gebäude tile (both faces — outline
  // picker and floor stack) already answers «welches Gebäude» with the chip right beside it,
  // which walks to the picker that changes it; the object read-out only repeated that in a
  // second pill nobody could act on. The blank Tafel has no plan for it to be about at all.
  // Everywhere else it stays: on a plan page nothing else names the object the sheet belongs to.
  // Field feedback 25.08.
  const objectChipHidden = osm || !!active.floorStack || active.id === 'tafel' || !!active.photo
  // A nearby-only object (the nearest one with plans, not the Einsatzadresse) is a warning the
  // chip carries itself: amber, the warn glyph, and the distance after the address. Short on
  // the pill, the full sentence in the label – the chip only hints, the reader gets the meaning.
  const nearbyDist = objectNearby ? fmtDistance(objectNearby.distanceM) : null
  // «Schlossgasse 9, 4104 Oberwil» → the street and number on a phone (sweep 28.10.2026 #8): the
  // row is one line beside the FAB and the Messungen chip, and the town is in the sheet's row.
  const [objectStreet, objectTown] = splitAddress(objectChipName)
  const objectChipShort = isPhone && objectStreet ? objectStreet : objectChipName
  const objectChipText = nearbyDist
    ? fillTemplate(appConfig.copy.whiteboard.objectNearby, { name: objectChipShort, distance: nearbyDist })
    : objectChipShort
  const objectNearbyLabel = nearbyDist ? fillTemplate(appConfig.copy.whiteboard.objectNearbyLabel, { distance: nearbyDist }) : null

  // ── The Plan sheet behind the chip (sweep 28.10.2026 #8, owner pick «B's bar + A's sheet») ──
  // The row used to carry Objekt · «Ref. …» · «⌖ Karte»: two lamps for one subject, and on a phone
  // the object's name squeezed down to its glyph. Now the Objekt chip (on the Gebäude stack: the
  // building chip) is the row's ONE chip and carries ONE lamp – the worse of link and scale
  // (planScale · planFactsTone) – and a tap opens PlanFactsSheet: the Objekt row (its switch),
  // «Karte» with the Passung inline, «Massstab» with its state. Every tap the old chips offered is
  // in there: start the pairing, the Passung's actions, (re)calibrate.
  // The sheet's open state IS the Passung's (`qualityFor`), so «Deckung prüfen» / «Punkte
  // hinzufügen» come back to it (usePlanGeoref · returnToQuality) and Escape closes it.
  // ⚠️ What is offered follows the old chips' gates exactly. The Massstab: not on the OSM face, the
  // blank Tafel, a viewer document or for an Einsatz-Link viewer, and on a LOCKED surface (el,
  // Führungsansicht, replay – `readOnlyProp`, not `slimRail`: RBAC audit 22.10.2026) as a read-out.
  // The Karte: wherever a sheet can carry a reference (usePlanGeoref · georefChipShown – a locked
  // session only once it is linked). A locked session READS the sheet – the same words and tones,
  // none of the actions – because an unchecked automatic fit must never look like a checked one,
  // whoever looks (roles-and-access).
  const scaleShown = (!readOnly || (readOnlyProp && !selectOnly)) && active?.viewer !== true && !osm && !blank && !linkViewer && !active.photo
  const factsShown = scaleShown || georefChipShown
  const factsTone = planFactsTone(georefChipShown ? georefChipTone(georefState) : null, scaleShown ? scaleTone : null)
  const factsOpen = factsShown && georefQuality && !georefArmed
  const toggleFacts = () => setQualityFor(georefQuality ? null : activeId)
  const factsLamp = factsShown ? <span className="wb-lamp" data-tone={factsTone} aria-hidden="true" /> : null
  // ⚠️ ONE cue per job (duck sweep ELEM.3, 17.11.2026): a chip with a lamp opens the Plan sheet,
  // one that goes somewhere (the object picker) wears the › – and one with no job at all is a
  // READ-OUT, a <span> with no button chrome (`.wb-chip-ro`), not a disabled chip drawn alive.
  const objectChip = objectChipHidden ? null : !factsShown && !onObjectSwitch ? (
    <span className="wb-scale-chip wb-tile wb-object wb-chip-ro" title={objectChipName} aria-label={[fillTemplate(appConfig.copy.whiteboard.objectIs, { name: objectChipName }), objectNearbyLabel].filter(Boolean).join(' – ')}>
      <Icon id={nearbyDist ? 'warn' : 'footprint'} />
      <span>{objectChipText}</span>
    </span>
  ) : (
    <button
      type="button"
      className={cx('wb-scale-chip wb-tile wb-object', nearbyDist && 'wb-object-nearby', factsOpen && 'arm')}
      // «Objekt» named the field, which is the one thing the value already says — a plan set
      // belongs to an Einsatzobjekt and nothing else in this corner is a place name. No chevron:
      // the lamp says there is more behind it. The words a screen reader needs (the lamp is no
      // word) live in the label.
      aria-label={[
        factsShown ? fillTemplate(appConfig.copy.whiteboard.facts.chipLabel, { name: objectChipName })
          : fillTemplate(onObjectSwitch ? appConfig.copy.whiteboard.objectSwitch : appConfig.copy.whiteboard.objectIs, { name: objectChipName }),
        objectNearbyLabel,
      ].filter(Boolean).join(' – ')}
      aria-expanded={factsShown ? factsOpen : undefined}
      title={objectNearbyLabel ?? (!factsShown && onObjectSwitch ? appConfig.copy.whiteboard.objectSwitchShort : undefined)}
      // with nothing behind it but the object, the chip is the picker's door as before
      onClick={factsShown ? toggleFacts : onObjectSwitch}
    >
      <Icon id={nearbyDist ? 'warn' : 'footprint'} />
      <span>{objectChipText}</span>
      {factsLamp ?? <Icon id="chevron" className="wb-chip-chev" />}
    </button>
  )
  // The Gebäude-Steckbrief's chip, beside the Objekt chip and only where that one stands with an
  // Objekt bound: these plans are of THAT building, and the Karte's row carries the same chip.
  // The floor stack and the Tafel drop it with the Objekt chip (`objectChipHidden`).
  // On a PHONE's plan too, since the button round (owner pick 18, 17.11.2026: «every plan shows the
  // same floating row»). It was kept off there from 09.10.2026, when the row was chips and «⚠ Gas ·
  // PV» took the room the Objekt chip's name needed; the phone's row is tiles now (09-whiteboard ·
  // .wb-tile, pick 12), each as wide as its word and capped, so the Objekt tile keeps its name.
  // `compact`: it is the Objekt chip's second half (R1, 27.10.2026) – «⚠ Gebäude-Info · Gas», the
  // Sofortmassnahmen as their glyph alone.
  // …and on the Gebäude STACK too, the building chip's second half (owner pick C8, 05.11.2026): the
  // stack is the one plan that IS the building, and its row said «Gebäude •» while the Karte said
  // «⚠ Gebäude-Info · Gas» – the hazard was gone exactly where the crew looks at the storeys. Not
  // on the outline picker (no building chosen yet). BuildingFloat renders nothing without content.
  const buildingFloat = (stack || (!objectChipHidden && (objectName || objectAddress)))
    ? <BuildingFloat info={buildingInfo ?? null} />
    : null


  // The banner half of the same warning (owner, 14.09.): the chip is permanent but small, and at
  // 3am a small amber pill is not a sentence. So the first time a plan of a merely-nearby object
  // is opened in this Einsatz, a banner over the sheet says both addresses side by side and
  // offers the picker. ✕ is remembered per Einsatz and object (lib/nearbyBanner) – after that
  // only the chip keeps saying it. Hidden where the chip is hidden: nothing there is that
  // object's plan.
  const bannerKey = objectNearby && incidentId ? nearbyBannerKey(incidentId, objectNearby.objectId) : null
  const [bannerGone, setBannerGone] = useState<string | null>(null)
  const nearbyBanner = bannerKey && nearbyDist && !objectChipHidden && bannerGone !== bannerKey && !nearbyBannerDismissed(bannerKey) ? (
    <div className="wb-nearby-banner" ref={readsStripAndDock} role="status">
      <Icon id="warn" />
      <span className="wb-nearby-text">
        <b>{appConfig.copy.whiteboard.nearbyBannerTitle}</b>{' '}
        {fillTemplate(appConfig.copy.whiteboard.nearbyBannerBody, { incident: incidentAddress || appConfig.copy.whiteboard.nearbyBannerNoAddress, object: objectChipName, distance: nearbyDist })}
      </span>
      {/* the two actions wrap TOGETHER under the sentence where the lane is narrow (09-whiteboard) */}
      <span className="wb-nearby-acts">
        {onObjectSwitch && (
          <button type="button" className="wb-nearby-switch" onClick={onObjectSwitch}>{appConfig.copy.whiteboard.objectSwitchShort}</button>
        )}
        <button
          type="button" className="wb-nearby-x" aria-label={appConfig.copy.closeDialog} title={appConfig.copy.closeDialog}
          onClick={() => { dismissNearbyBanner(bannerKey); setBannerGone(bannerKey) }}
        ><Icon id="close" /></button>
      </span>
    </div>
  ) : null

  // ── The way between the two faces of the ONE «Gebäude» tile ────────────────────────────────
  // The rail lists one entry for the outline picker and the floor stack (lib/useObjectPlans ·
  // railPlanTiles), so «ich will ein anderes Gebäude» needs a door — and it belongs HERE, in the
  // row that already answers «was schaue ich an» (Objekt · Maßstab), not as a second rail tile
  // that would put the mechanism back in the navigation it was just taken out of.
  // Only ever shown on the two surfaces it is about, and only once there is somewhere to go:
  // on the stack it opens the picker, on the picker (with a stack behind it) it goes back.
  // Pure navigation — but only where the picker can be used (see `buildingChipLocked`). Replacing
  // the building is still the picker's own act, with its confirm-and-undo (IncidentWorkspace ·
  // onSelectBuilding); this chip only walks there.
  // ⚠️ On the STACK the pill reads the building's own NAME, not the verb (owner, 18.09.2026).
  // «Anderes Gebäude wählen» is an instruction, and the object read-out beside it is dropped on
  // exactly this surface (objectChipHidden) — so the one pill that could answer «which building
  // am I standing in» spent its whole width telling the operator what tapping it would do. The
  // name (the object's ADDRESS, name as fallback — the same string objectChip uses, because a
  // BuildingDoc carries no name of its own) plus a chevron says both: what this is, and that
  // the pill goes somewhere. The VERB stays in title/aria-label, so a screen reader and a
  // long-press still get the instruction that left the face.
  // On the picker face there is no stack to name yet — «Zurück zum Gebäude» is the whole point
  // of the pill there, and it keeps the never-truncating treatment (.wb-building).
  const buildingChipLabel = stack ? appConfig.copy.whiteboard.replaceBuilding : appConfig.copy.whiteboard.backToBuilding
  // …and with no object bound at all there is no name to show: the verb comes back, and with it
  // the never-truncating treatment, rather than a pill reading «Kein Objekt» about a building
  // that is plainly there.
  const buildingChipName = stack ? objectAddress?.trim() || objectName?.trim() || null : null
  // ⚠️ …but not for a session that cannot pick (25.09.2026, 3am test on staging): the picker face
  // is non-interactive under the lock (OsmOutline · interactive), so «Anderes Gebäude wählen» led
  // an `el` to outlines it could not tap and no «Übernehmen» — a door into a dead end. Locked, the
  // stack's pill is only the building's NAME as a read-out (the `.wb-object` recipe: disabled, not
  // greyed); with no name there is nothing to read and no pill. The picker face's «Zurück zum
  // Gebäude» stays for everyone: it is the way OUT.
  const buildingChipLocked = stack && readOnlyProp
  // ⚠️ On the stack the chip is ALSO the Plan sheet's door (sweep 28.10.2026 #8): the Objekt chip is
  // dropped there, so the building's name carries the lamp, and «anderes Gebäude wählen» is the
  // sheet's top row. Named by the plan's own word («Gebäude») when no object is bound – a verb on
  // a chip that opens a sheet would promise the wrong thing.
  // On the stack it wears #building (the building itself), not #footprint (an outline from above,
  // the picker's and the Karte's glyph) – hill climb r20, Opus 3.
  const stackFacts = stack && factsShown
  // …and like the Objekt chip, street and number only on a phone (the town is in the sheet's row)
  const [buildingStreet, buildingTown] = splitAddress(buildingChipName)
  const buildingFactsName = buildingStreet || active.code
  const switchBuildingFace = () => onBuildingFace?.(stack ? 'pick' : 'stack')
  // an armed symbol/shape dock owns Android Back (ToolDock · its ✕) until it is disarmed
  const docked = (tool === 'symbol' && !!armed) || (!!pendingShape && tool === 'shape')
  useScreenBack(onBuildingFace && !stack && osm && building && !replay && !docked && !(georefArmed && !isPhone) ? switchBuildingFace : undefined)
  const buildingChip = stackFacts ? (
    <button
      type="button"
      className={cx('wb-scale-chip wb-tile wb-building wb-building-named', factsOpen && 'arm')}
      aria-label={fillTemplate(appConfig.copy.whiteboard.facts.chipLabelBuilding, { name: buildingChipName ?? active.code })}
      aria-expanded={factsOpen}
      onClick={toggleFacts}
    >
      <Icon id="building" />
      <span>{isPhone ? buildingFactsName : buildingChipName ?? active.code}</span>
      {factsLamp}
    </button>
  ) : onBuildingFace && (stack || (osm && building)) && !(buildingChipLocked && !buildingChipName) ? (
    <button
      type="button"
      className={`wb-scale-chip wb-tile wb-building${buildingChipName ? ' wb-building-named' : ''}`}
      aria-label={buildingChipLocked ? buildingChipName! : buildingChipLabel}
      title={buildingChipLocked ? undefined : buildingChipLabel}
      disabled={buildingChipLocked}
      onClick={switchBuildingFace}
    >
      <Icon id={stack ? 'building' : 'floors'} />
      <span>{buildingChipName ?? buildingChipLabel}</span>
      {buildingChipName && !buildingChipLocked && <Icon id="chevron" className="wb-chip-chev" />}
    </button>
  ) : null

  /** the picker face's «Zurück zum Gebäude»: the only way to the stack there, so it always stands */
  const pickerWayBack = stack ? null : buildingChip

  // …and the sheet itself: the place on top, then the two facts (PlanFactsSheet).
  const closeFacts = () => setQualityFor(null)
  const C = appConfig.copy.whiteboard
  const factsPlace = stack
    ? {
        icon: 'building', name: buildingFactsName,
        sub: [buildingTown, onBuildingFace && !buildingChipLocked ? C.facts.switchBuilding : null].filter(Boolean).join(' · ') || undefined,
        onClick: onBuildingFace && !buildingChipLocked ? () => { closeFacts(); onBuildingFace('pick') } : undefined,
      }
    : {
        icon: nearbyDist ? 'warn' : 'footprint', warn: !!nearbyDist, name: objectStreet || objectChipName,
        sub: [objectNearbyLabel ?? objectTown, onObjectSwitch ? C.facts.switchObject : null].filter(Boolean).join(' · ') || undefined,
        onClick: onObjectSwitch ? () => { closeFacts(); onObjectSwitch() } : undefined,
      }
  const factsLink: PlanFact | undefined = !georefChipShown ? undefined
    : georefState.kind === 'linked' && georefFit ? {
        tone: georefChipTone(georefState), status: C.georef.chipLinked,
        body: (
          <GeorefQuality
            embedded
            readOnly={readOnly}
            fit={georefFit}
            auto={hasAutoPairs(georefPairs)}
            approved={georefApproved}
            realPoints={realPairCount(georefPairs)}
            onClose={closeFacts}
            onAddPoint={() => beginGeoref({ returnToQuality: true })}
            // «Deckung prüfen» needs BOTH pictures on screen, which is exactly what the armed
            // split is — so the check arms the mode and comes up with the outline already drawn.
            onCheck={() => beginGeoref({ check: true, returnToQuality: true })}
            onTransfer={georefTransferTargets.length ? () => setGeorefTransferOpen(true) : undefined}
            // an Einsatz's own binding is a ↶ step: reset at once, no toast, ↶ takes it back (the
            // delete rule, lib/removal); a station sheet's reset asks in the panel first
            undoable={isIncidentGeorefKey(activeGeorefKey)}
            onReset={() => {
              closeFacts()
              // a station sheet: the panel asked first, and its facts now offer «Karte verknüpfen»
              resetGeorefPlan(activeGeorefKey)
            }}
          />
        ),
      }
    : {
        // ⚠️ the verb, not an empty Passung: a plan with no reference has nothing to read yet
        tone: 'grey', status: C.facts.unlinked, note: C.facts.unlinkedNote,
        actions: readOnly ? undefined : [{ label: C.facts.link, icon: 'link', primary: true, onClick: () => { closeFacts(); beginGeoref() } }],
      }
  // ⚠️ An AUTOMATIC scale is a reading, never a door into a second, competing manual calibration:
  // it is derived from the Kartenverknüpfung (or the Gebäude's Grundriss) and is corrected there.
  const factsScale: PlanFact | undefined = !scaleShown ? undefined : {
    tone: scaleTone,
    status: scaleAuto ? C.scale.chipAuto
      : scaleStale ? C.facts.scaleStale
      : calibrated ? fillTemplate(C.scale.chipCalibrated, { m: String(activeScale!.refM) })
      : C.scale.chipUncalibrated,
    // only a GEOREF-derived scale comes «aus der Kartenverknüpfung» – the Gebäude's from its Grundriss
    note: scaleAuto ? (georefFit || packMPerU ? C.facts.scaleFromFit : C.facts.scaleFromFootprint)
      : scaleStale ? C.facts.scaleStaleNote
      : calibrated ? C.facts.scaleByHand
      : georefChipShown ? C.facts.scaleNoneLinkable : C.facts.scaleNone,
    actions: readOnly || scaleAuto ? undefined : [{
      label: calibrated || scaleStale ? C.scale.recalibrate : C.scale.calibrate, icon: 'measure',
      // the primary only where no link is offered to carry the scale instead
      primary: !georefChipShown && !calibrated,
      onClick: () => { closeFacts(); setTool('scale') },
    }],
  }
  const factsTitle = fillTemplate(C.facts.title, { name: active.code || active.title })
  // Viewer-only plan (e.g. PV / documentation PDF): bypass the annotation board entirely and
  // show a plain, natively-scrolling multi-page PDF viewer — no tools, no stitched pan/zoom board.
  // the Tafel's page strip, on the Skizze and on every page alike
  const strip = onTafel ? (
    <TafelPageStrip pages={pages} titles={titles} current={page} labelled={railLabels !== 'off'} templates={templates} readOnly={sheetReadOnly} onPick={setPageSel} onAdd={addPage}
      photo={tafelPhotos && { file: takePhotoPage, verlauf: () => setPhotoPicker(true) }}
      onRemove={photoSheet ? () => removePage(page) : undefined} />
  ) : null
  const photoPickerSheet = photoPicker && tafelPhotos ? (
    <TafelPhotoPicker photos={tafelPhotos.uploaded()} onClose={() => setPhotoPicker(false)}
      onPick={(p) => { setPhotoPicker(false); addPhotoPage(p) }} />
  ) : null
  /** what «Drucken» on a form page prints: the form pages – a photo page prints in the Rapport
   *  only (lib/tafelPrint) */
  const printable = pages.filter((p) => !photoPageIds.has(p.id))
  // A Tafel PAGE is a form, not a drawing surface: it takes the stage, and none of the board's
  // apparatus (rails, docks, chips) is drawn over it. The hooks above still ran, so the Tafel's
  // history and its ↶ stay wired exactly as on the Skizze.
  const formPage = formOpen ? pages.find((p) => p.id === page) : undefined

  // What every <PlanAnno> reads, ONE object while nothing it depends on changes: PlanAnno is
  // memo'd, so a render of the board that changes none of this (a pan, a zoom-free view report, a
  // panel opening) renders no annotation. The writers are steady (lib/useSteadyFns); the data is
  // the sheet's geometry, the tool, the annos and the hazard tables' version. Nothing here reads
  // the pan offset.
  const annoFns = useSteadyFns({
    chipDown, setEditId, setSelId, setNotePanelId, patchCommit, typeText, endTextEdit, textFieldEnded,
    teamNameTaken, onTeamTrupp, onTeamNewTrupp, onShowTrupp, markPosition, clearTrail, removeWithConnections, removeWithTrail,
    toggleTrail, rotDown, rotMove, rotUp,
  })
  const annoBoard: PlanAnnoBoard = useMemo(() => ({
    sW, sH, scale, mapX, mapY, stack, symBase, txtBase, tool, readOnly, captionMode, sym, annos, trupps, truppSeverities, chipRef, hazardVersion,
    ...annoFns,
  }), [sW, sH, scale, mapX, mapY, stack, symBase, txtBase, tool, readOnly, captionMode, sym, annos, trupps, truppSeverities, chipRef, hazardVersion, annoFns])
  /** the annos PlanAnno draws – on the stack one instance per storey the object spans; held, so
   *  each instance keeps its identity for the memo */
  const annoItems = useMemo(
    () => shownAnnos.filter((a) => a.kind !== 'draw').flatMap((a) => stack ? stackInstances(a, floorsTTB) : [a]),
    [shownAnnos, stack, floorsTTB],
  )

  if (formPage) {
    return (
      <div className="whiteboard wb-tafel-page">
        {/* the strip in the row a plan's «which place» chips stand in (owner, before the release) */}
        <div className="wb-botleft">{strip}</div>
        {/* the Präsentationsmodus' rings and lines on the page, and «Zeigen» on it */}
        {presentation && <PageMarks key={`marks-${formPage.id}`} p={presentation} top={laneTop} />}
        <TafelFormPage key={formPage.id} pageKey={formPage.id} title={titles.get(formPage.id)} data={viewOf(formPage)} readOnly={readOnly} isPhone={isPhone}
          onChange={(next, act) => editPage(formPage.id, next, act)} onRemove={() => removePage(formPage.id)}
          // typed over another device's value for the same cell: the later stands, the Verlauf says so
          onConflict={(where, kept, lost) => log('warn', fillTemplate(appConfig.copy.journal.tafelConflict, { page: titles.get(formPage.id) ?? labelText(formPage.form.page.title), where, kept, lost }), { subjectId: formPage.id })}
          onPrint={incidentId ? (all) => void printPages(all ? printable : [formPage]) : undefined} pageCount={printable.length} printing={printing}
          scene={tafel?.scene} onOpenKarte={tafel?.onOpenKarte} pendenzen={tafel?.pendenzen}
          // the bottom: the strip's row and its air, so the last ruling scrolls above it — on a
          // phone above THE floating row (15-mobile · --float-bottom), on a tablet above the row
          // the right: a form page has no tool rail, so it ends where every full page does (Surface · .shell)
          inset={{ top: laneTop, left: isPhone ? 0 : side.l, right: isPhone ? 0 : 16, bottom: isPhone ? 'calc(var(--float-bottom, 72px) + var(--line-h) + 16px)' : 'calc(16px + var(--line-h) + 24px)' }} />
        {photoPickerSheet}
      </div>
    )
  }

  if (active?.viewer && active.imageUrl) {
    // .whiteboard is already `position:absolute; inset:0` (a containing block for the
    // absolutely-positioned scroller) — don't override it, or the container collapses to 0 height.
    return (
      <div className="whiteboard">
        {/* a viewer-only document is still one of THIS object's plans — the chip belongs on it
            too, or the read-out would blink out on exactly the plans nobody can annotate. No
            Maßstab beside it here: there is nothing to calibrate on a document. */}
        {nearbyBanner}
        {/* the row is the reader's to render: on a tablet its section bar stands in it (PdfScroller) */}
        <PdfScroller key={active.id} url={planUrl(active.imageUrl)} fileName={[objectName, active.title || active.code].filter(Boolean).join(' – ')}
          row={replay ? undefined : <><span className="wb-join">{objectChip}{buildingFloat}</span>{readingsChip}</>} />
      </div>
    )
  }

  return (
    // ⚠️ `wb-georef-split` is what the app's ONE live map keys off (09-whiteboard.css): the board
    // gives up the right half and the map that was hidden behind it becomes visible again. No
    // second map instance — this one already carries every layer, every symbol and the operator's
    // own framing. Not on a phone: there the surfaces take turns instead (lib/georefMode).
    <div className={`whiteboard${!readOnly && (tool === 'line' || tool === 'area') ? ' wb-drawing' : ''}${georefArmed ? ' wb-georef-armed' : ''}${georefArmed && georef.check ? ' wb-georef-check' : ''}${georefArmed && !georef.check && !isPhone ? ' wb-georef-split' : ''}`}>
      {/* the plan DOCUMENTS are picked in the global left NavRail (it is pure navigation); the
          object they all belong to is named on the chip in the bottom-left corner */}
      {/* plan canvas + annotation layer */}
      <div className="wb-stage" ref={stageRef}>
        <div
          ref={setCanvas}
          // the Präsentationsmodus' edge arrows measure what is visible against this
          data-present-host=""
          className={`wb-canvas tool-${tool} ${pending || pendingShape ? 'placing' : ''}`}
          // capture-phase bookkeeping FIRST — it sees the fingers a chip's own handler
          // swallows, which is what makes the two-finger gesture work on a busy board.
          // ⚠️ It stands down entirely while ✥ / ⟳ are armed: React delegates at the app root, so
          // this capture handler runs BEFORE useArmedTransform's listener on this very element.
          // (A press no longer closes the note panel here: a pan keeps the selection – GESTURES.2 –
          // and the panel follows the selection, useNotePanelClosing.)
          onPointerDownCapture={(e) => {
            if (arm.armed && !(e.target as HTMLElement | null)?.closest?.('[data-arm-exempt]')) return
            trackDown(e)
          }}
          onPointerUpCapture={trackUp}
          onPointerCancelCapture={trackUp}
          onPointerDown={stageDown}
          onPointerMove={stageMove}
          onPointerUp={stageUp}
          onPointerCancel={stageUp}
        >
          <div
            ref={boardRef}
            className={cx('wb-board', blank && 'wb-board-blank', stack && 'wb-board-stack', apart && 'wb-board-grid')}
            // the reserved lanes are not symmetric (the rails differ), so the centre shifts by half
            // their difference — exactly what `vShift` does for the top bar (and the Gebäude's
            // chip row below). While the orientation preview stands, nothing on it takes a press:
            // what it draws is not where the sheet's objects are yet (`previewAnnos`).
            style={{ width: boardW || undefined, height: boardH || undefined, transform: `translate(-50%, -50%) translate(${pos.x + (side.l - side.r) / 2}px, ${pos.y + vShift}px)`, pointerEvents: previewing ? 'none' : undefined, ...(apart && { '--wb-zoom': scale }) } as React.CSSProperties}
          >
            {/* the Präsentationsmodus' fading rings, in plan space (z above every anno) */}
            {presentation && <BoardRings rings={presentation.rings} strokes={presentation.strokes} presenter={presentation.presenter} at={(f, x, y) => ({ x: mapX(f, x) / spanX, y: mapY(f, y) / spanY })} size={{ w: boardW, h: boardH }} onUnmark={presentation.onUnmark} />}
            {stack && building ? (
              <>
              {/* what is folded away, as a strip where the storey belongs – «+2 · 2. OG
                  ausgeblendet · einblenden». Chrome, not a tile: the board's geometry is the DRAWN
                  storeys, so nothing under it moves when one is folded (mock A, 16.09.2026). */}
              {folded.map(({ floor: f, seam, order, count }, i) => {
                // …in the grid there is no seam between two storeys: the strips stand in a row under it
                const [fx, fy] = geo.foldedAt(i)
                const top = apart ? fy * sH + FOLDED_GAP
                  : seam === 0 ? -(count - order) * FOLDED_H       // above the stack, in order
                  : seam >= N ? sH + order * FOLDED_H                      // below it
                  : (seam / N) * sH - FOLDED_H / 2 + order * FOLDED_H      // straddling the seam
                const name = storeyName(f)
                const teams = teamsOnFolded.get(f) ?? []
                const lead = teams[0]
                const label = `${name}${teams.length ? ` · ${teams.map((t) => t.name).join(', ')}` : ''} ${appConfig.copy.whiteboard.floorShow}`
                // ⚠️ the WHOLE strip is the button, and it says so by name: on a narrow tile the
                // «einblenden» word and the eye on the headers above are both dropped (09-whiteboard.css),
                // so this label is all that is left to announce what tapping the row does.
                return (
                  <button key={`folded:${f}`} type="button" className="wb-floor-folded" style={{ top, left: fx * sW, width: sW, height: FOLDED_H }}
                    title={label} aria-label={label}
                    onPointerDown={(e) => e.stopPropagation()} onClick={() => toggleFloor(f)}>
                    {/* the same words as the drawn storey's label (K5): the chip only for a custom name */}
                    {customStorey(f) && <span className={`wb-floor-idx${f === 0 ? ' zero' : ''}`}>{signedFloor(f)}</span>}
                    <span className="wb-floor-name">{name}</span>
                    {/* who stands up there (M7 = B, 17.11.2026): the first Trupp's own chip – dot and
                        name as on the plan, the alarm tint of its marker (.team-dot.tone-*) – the
                        one in most trouble first, «+n» for the rest */}
                    {lead && (
                      <span className={`team-dot wb-floor-folded-team${lead.tone ? ` tone-${lead.tone}` : ''}`} style={{ '--team': shownTeamColor(lead.color) } as React.CSSProperties}>
                        <i /><b><span>{lead.name}{teams.length > 1 ? ` +${teams.length - 1}` : ''}</span></b>
                      </span>
                    )}
                    {!lead && <span className="wb-floor-folded-state">{appConfig.copy.whiteboard.floorHidden}</span>}
                    <span className="wb-floor-folded-cta"><Icon id="eyeoff" /><span className="wb-floor-folded-verb">{appConfig.copy.whiteboard.floorShow}</span></span>
                  </button>
                )
              })}
              {floorsTTB.map((f, idx) => (
                <div key={f} className={`wb-floor${dropFloor === f ? ' wb-floor-drop' : ''}`} style={{ left: geo.tiles[idx].x * sW, top: geo.tiles[idx].y * sH, height: sH / N, width: sW }}>
                  {(() => {
                    // Sweep K5 (29.09.2026): the storey's acts live in its LABEL. A tap on «4. OG»
                    // opens «Ausblenden · Geschoss entfernen»; the eye and the red bin that stood on
                    // every tile at rest (four at once on a tablet, half a phone tile each) are gone
                    // from the canvas — delete is the rarest act here and was the loudest shape.
                    // «Ausblenden» is a way of LOOKING (device-local, never asks, the folded strip
                    // is the way back), so it is offered on read-only surfaces too; «Geschoss
                    // entfernen» is still the owner's confirm-with-undo (IncidentWorkspace ·
                    // onRemoveFloor), only its door moved.
                    const name = storeyName(f)
                    const W = appConfig.copy.whiteboard
                    const canHide = floorsTTB.length > 1
                    const canRemove = f !== 0 && !readOnly && !building.pack && !floorPack?.tiles[f]
                    const canCopy = !readOnly && allFloorsTTB.length > 1
                    const words = <>
                      {/* the word only («4. OG», «EG»): the signed chip said the same thing again.
                          It comes back only when a custom name («Hauptebene») hides the order. */}
                      {customStorey(f) && <span className={`wb-floor-idx${f === 0 ? ' zero' : ''}`}>{signedFloor(f)}</span>}
                      <span className="wb-floor-name">{name}</span>
                    </>
                    if (!canHide && !canRemove && !canCopy) return <div className="wb-floor-label">{words}</div>
                    // ⚠️ the popup is portalled out of the board, but React still bubbles its pointer
                    // events up through this tile to the pan/zoom surface, which captured the pointer
                    // and swallowed a mouse click on every item («Ausblenden», «Kopieren nach …»)
                    return (
                      <span className="wb-floor-menu-host" onPointerDown={(e) => e.stopPropagation()}>
                      <Menu
                        align="start"
                        trigger={
                          <button type="button" className="wb-floor-label wb-floor-menu"
                            title={canRemove ? fillTemplate(W.floorMenu, { name }) : `${name}: ${W.floorHide}`}
                            aria-label={canRemove ? fillTemplate(W.floorMenu, { name }) : `${name}: ${W.floorHide}`}
                            onPointerDown={(e) => e.stopPropagation()}>
                            {words}<Icon id="chevron-down" />
                          </button>
                        }
                        items={[
                          ...(canHide ? [{ label: <><Icon id="eyeoff" /><span>{W.floorHideShort}</span></>, onClick: () => toggleFloor(f) }] : []),
                          ...(canCopy ? [{ label: <><Icon id="copy" /><span>{W.storeyCopy.menu}</span></>, onClick: () => setCopyFrom(f) }] : []),
                          ...(canRemove ? [{ label: <><Icon id="trash" /><span>{W.removeFloor}</span></>, onClick: () => removeFloor(f), danger: true }] : []),
                        ]}
                      />
                      </span>
                    )
                  })()}
                  {/* (the north dial used to be drawn on this tile, top-right. It now floats in
                      the viewport's corner — see <PlanCompass> below the board: inside the tile
                      it panned and zoomed away with the paper, taking the rotation control with
                      it. One compass, one corner, on every device.) */}
                  <div className="wb-floor-fp" style={{ width: fpBox?.w, height: fpBox?.h }}>
                    {/* px viewBox, no vector-effect — see WbInkLayer's header for why the 1×1
                        stretch + non-scaling-stroke pattern is banned on the board */}
                    <svg viewBox={`0 0 ${fpBox?.w || 1} ${fpBox?.h || 1}`} preserveAspectRatio="none" className="wb-floor-svg">
                      {/* the storey's Geschossplan page UNDER the outline, placed through the pack's
                          map fit and the footprint's geo anchor (lib/stackFit · pagePlacement) */}
                      {floorPack && floorPack.tiles[f]?.length && fpBox && (building.pack || (floorPack.fit && building.src?.length)) && (() => {
                        const parts = floorPack.tiles[f]
                        if (building.pack) {
                          // the tile box IS the reference frame: each of the storey's drawings is laid into it
                          // shifted by its OWN anchor difference, and only that drawing is rendered
                          // (lib/floorPackBinding) – two wings of one storey land side by side
                          return parts.map((tile) => (
                            <FloorPage key={`${f}:${tile.part}:${tile.url}`} url={tile.url} corners={packPagePlacement(packView!, building.pack!.aspect, tile)}
                              region={tile.clip} w={fpBox.w} h={fpBox.h} floors={drawings} onDensity={takeStackDensity} />
                          ))
                        }
                        // a footprint stack places the whole page through the fits – one page, one raster
                        const corners = pagePlacement(building, shownAngle, floorPack.fit!)
                        return corners && <FloorPage key={parts[0].url} url={parts[0].url} corners={corners} w={fpBox.w} h={fpBox.h} floors={N} onDensity={takeStackDensity} />
                      })()}
                      {building.pack && !floorPack?.tiles[f]?.length && fpBox && (
                        <text x={fpBox.w / 2} y={fpBox.h / 2} textAnchor="middle" className="wb-floor-noplan">{appConfig.copy.whiteboard.noFloorPlan}</text>
                      )}
                      {/* the footprint outline – a pack has none: its frame is a rectangle around
                          the drawing, and drawing it would put a box on every storey */}
                      {!building.pack && (fpView?.rings ?? building.rings ?? [building.ring]).map((ring, ri) => (
                        <polygon key={ri} points={ring.map((p) => `${p[0] * (fpBox?.w || 1)},${p[1] * (fpBox?.h || 1)}`).join(' ')} />
                      ))}
                    </svg>
                  </div>
                </div>
              ))}
              </>
            ) : osm && storeysComing ? (
              <div className="wb-blank-hint"><LoadingStatus size="surface">{appConfig.copy.whiteboard.storeysLoading}</LoadingStatus></div>
            ) : osm ? (
              /* the ONE interaction this surface has. Gated on the ROLE's read-only (viewer / EL /
                 locked / replay) — NOT on `readOnly`, which is true here for everybody by design
                 (see selectOnly above); picking a building is the whole point of the sheet. */
              // the building already in the stack is handed down so the picker can find it among the
              // live footprints and start it SELECTED — «Anderes Gebäude wählen» is almost always
              // «ergänzen». A building saved without a georeference has nothing to match on and
              // still starts empty, which `replacing` then says out loud.
              <OsmOutline key={active.id} center={osm.center} radiusM={osm.radiusM} onAspect={takeAspect}
                sW={sW} sH={sH}
                interactive={!readOnlyProp} replacing={!!building}
                preselectSrc={building?.geo ? building.src : undefined} preselectGeo={building?.geo}
                pin={incidentPos} onPick={onSelectBuilding} />
            ) : active.photo ? (
              // a Tafel photo page: its picture under the ink, measured like a PDF sheet
              photoBg && <PhotoViewport key={active.id} bg={photoBg}
                onAspect={(r, serverSrc) => { takeAspect(r); setPhotoShown(serverSrc ? `${activeId}|${serverSrc}` : localKey) }} />
            ) : blank ? (
              // the hint teaches the tools — a board that cannot be written on has none to teach, and
              // it steps aside the moment the first line or circle is being laid (sweep E.2)
              annos.length === 0 && !draft && !circleDraft && !readOnly && <div className="wb-blank-hint">{appConfig.copy.whiteboard.blankHint}</div>
            ) : (
              <PdfViewport
                key={active.id}
                url={planUrl(active.imageUrl)}
                fitW={fit.w}
                fitH={fit.h}
                scale={scale}
                pos={pos}
                vw={vp.w}
                vh={vp.h}
                onAspect={takeAspect}
                onPages={(pages) => setShownPages({ url: active.imageUrl, pages })}
              />
            )}

            {/* Absperrkreise — their own px-space layer, painted under the ink (WbCircleLayer) */}
            <WbCircleLayer annos={drawnAnnos} draft={circleDraft} sW={sW} sH={sH} boardW={boardW} boardH={boardH} mapX={mapX} mapY={mapY}
              color={appConfig.drawing.circleColor} selId={selId} flashId={flashId}
              onPickCircle={tool === 'pan' ? circleDown : undefined} sections={sections ?? undefined} />

            {/* committed drawings */}
            <WbInkLayer annos={drawnAnnos} draft={draft} draftFloor={draftFloorRef.current} draftClosed={tool === 'area'} draftOpen={noding} color={INK_DEFAULTS.color} width={INK_DEFAULTS.width} dashed={INK_DEFAULTS.dashed} hiddenTrails={hiddenTrails} outTrails={outTrails} mapX={mapX} mapY={mapY} apart={apart}
              selId={selId} flashId={flashId} networkIds={[...relationship.lineIds]} onPickDraw={tool === 'pan' ? drawDown : undefined}
              truppTones={truppTones} sW={sW} sH={sH} boardW={boardW} boardH={boardH} sections={sections ?? undefined} />
            {/* «Ring lädt, dann schnappt es» — the identical pair the Lage map draws: a blue chip
                BESIDE the target whose ring is the remaining dwell (only a full one attaches), and
                its red twin at the socket an attached endpoint is being pulled out of (only a full
                one releases). The key carries `since`, so re-entering the same target restarts the
                CSS fill. Cycle-forming targets never make the candidate list, so no blocked state.
                The explicit «Verbindung lösen» chip on a selected endpoint stays as it was.
                ⚠️ No ring for a LINE target (dwellFor = 0): it attaches the instant it is
                acquired, so there is no fill to picture — Karte parity. */}
            {planEndpointDragState?.candidate && dwellFor(planEndpointDragState.candidate) > 0 && (
              <span key={`${planEndpointDragState.candidate.key}:${planEndpointDragState.dwell.since}`} className="magnet-anchor wb-magnet"
                style={{ left: planEndpointDragState.candidate.point[0], top: planEndpointDragState.candidate.point[1] }}>
                <ConnectRing since={planEndpointDragState.dwell.since} armed={planEndpointDragState.dwell.armed} />
              </span>
            )}
            {planEndpointDragState?.attached && planEndpointDragState.detach > DETACH_SHOW_PROGRESS && (
              <span className="magnet-anchor wb-magnet"
                style={{ left: mapX(planEndpointDragState.origin[2] ?? 0, planEndpointDragState.origin[0]) * sW, top: mapY(planEndpointDragState.origin[2] ?? 0, planEndpointDragState.origin[1]) * sH }}>
                <NodeDeleteChip tone="release" progress={planEndpointDragState.detach} />
              </span>
            )}
            {planDraftMagnetState?.candidate && dwellFor(planDraftMagnetState.candidate) > 0 && (
              <span key={`${planDraftMagnetState.candidate.key}:${planDraftMagnetState.dwell.since}`} className="magnet-anchor wb-magnet"
                style={{ left: planDraftMagnetState.candidate.point[0], top: planDraftMagnetState.candidate.point[1] }}>
                <ConnectRing since={planDraftMagnetState.dwell.since} armed={planDraftMagnetState.dwell.armed} />
              </span>
            )}
            {/* «Angekuppelt» while placing — the Karte's twin (MapView · joinPreview, 11-measure.css) */}
            {planJoinPreview().map((j) => (
              <span key={`jp${j.key}`} className="magnet-anchor wb-magnet" style={{ left: j.point[0], top: j.point[1] }}>
                <span className="join-coupling" style={{ '--line': j.color } as React.CSSProperties} />
              </span>
            ))}
            {/* …and the same ring for a Rotation, at both the end being dragged and each of the
                two taps that lay it down (claimRotTarget) */}
            {/* the first of a Rotation's two points, while the second is still being looked for */}
            {rotStart && (
              <span className="magnet-anchor wb-magnet" style={{ left: mapX(rotStart[2] ?? 0, rotStart[0]) * sW, top: mapY(rotStart[2] ?? 0, rotStart[1]) * sH }}>
                <span className="place-anchor" />
              </span>
            )}
            {rotMagnet && (
              <span key={`rotmag:${rotMagnet.since}`} className="magnet-anchor wb-magnet"
                style={{ left: mapX(rotMagnet.floor, rotMagnet.x) * sW, top: mapY(rotMagnet.floor, rotMagnet.y) * sH }}>
                <ConnectRing since={rotMagnet.since} armed={rotMagnet.armed} />
              </span>
            )}

            {/* line arrowheads · repeated marker letters · free-text label + distance — rendered in
                board px (the ink SVG is stretched 1×1 and would distort them). Same feature set +
                spacing math as the Lage map (markerParamsAlong / —R— rhythm); the metric distance
                read-out now works too, once the plan is calibrated (lib/planScale). One per Linie. */}
            {/* stair marks (mock C, 14.09.2026): where a Leitung leaves a storey, a circled number
                says where it goes; where it arrives, where it came from – at the same spot on both
                tiles, the staircase. Tapping one moves the view to the other end of the climb. */}
            {stack && renderAnnos.filter((a) => a.kind === 'draw' && (a.pts?.length ?? 0) >= 2).flatMap((a) => {
              const p = a.pts!
              const color = a.color || COLORS[0]
              return floorCrossings(p, a.floor).flatMap((i) => [[p[i], p[i + 1]], [p[i + 1], p[i]]].map(([at, other], side) => {
                const atFloor = at[2] ?? a.floor ?? 0, otherFloor = other[2] ?? a.floor ?? 0
                // a climb made outside the storey's visible section has nowhere to stand
                if (!onSection(atFloor, [mapX(atFloor, at[0]) * sW, mapY(atFloor, at[1]) * sH])) return null
                const label = fillTemplate(side === 0 ? appConfig.copy.whiteboard.stairTo : appConfig.copy.whiteboard.stairFrom, { floor: signedFloor(otherFloor) })
                return (
                  <button key={`${a.id}:stair:${i}:${side}`} type="button" className="wb-line-stair" aria-label={label} title={label}
                    // off the vertex, like a badge: the vertex itself stays tappable (select, drag, ↑/↓)
                    style={{ color, transform: `translate(${mapX(atFloor, at[0]) * sW + 18}px, ${mapY(atFloor, at[1]) * sH - 18}px) translate(-50%, -50%)` }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      // …and if the other end is folded away, unfold it first
                      revealFloor(otherFloor)
                      centerOnceLaidOut(other[0], other[1], otherFloor)
                    }}>
                    {signedFloor(otherFloor)}
                  </button>
                )
              }))
            })}
            {renderAnnos.filter((a) => a.kind === 'draw' && (a.arrow || a.marker || a.label || a.showDistance || hasLineDecor(a)) && (a.pts?.length ?? 0) >= 2).map((a) => (
              <PlanLineDecor key={`am-${a.id}`} a={a} sW={sW} sH={sH} geo={geo} onSection={onSection} trupps={trupps} truppSeverities={truppSeverities}
                planMetres={planMetres} tagAt={tagSpots.get(a.id)} tool={tool} labelDown={labelDown} labelMove={labelMove} labelUp={labelUp} photo={!!active.photo} />
            ))}

            {/* area (Sektor/Abschnitt) labels — a labelled area renders its free text at the polygon
                centroid in board px (the 1×1 ink SVG would distort text). Draggable like a line label.
                «Auf Karte zeigen» prints the Fläche above it, exactly as the line label above prints
                its Länge — the switch existed for a plan area but nothing rendered what it turned on. */}
            {drawnAnnos.filter((a) => a.kind === 'area' && (a.label || a.showDistance) && (a.pts?.length ?? 0) >= 3).map((a) => {
              const bpx = a.pts!.map(([x, y, floor]) => [mapX(floor ?? a.floor, x) * sW, mapY(floor ?? a.floor, y) * sH] as [number, number])
              // on the stack: the centre of what is LEFT of the Fläche on its storey's section
              // (lib/storeyClip) — none when nothing of it shows
              const section = sections?.get(a.floor ?? 0)
              const centre = section ? visibleCentre(bpx, section) : null
              if (section && !centre) return null
              const cx = centre ? centre[0] : bpx.reduce((s, q) => s + q[0], 0) / bpx.length
              const cy = centre ? centre[1] : bpx.reduce((s, q) => s + q[1], 0) / bpx.length
              const areaLines: string[] = []
              if (a.showDistance) {
                const m2 = calibrated && activeScale ? polyAreaM2(a.pts!.map(([x, y]) => [x, y]), activeScale.mPerU, measureAR) : null
                areaLines.push(m2 != null ? fmtArea(m2) : active.photo ? appConfig.copy.whiteboard.scale.needsCalibrationPhoto : appConfig.copy.whiteboard.scale.needsCalibration)
              }
              if (a.label) areaLines.push(a.label)
              return (
                <span key={`al-${a.id}`} className="wb-line-label wb-area-label"
                  style={{ left: 0, top: 0, transform: `translate(${cx + (a.labelDx ?? 0) * sW}px, ${cy + (a.labelDy ?? 0) * sH}px) translate(-50%, -50%)`, cursor: tool === 'pan' ? 'move' : undefined }}
                  onPointerDown={tool === 'pan' ? (e) => labelDown(e, a.id, a.labelDx ?? 0, a.labelDy ?? 0) : undefined}
                  onPointerMove={tool === 'pan' ? labelMove : undefined}
                  onPointerUp={tool === 'pan' ? labelUp : undefined}
                  onPointerCancel={tool === 'pan' ? labelUp : undefined}>{areaLines.map((t, j) => <div key={j}>{t}</div>)}</span>
              )
            })}

            {/* Maßstab: node preview (board px) — the tapped reference endpoint(s) + segment */}
            {tool === 'scale' && (calNodes.length > 0 || calPrompt) && (() => {
              const nodes = calPrompt ? [calPrompt.a, calPrompt.b] : calNodes
              const pair = nodes.map(toDrawn)
              return (
                <svg className="wb-cal-line" width={boardW} height={boardH} style={{ left: 0, top: 0 }} aria-hidden>
                  {pair.length >= 2 && !measGap(nodes[0], nodes[1]) && <line x1={pair[0][0] * sW} y1={pair[0][1] * sH} x2={pair[1][0] * sW} y2={pair[1][1] * sH} />}
                  {pair.map((p, i) => <circle key={i} cx={p[0] * sW} cy={p[1] * sH} r={6} />)}
                </svg>
              )
            })()}

            {/* Messen: the measurement polyline / area (board px) + draggable nodes + cumulative
                labels — the Plan twin of the Lage map's measure tool, scaled by the calibration. */}
            {tool === 'measure' && measPath.length > 0 && (
              <>
                <svg className="wb-meas-svg" width={boardW} height={boardH} style={{ left: 0, top: 0 }} aria-hidden>
                  {measMode === 'area' && measPath.length >= 3
                    ? <polygon points={measDrawn.map((p) => `${p[0] * sW},${p[1] * sH}`).join(' ')} className="wb-meas-fill" />
                    : measRuns.map((run, i) => run.length >= 2 && <polyline key={i} points={run.map((p) => `${p[0] * sW},${p[1] * sH}`).join(' ')} className="wb-meas-stroke" fill="none" />)}
                </svg>
                {/* insert "+" at each segment midpoint */}
                {measPath.length >= 2 && measDrawn.map((p, i) => {
                  if (measMode === 'line' && i === measPath.length - 1) return null
                  const next = (i + 1) % measPath.length
                  if (measGap(measPath[i], measPath[next])) return null
                  const b = measDrawn[next]
                  return (
                    <button key={`mi-${i}`} className="wb-vins" title={appConfig.copy.measure.insertPoint} aria-label={appConfig.copy.measure.insertPoint}
                      style={{ left: 0, top: 0, transform: `translate(${((p[0] + b[0]) / 2) * sW}px, ${((p[1] + b[1]) / 2) * sH}px) translate(-50%, -50%)` }}
                      onPointerDown={(e) => measInsert(i, e)}><Icon id="plus" /></button>
                  )
                })}
                {/* draggable nodes (hold to delete) + cumulative-distance labels */}
                {measDrawn.map((p, i) => {
                  const cum = calibrated && i > 0 ? pathMetres(measMpts.slice(0, i + 1), activeScale!.mPerU, measureAR) : null
                  // the Lage's floor for a Messen node (MapView · the measure pads, GESTURES.13): a
                  // Strecke keeps two points, a Fläche three – for the hold and its right-click alike
                  const canDelete = measPath.length > (measMode === 'area' ? 3 : 2)
                  const hold = measPress.press(`m${i}`, () => measDelete(i), canDelete)
                  return (
                    <Fragment key={`mn-${i}`}>
                      {/* positioning wrapper so the handle's :active scale never clobbers the
                          board-px placement (mirrors how the map nests the handle in a Marker) */}
                      <div className="wb-meas-node" style={{ left: 0, top: 0, transform: `translate(${p[0] * sW}px, ${p[1] * sH}px) translate(-50%, -50%)`, pointerEvents: measFresh === i ? 'none' : undefined }}>
                        {/* `{...hold}` carries `data-holdaction` (lib/nodeHold): without it the hold-tooltip
                            popped «Gedrückt halten zum Löschen» mid-ring and ate the release (08.10.) */}
                        <button className={`measure-handle ${measPress.armed?.key === `m${i}` ? 'doomed' : ''}`}
                          title={appConfig.copy.measure.deleteNode} aria-label={appConfig.copy.measure.deleteNode}
                          {...hold}
                          onPointerDown={(e) => { hold.onPointerDown(e); measNodeDown(i, e); setMeasDragNode(i) }}
                          onContextMenu={(e) => { e.stopPropagation(); e.preventDefault(); if (canDelete) measDelete(i) }}
                        >{measPress.armed?.key === `m${i}` && <NodeDeleteChip progress={measPress.armed.progress} />}</button>
                      </div>
                      {measMode === 'line' && cum != null && measDragNode !== i && (
                        <span className="wb-line-label wb-meas-label" style={{ left: 0, top: 0, transform: `translate(${p[0] * sW}px, ${p[1] * sH}px) translate(-50%, -150%)` }}>{fmtDistance(cum)}</span>
                      )}
                    </Fragment>
                  )
                })}
                {/* area: total at the centroid */}
                {measMode === 'area' && calibrated && measPath.length >= 3 && (() => {
                  const cx = measDrawn.reduce((s, q) => s + q[0], 0) / measPath.length
                  const cy = measDrawn.reduce((s, q) => s + q[1], 0) / measPath.length
                  return <span className="wb-line-label wb-meas-label" style={{ left: 0, top: 0, transform: `translate(${cx * sW}px, ${cy * sH}px) translate(-50%, -50%)` }}>{fmtArea(measAreaM2)}</span>
                })()}
              </>
            )}

            {/* an Absperrkreis states its radius at the ring's top edge, exactly as the Karte does
                (MapView · circleLabels) — in the sheet's calibrated metres. Uncalibrated there is
                no honest number to print, so the ring simply carries none. */}
            {calibrated && activeScale && drawnAnnos.filter((a) => a.kind === 'circle' && (a.radiusN ?? 0) > 0).map((a) => {
              const cx = mapX(a.floor, a.x ?? 0) * sW, cy = mapY(a.floor, a.y ?? 0) * sH
              const r = (a.radiusN ?? 0) * sW
              return (
                <span key={`cr-${a.id}`} className="wb-line-label" data-circle-id={a.id}
                  style={{ left: 0, top: 0, transform: `translate(${cx}px, ${cy - r}px) translate(-50%, -100%)` }}>
                  {fmtDistance(circleRadiusM(a.radiusN ?? 0, activeScale.mPerU, measureAR))}
                </span>
              )
            })}

            {/* vertex editing for a selected line/area — node drag / insert / delete (one shared
                code path for Linie + Fläche). A many-point freehand stroke used to be skipped here
                entirely and so could not be reshaped at all; WbVertexHandles now thins its own
                grips instead (mirrors the map's cap). */}
            {editDraw && editDraw.kind !== 'circle' && tool === 'pan' && (
              <WbVertexHandles anno={renderAnnos.find((a) => a.id === editDraw.id) ?? editDraw} sW={sW} sH={sH} mapX={mapX} mapY={mapY} apart={apart}
                onVertexDown={vertDown} onInsert={insertVertex} onDeleteVertex={deleteVertex} onExtend={extendLine}
                // a Wand lives on one storey: it never climbs a stair like a Leitung does
                onClimb={stack && !editDraw.role ? climbLine : undefined} floors={stack ? floorsTTB : undefined} />
            )}
            {/* Absperrkreis: ONE grip on the ring (screen-right) sets the radius — the gesture
                that placed it, available again afterwards. It is the only way to resize on an
                uncalibrated sheet, where the editor's metre stepper has nothing to say. */}
            {editDraw?.kind === 'circle' && tool === 'pan' && (
              <WbCircleHandle anno={editDraw} sW={sW} sH={sH} mapX={mapX} mapY={mapY}
                onRadiusDown={(e) => rotDown(e, editDraw.id, 'radius')} onMove={rotMove} onUp={rotUp} />
            )}
            {/* unlock chip on every locked line/area/shape — the click-through ink's only tap
                target: a tap opens its editor («Sperren» pressed), a SHORT HOLD unlocks + selects (the Lage's twin, MapView · LockChip /
                MapMarkers · shape-lock-anchor). Its only job is unlocking, so it stays away where
                editing is locked anyway. Position mirrors the map: an area is chipped at its
                centroid, a line at its middle vertex, a shape at its centre. */}
            {!readOnly && tool === 'pan' && drawnAnnos.filter((a) => a.locked && (a.kind === 'shape' || a.kind === 'circle' || ((a.kind === 'draw' || a.kind === 'area') && a.pts?.length))).map((a) => {
              const pts = a.pts ?? []
              const mid = pts[Math.floor((pts.length - 1) / 2)]
              const p = a.kind === 'shape' || a.kind === 'circle'
                ? [mapX(a.floor, a.x ?? 0), mapY(a.floor, a.y ?? 0)] as const
                : a.kind === 'area'
                ? [pts.reduce((t, q) => t + mapX(q[2] ?? a.floor, q[0]), 0) / pts.length, pts.reduce((t, q) => t + mapY(q[2] ?? a.floor, q[1]), 0) / pts.length] as const
                : [mapX(mid[2] ?? a.floor, mid[0]), mapY(mid[2] ?? a.floor, mid[1])] as const
              return (
                <span key={`lk${a.id}`} className="wb-lock-anchor" style={{ left: p[0] * sW, top: p[1] * sH }}>
                  <LockChip onUnlock={() => { patchCommit(a.id, { locked: undefined }); setSelId(a.id) }} onOpen={() => setSelId(a.id)} />
                </span>
              )
            })}
            {/* explicit detach: the unlink chip beside a connected endpoint of the selected line (the
                Lage's, MapView) — dragging the node only moves/re-targets (never severs), so this is
                how a link is broken. */}
            {editDraw?.kind === 'draw' && tool === 'pan' && !planEndpointDragState && (['start', 'end'] as const).map((ep) => {
              const rel = ep === 'start' ? editDraw.startAttachment : editDraw.endAttachment
              const pts = renderAnnos.find((a) => a.id === editDraw.id)?.pts ?? editDraw.pts
              if (!rel || !pts || pts.length < 2) return null
              const p = ep === 'start' ? pts[0] : pts[pts.length - 1]
              return (
                <span key={`detach-${ep}`} className="line-detach-chip wb-magnet" role="button"
                  title={appConfig.copy.drawingEditor.detachConnection} aria-label={appConfig.copy.drawingEditor.detachConnection}
                  style={{ left: mapX(p[2] ?? editDraw.floor, p[0]) * sW + 16, top: mapY(p[2] ?? editDraw.floor, p[1]) * sH - 16 }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); detachPlanEndpoint(ep) }}><Icon id="unlink" /></span>
              )
            })}

            {/* Every covered floor exposes the same object through the full native renderer. */}
            {annoItems.map((a) => (
              <PlanAnno key={`${a.id}:${a.floor ?? 0}`} a={a} board={annoBoard} spoke={fan?.[`${a.id}:${a.floor ?? 0}`]}
                selected={selId === a.id} grouped={selIds.includes(a.id)} networked={relationship.objectIds.has(a.id)}
                editing={editId === a.id} trailShown={!hiddenTrails.has(a.id)} />
            ))}

            {/* trail breadcrumbs — a constant-size dot + timestamp at each RECORDED
                position, so the trail reads as a time-stamped log at a glance; an out Trupp's
                track wears its chip's done dim (`.raus`, as PlanAnno decides it) – on the dot and
                the time's inner span, so its plate stays opaque over a line */}
            {shownAnnos.filter((a) => a.kind === 'resource' && !hiddenTrails.has(a.id)).flatMap((a) =>
              (a.trail ?? []).map((p, i) => (
                <div
                  key={`dot-${a.id}-${i}`}
                  className={cx('wb-trail-dot', selId === a.id && 'sel', outTrails.has(a.id) && 'raus')}
                  style={{ transform: `translate(${mapX(p.floor ?? a.floor, p.x) * sW}px, ${mapY(p.floor ?? a.floor, p.y) * sH}px) translate(-50%, -50%)` }}
                >
                  <span className="wb-trail-mark" style={{ background: a.color || COLORS[0] }} />
                  <i><span>{p.t}</span></i>
                </div>
              )),
            )}

            {/* Geister-Spuren: the searched area a removed Trupp chip left behind
                (lib/truppTrails). Same breadcrumb dots, in the neutral ink and with no
                timestamp-selection state, because it is a record rather than a Trupp — it is not
                selectable AS one. The label chip is the hit target: one tap offers «Spur
                löschen» with the existing confirm (IncidentWorkspace · deleteGhostTrail). Each
                point is drawn on the storey it was WALKED on (TrailPoint.floor), not on the
                chip's last tile — a Trupp that went up was a floor below a minute ago. */}
            {ghostTrails.map((g) => {
              const pts = g.points ?? []
              const head = pts[pts.length - 1]
              const label = ghostTrailLabel(g, appConfig.copy.whiteboard.team, trupps)
              return (
                <Fragment key={g.id}>
                  {pts.map((p, i) => (
                    <div key={`ghost-${g.id}-${i}`} className="wb-trail-dot wb-ghost-trail-dot"
                      style={{ transform: `translate(${mapX(p.floor ?? 0, p.x) * sW}px, ${mapY(p.floor ?? 0, p.y) * sH}px) translate(-50%, -50%)` }}>
                      <span className="wb-trail-mark" />
                      <i>{p.t}</i>
                    </div>
                  ))}
                  {head && (onGhostTrail ? (
                    <button type="button" className="wb-ghost-label"
                      style={{ left: `${mapX(head.floor ?? 0, head.x) * sW}px`, top: `${mapY(head.floor ?? 0, head.y) * sH}px` }}
                      title={fillTemplate(appConfig.copy.whiteboard.ghostTrailHint, { name: label })}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => { e.stopPropagation(); onGhostTrail(g.id) }}>
                      <Icon id="footprint" />{label}
                    </button>
                  ) : (
                    // a locked board has no «Spur löschen»: the label is a read-out (MapMarkers' twin)
                    <span className="wb-ghost-label"
                      style={{ left: `${mapX(head.floor ?? 0, head.x) * sW}px`, top: `${mapY(head.floor ?? 0, head.y) * sH}px` }}
                      title={fillTemplate(appConfig.copy.whiteboard.ghostTrailHint, { name: label })}>
                      <Icon id="footprint" />{label}
                    </span>
                  ))}
                </Fragment>
              )
            })}

            {/* create-tool capture layer */}
            {creating && (
              // side by side, a press in the gap between two storeys is on no storey: the layer covers the tiles only
              <div ref={inkLayer} className="wb-ink" style={apart ? { clipPath: `path('${geo.tiles.map((t) => `M${t.x * sW} ${t.y * sH}h${sW}v${sH / N}h${-sW}z`).join('')}')` } : undefined} onPointerDown={inkDown} onPointerMove={inkMove} onPointerUp={inkUp} onPointerCancel={inkUp}
                onPointerLeave={(e) => { clearDoorGhost(); if (e.pointerType === 'mouse') showRing(null, 0, true) }} />
            )}
            {/* the Durchgang the next click places – on its Wand, turned along it (mouse only) */}
            {doorGhost && tool === 'symbol' && pending === DOOR_SYMBOL && (
              <div className="wb-door-ghost" aria-hidden
                style={{ transform: `translate(${mapX(doorGhost.floor, doorGhost.x) * sW}px, ${mapY(doorGhost.floor, doorGhost.y) * sH}px) translate(-50%, -50%)` }}>
                <TacticalSymbol svg={sym.byName[DOOR_SYMBOL] ?? ''} sizePx={symBase} rotation={doorGhost.rotation} />
              </div>
            )}
            {/* the in-progress node draft is reshapeable IN PLACE (A3, 29.08.): the same vertex
                grips and «+» midpoint inserts a finished shape gets, sitting above the .wb-ink
                capture layer (their z-indices already beat it) so they stay tappable while the
                tool is armed — a tap beside them still lays the next point as before. */}
            {noding && !!draft?.length && (
              <WbDraftHandles pts={draft} closed={tool === 'area'} draftFloor={draftFloorRef.current}
                sW={sW} sH={sH} mapX={mapX} mapY={mapY} apart={apart}
                onVertexDown={draftVertDown} onVertexTap={tapDraftVertex} onInsert={draftInsert} onDeleteVertex={draftDeleteVertex} />
            )}
            {/* the open drawing says so (27.10.2026): «Wand offen» at its last point, pulsing, and the
                snap ring where the next point lands (usePlanDraft · ring / openName) */}
            {noding && !!draft?.length && openName && (() => {
              const last = draft[draft.length - 1]
              const x = mapX(last[2], last[0]) * sW, y = mapY(last[2], last[1]) * sH // a Punkte point always carries its storey
              return <OpenPill className="wb-open-pill" at={`${x},${y}`} style={{ transform: `translate(${x + 14}px, ${y - 34}px)` }}
                text={fillTemplate(appConfig.copy.toolDock.openPill, { name: openName })} />
            })()}
            {/* …and under a Wand corner being dragged (useWbVertexEdit · snapWallVertex) */}
            {(noding || tool === 'pan') && ring && <WbSnapRing ring={ring} sW={boardW} sH={boardH} />}
            {/* «Karte verknüpfen»: the numbered crosses live IN the board so they pan and zoom
                with the sheet. Shown while the mode is armed, and while the Passung is open —
                otherwise a reference set in June could not be found again in November. */}
            {canGeoref && (georefArmed || georefQuality) && (
              <GeorefBoardLayer pairs={georefPairs} mode={georef} armed={georefArmed} sW={sW} sH={sH} view={georefView} />
            )}
            {!georefArmed && photos.length > 0 && (
              <PlanPhotoMarks marks={photos} sW={sW} sH={sH} inert={tool !== 'pan'} />
            )}
            {!georefArmed && live.length > 0 && (
              <PlanLiveLayer
                marks={live}
                byName={sym.byName}
                sW={sW}
                sH={sH}
                // the sheet's own symbol size (symBase): the live feed renders exactly like a
                // symbol somebody placed here — presentation-equivalent, doctrine 30.08.
                sizePx={symBase}
                captionMode={captionMode}
                suppressedCaptions={mapSuppressedCaptions}
                // undefined (not a no-op) on a locked surface, so the mark shows no grab cursor
                // and no drag affordance it would refuse to honour
                onMove={readOnly || tool !== 'pan' ? undefined : moveLiveMark}
                onOpen={tool === 'pan' ? (id) => { setSelId(null); setSelIds([]); setLiveOpen(id) } : undefined}
                panFrom={(e) => panFrom(e)} stopPan={() => stopPan()}
              />
            )}
            {stackReadings.length > 0 && (
              <StackReadings points={stackReadings} floorsTTB={floorsTTB} storeyName={storeyName} boardH={sH} listed={apart}
                onPick={(id) => { setSelId(id); setSelIds([]) }} />
            )}
            {/* add a storey above (OG) / below (UG) — just OUTSIDE the stack, above the top floor
                and below the bottom floor, like a real building section; past the folded strips
                of that end (`--folded-h`), which stand there too. On a phone held sideways the
                pair stands right of the stack instead (`beside`) */}
            {stack && !readOnly && !building?.pack && (
              <>
                <button className={cx('wb-floor-add wb-floor-add-up', beside && 'wb-floor-beside')} style={{ '--folded-h': `${folded.filter((r) => !apart && r.seam === 0).length * FOLDED_H}px` } as React.CSSProperties}
                  onPointerDown={(e) => e.stopPropagation()} onClick={() => onAddFloor(1)} title={appConfig.copy.whiteboard.addFloorUp}><Icon id="plus" />{appConfig.copy.floor.ogShort}</button>
                <button className={cx('wb-floor-add wb-floor-add-down', beside && 'wb-floor-beside')} style={{ '--folded-h': `${folded.filter((r) => !apart && r.seam >= N).length * FOLDED_H}px` } as React.CSSProperties}
                  onPointerDown={(e) => e.stopPropagation()} onClick={() => onAddFloor(-1)} title={appConfig.copy.whiteboard.addFloorDown}><Icon id="plus" />{appConfig.copy.floor.ugShort}</button>
              </>
            )}
          </div>

          {/* the tool's number while a measure node is in the hand — fixed top-centre, where
              nothing moves while it changes; the label under the finger is suppressed above.
              Same class and reasoning as the Lage's readout (11-measure.css). */}
          {measDragNode != null && calibrated && measPath.length >= 2 && (
            <div className="measure-readout" aria-hidden>
              {measMode === 'line' ? fmtDistance(measLenM) : fmtArea(measAreaM2)}
            </div>
          )}
          {/* the Gebäude's north dial lives in the view bar (`viewControls`). A PHONE's plan with NO
              rail keeps it as a read-out in the viewport's top-right corner, NOT on the paper. */}
          {stack && fpView && readOnly && !slimRail && isPhone && (
            <PlanCompass variant="float" deg={northDeg ?? shownAngle} northUnknown={northDeg == null} onFit={fitView} />
          )}

          {/* ONE bar for every selection this sheet has — the same component, in the same corner
              of the viewport, as on the Karte (components/SelectionBar). It lives OUTSIDE the
              board's pan/zoom transform on purpose: the control that moves the paper's contents
              must not move with the paper. ⟳ is absent on an Absperrkreis, which is a centre and
              a radius and has no angle to turn. */}
          {barActive && (
            <SelectionBar
              onMove={barMove}
              onRotate={barCanRotate ? barRotate : undefined}
              // the ✕ is a group's only — a single Linie/Fläche/Form has its editor card's ✕
              onClose={barIds.length > 1 ? barDone : undefined}
              armed={arm.armed} onArm={arm.toggle}
              // ⌘D's writer, for ONE object of this sheet's own (not a group, not a mirror)
              onDuplicate={!readOnly && barIds.length === 1 && annos.some((a) => a.id === selId) ? duplicateSelection : undefined}
            />
          )}
          {/* …and the turn is read where it happens, not in the bar's far corner */}
          {(arm.turn ?? barTurn) && (arm.turn
            ? <SelectionTurn cx={arm.turn.cx} cy={arm.turn.cy} px={arm.turn.px} py={arm.turn.py} deg={arm.turn.deg} />
            : <SelectionTurn cx={barTurn!.cx} cy={barTurn!.cy} deg={barTurn!.deg} />)}

        </div>

        {/* on a locked surface the rail can only arm Messen, so the only dock this can render
            there is the Messen one (its ✕ / Strecke↔Fläche / Leeren — all ephemeral) */}
        {!calPrompt && (!readOnly || tool === 'measure') && <WbToolDocks
          tool={tool}
          lineMode={lineMode}
          areaMode={areaMode}
          stack={stack}
          grundriss={grundriss}
          pickInput={pickInput}
          draftActive={draftActive}
          setTool={setTool}
          onFinish={finishShape}
          measMode={measMode}
          setMeasMode={setMeasMode}
          // calibrating, the scale bar's taps – they tick off the steps in the dock's card
          measCount={tool === 'scale' ? calNodes.length : measPath.length}
          onMeasClear={() => setMeasPath(() => [])}
          onMeasClose={() => setTool('pan')}
          // the dock's «Massstab» mode – where Messen's panel offers «(Neu) kalibrieren» (same rule)
          onCalibrate={readOnly || scaleAuto ? undefined : () => setTool('scale')}
          measurable={calibrated}
          truppFinder={truppFinder}
          armed={armed}
          photo={!!active.photo}
        />}
      </div>

      {/* in-progress marquee box (client coords → fixed positioning) */}
      {marquee && (
        <div
          className="wb-marquee"
          style={{
            left: Math.min(marquee.x0, marquee.x1),
            top: Math.min(marquee.y0, marquee.y1),
            width: Math.abs(marquee.x1 - marquee.x0),
            height: Math.abs(marquee.y1 - marquee.y0),
          }}
        />
      )}

      {/* tool rail — the SAME shared <ToolRail> the Lage map renders, and the same rule: a
          locked surface keeps the rail with the slim tool set instead of losing it. Undo/redo
          and Leeren are gone: history is global (TopBar), bulk-remove is Mehrfach + delete.
          The one surface with NO rail at all is the selection-only Umrisse sheet (and a
          viewer-only PDF): there is nothing there a tool could do. */}
      {(!readOnly || slimRail) && (
        <ToolRail
          className="wb-tools"
          // ⚠️ the SAME device pref the Lage rail honours. It was missing here, so «Beschriftung
          // · Wörter» lit up the words on the map's rail and silently did nothing on the plan's —
          // one setting, two rails, and only one of them listening.
          labels={railLabels}
          primary={{ id: 'symbol', icon: appConfig.copy.primarySymbol.icon, label: appConfig.copy.whiteboard.symbol }}
          tools={(readOnly ? slimPlanTools : planTools).filter((t) => !(isPhone && active.id === 'tafel' && t.id === 'measure'))}
          // calibrating lights «Messen», the tile it belongs to (F5) – a tap there switches to Messen
          active={tool === 'scale' ? 'measure' : tool}
          open={noding && !!draft?.length}
          toolRefs={toolBtn}
          // ⚠️ Auswahl and Mehrfach share ONE rail slot (05.09., the same on the Karte): the rail
          // resolves that toggle, so a second tap on the armed Auswahl arrives here as 'lasso'
          // and a tap on the armed Mehrfach as 'pan' — both plain tool switches from here.
          onPick={(id) => pickTool(id as BoardTool)}
          controls={viewControls(true)}
        />
      )}
      {/* a plan with NO rail (the Wiedergabe, a viewer-only document) on a tablet or laptop: its
          view controls in the rail's own ViewBar, bottom right like on every surface (Üben feedback
          27.11.2026 – they floated top right, the north dial a chip under them). ⚠️ Out here beside
          the rail's, never inside `.wb-canvas`: there a press bubbled into the board's pan, which
          captured the pointer and took the click from «Einpassen». */}
      {readOnly && !slimRail && !isPhone && (
        <ViewBar of="plan-viewer" label={appConfig.copy.navRail.viewBar} labelled={railLabels === 'short'}>{viewControls(false)}</ViewBar>
      )}

      {/* the symbol's dock: [Unfall · Mehrere · Abbrechen] – the Lage map's twin (MapToolDocks). The
          bottom-centre pill that stood here went with the button round (owner picks 14 + 15,
          17.11.2026): the readout is the first tile of every dock now. */}
      {tool === 'symbol' && armed && (
        <ToolDock armed={armed} groups={[
          [{ type: 'close', onClick: () => armTool('pan') }],
          [{ type: 'toggle', icon: 'place-repeat', label: appConfig.copy.keepPlacing, short: appConfig.copy.keepPlacingShort, on: placeLock, onClick: () => setPlaceLock((v) => !v) }],
        ]} />
      )}

      {pendingShape && tool === 'shape' && (
        <ToolDock armed={armed} groups={[
          [{ type: 'close', onClick: () => armTool('pan') }],
          // the Form's name and preview lead the dock as its readout tile (`armed`, pick 14)
          // «mehrere nacheinander» has no meaning for a shape laid between two named places
          ...(SHAPE_TWO_POINT[pendingShape] ? [] : [[{ type: 'toggle' as const, icon: 'place-repeat', label: appConfig.copy.keepPlacing, short: appConfig.copy.keepPlacingShort, on: placeLock, onClick: () => setPlaceLock((v) => !v) }]]),
          [{ type: 'info', text: !SHAPE_TWO_POINT[pendingShape] ? appConfig.copy.dockHints.shape
            : rotStart ? appConfig.copy.dockHints.rotationEnd : appConfig.copy.dockHints.rotationStart }],
        ]} />
      )}



      {/* selected-symbol editor — the SAME ContextPanel the Lage map uses, so a plan
          symbol now exposes label / fields / notes / count / rotation identically */}
      {/* rendered in read-only too (viewer / EL view): tapping a plan symbol shows its
          details; the readOnly prop strips every edit affordance inside the panel. */}
      {editorSlotFree && selSymbol && (
        <ContextPanel
          key={selSymbol.id}
          // ⚠️ `floor` is remapped, not spread through: on a BoardAnno that name is the
          // floor-stack TILE INDEX, while the panel's `floor` is the signed Stockwerk badge
          // (see types · BoardAnno.storey). Handing the tile index to the stepper would have
          // shown «+3» for the third sheet and moved the symbol to another storey on a tap.
          // On the Gebäude stack the tile seeds BOTH ends of Von/Bis (anno.floor, absent = 0) – the
          // storey vocabulary is the same as on the Karte (15.09.2026); a span set here shows the
          // symbol as copies on every tile it covers.
          entity={{ ...selSymbol, floor: stack ? undefined : selSymbol.storey, ...(stack ? { floorFrom: selSymbol.floorFrom ?? selSymbol.floor ?? 0, floorTo: selSymbol.floorTo ?? selSymbol.floorFrom ?? selSymbol.floor ?? 0 } : {}) }}
          readOnly={readOnly}
          svg={selSymbol.symbol ? sym.byName[selSymbol.symbol] ?? '' : ''}
          onClose={() => setSelId(null)}
          // «Zentrieren», as on the Karte (ENT.6): the symbol to the middle of the free board, zoomed
          // in to at least twice the fit
          onCenter={() => centerOnPoint(selSymbol.x ?? 0.5, selSymbol.y ?? 0.5, selSymbol.floor ?? 0, Math.max(scale, 2))}
          subject="symbol"
          onPatch={(patch, phase) => patchSymbol(selSymbol, patch, phase)}
          onReadingAgain={() => commitAnnoFields(selSymbol, selSymbol.fields ?? {}, true)}
          captionDefault={captionMode}
          // every symbol on a storey tile has storeys – whatever its preset says about the badge
          controls={stack ? new Set([...symbolControls(selSymbol.symbol, sym.symbols.find((x) => x.name === selSymbol.symbol)?.cat), 'floorRange']) : symbolControls(selSymbol.symbol, sym.symbols.find((x) => x.name === selSymbol.symbol)?.cat)}
          titleOptions={symbolTitleOptions(selSymbol.symbol, sym.symbols.find((x) => x.name === selSymbol.symbol)?.cat)}
          fieldOptions={symbolFieldOptions(selSymbol.symbol, sym.symbols.find((x) => x.name === selSymbol.symbol)?.cat, rosterNames)}
          rosterRank={rosterRank}
          // who that name already is, on the entry itself + under the filled field — the Lage has
          // shown both since the roster pickers existed, the plan showed neither, so naming a
          // Fahrer who is under Atemschutz was silent on exactly the surface a Zugführer works on
          personStatus={personStatus}
          fieldHints={fieldHints?.(selSymbol.symbol, selSymbol.label, selSymbol.fields)}
          // Symbol→Mittel, identical to the map: a placed TLF books onto the Material sheet from
          // here too. Only where the station mapped material to symbols (the prop is absent
          // otherwise), and never read-only.
          protectedKeys={new Set(symbolPresetFieldKeys(selSymbol.symbol, sym.symbols.find((x) => x.name === selSymbol.symbol)?.cat))}
          // each row says what tells the lines apart – «Linie · 42 m → Hydrant» – the Karte's own
          // words (lib/connectedLines, ENT.6); the length through the sheet's scale, none uncalibrated
          connectedLines={annos.filter((a) => [a.startAttachment, a.endAttachment].some((rel) => rel?.target.kind === 'object' && rel.target.id === selSymbol.id)).map((a) => ({
            id: a.id,
            label: connectedLineLabel({ ...a, lengthM: a.pts && a.pts.length >= 2 ? planMetres(a.pts.map(([x, y]) => [x, y])) : null }, selSymbol.id, (id) => {
              const o = annos.find((x) => x.id === id)
              return o ? o.label || o.text || (o.symbol ? formatSymbolName(o.symbol) : undefined) : undefined
            }),
          }))}
          onFocusLine={(id) => setSelId(id)}
          onDelete={() => void removeWithConnections(selSymbol)}
          // only where being over means something (lib/objectDone · offersDone) — the Karte's rule
          onDone={!readOnly && (offersDone(selSymbol.symbol, sym.symbols.find((x) => x.name === selSymbol.symbol)?.cat) || !!doneOf(selSymbol))
            ? (on) => setAnnoDone(selSymbol, on) : undefined}
        />
      )}

      {/* a live vehicle's sheet (ENT.6): the Karte's read-only one – its name, its fields, who drives
          it and where it is from, «Zentrieren». Moving it is the drag; everything else is the Karte's. */}
      {editorSlotFree && liveSheet && (
        <ContextPanel
          key={`live:${liveSheet.id}`}
          entity={liveSheet.entity}
          readOnly
          svg={liveSheet.entity.symbol === appConfig.symbols.vehicleName ? vehicleSymbolSvg(liveSheet.entity.label ?? '', liveSheet.entity.rotation ?? 0) : liveSheet.entity.symbol ? sym.byName[liveSheet.entity.symbol] : undefined}
          onClose={() => setLiveOpen(null)}
          onCenter={() => centerOnPoint(liveSheet.pt.x, liveSheet.pt.y, 0, Math.max(scale, 2))}
          driver={{ value: liveSheetFacts.driver ?? '' }}
          origin={{ value: liveSheetFacts.origin ?? '' }}
          subject="live"
          // read-only: the panel writes none of these, they only satisfy its props
          onPatch={() => {}} onDelete={() => {}}
        />
      )}
      {/* note detail panel — the same ContextPanel, opened by the tap that selects the note (see
          notePanelId) and by placing one. The note's TEXT is its title, so the panel's title
          field edits the note itself. */}
      {editorSlotFree && selNote && (
        <ContextPanel
          key={selNote.id}
          entity={{ ...selNote, label: selNote.text, subtitle: appConfig.copy.notes.section }}
          readOnly={readOnly}
          // a note that was just put down opens ready to be written (see notePlacedId)
          autoFocusNote={notePlacedId === selNote.id && !readOnly}
          onClose={() => setNotePanelId(null)}
          subject="note"
          onPatch={(patch, phase) => patchNote(selNote, patch, phase)}
          // «Entfernen» ends the open typing here, as its own ↶ step without a Verlauf row, then removes
          onDelete={() => { setNotePanelId(null); endNoteTyping(selNote, selNote.text ?? '', { row: false }); void removeWithConnections(selNote) }}
        />
      )}

      {/* selected stroke / Linie / Fläche editor — the SAME shared DrawEditor the Lage map uses, so a
          plan line/area exposes the line presets (Freihand/Messpfeil/Rettungsachse) + colour / width /
          style / label / marker / arrow identically. Distance is omitted (a plan has no metric scale). */}
      {/* …and it opens in read-only too, like the ContextPanel two blocks up and like the Lage's
          own locked DrawEditor: an Einsatzleiter tapping a Leitung on the plan gets its Länge,
          its Leitung-Nr. and the Trupp on it. The panel strips every control that would change
          the shape itself (DrawEditor · readOnly). */}
      {editorSlotFree && selDraw && (
        <DrawEditor
          key={selDraw.id}
          readOnly={readOnly}
          drawing={{ kind: selDraw.kind as 'draw' | 'area' | 'circle', radiusM: selCircleM, color: selDraw.color, width: selDraw.width, dashed: selDraw.dashed, label: selDraw.label, marker: selDraw.marker, arrow: selDraw.arrow, arrowStop: selDraw.arrowStop, showDistance: selDraw.showDistance, fillOpacity: selDraw.fillOpacity, hatch: selDraw.hatch, teilstueck: selDraw.teilstueck, content: selDraw.content, lineNo: selDraw.lineNo, person: selDraw.person, role: selDraw.role, hose: selDraw.hose, relay: selDraw.relay, floorTag: stack ? selDraw.floorTag ?? selDraw.floor ?? 0 : selDraw.floorTag, startAttachment: selDraw.startAttachment, endAttachment: selDraw.endAttachment }}
          pointCount={selDraw.pts?.length ?? 0}
          /* the distance toggle appears once the plan is calibrated against its printed scale bar */
          supportsDistance={calibrated}
          /* same Messung section as the Lage, in the plan's calibrated metres — but no
             Höhenprofil: a building plan carries no height data */
          lengthM={selDraw.pts && selDraw.pts.length >= 2 ? planMetres(selDraw.pts.map(([x, y]) => [x, y])) : null}
          /* …and a Fläche measures itself the same way the Lage's does — Fläche + Umfang, in the
             plan's calibrated metres. Without these the Messung section simply never appeared for
             an area on a plan, so a Sektor drawn on Modul 2 could state neither. */
          areaM2={selCircleM != null ? Math.PI * selCircleM ** 2
            : selDraw.kind === 'area' && calibrated && activeScale && (selDraw.pts?.length ?? 0) >= 3
            ? polyAreaM2(selDraw.pts!.map(([x, y]) => [x, y]), activeScale.mPerU, measureAR) : null}
          perimeterM={selCircleM != null ? 2 * Math.PI * selCircleM
            : selDraw.kind === 'area' && (selDraw.pts?.length ?? 0) >= 3
            ? planMetres([...selDraw.pts!, selDraw.pts![0]].map(([x, y]) => [x, y])) : null}
          // …the ground box, measured through `planMetres` like every other plan distance, so the
          // sheet's scale AND its aspect ratio are honoured exactly once (lib/geo · bboxSizeM is
          // the map's twin of this)
          // a circle's box is its bounding square — the diameter each way, exactly as the Karte
          // states it (IncidentWorkspace · the map DrawEditor)
          boxM={selCircleM != null ? { widthM: 2 * selCircleM, heightM: 2 * selCircleM }
            : selDraw.kind === 'area' && calibrated && activeScale && (selDraw.pts?.length ?? 0) >= 3
            ? (() => {
                const xs = selDraw.pts!.map(([x]) => x), ys = selDraw.pts!.map(([, y]) => y)
                const [x0, x1] = [Math.min(...xs), Math.max(...xs)]
                const [y0, y1] = [Math.min(...ys), Math.max(...ys)]
                const widthM = planMetres([[x0, y0], [x1, y0]])
                const heightM = planMetres([[x0, y0], [x0, y1]])
                // planMetres answers null on an uncalibrated sheet; `calibrated` is already
                // checked above, so this only narrows the type
                return widthM == null || heightM == null ? null : { widthM, heightM }
              })()
            : null}
          // a style edit changes THIS ink only – the next one starts from INK_DEFAULTS again
          onColor={(c) => patchCommit(selDraw.id, { color: c })}
          onDashed={(d) => patchCommit(selDraw.id, { dashed: d })}
          // ⚠️ Live while typing, one step on blur — the same split the Lage got (useMapDrawing ·
          // patchDrawingLabelLive). Through `patchCommit` every keystroke was its own undo step and
          // its own audit event: eleven of each for the word «Sicherung».
          onLabel={(label) => {
            if (labelLive.current !== selDraw.id) { labelLive.current = selDraw.id; pushPast() }
            patch(selDraw.id, { label: label || undefined })
          }}
          onLabelCommit={(label) => {
            const live = labelLive.current === selDraw.id
            labelLive.current = null
            if (live) emit('board.edit', { id: selDraw.id, patch: { label: label || undefined }, planId: activeId })
            else patchCommit(selDraw.id, { label: label || undefined })
          }}
          onMarker={(m) => patchCommit(selDraw.id, { marker: m || undefined })}
          onArrow={(a) => patchCommit(selDraw.id, { arrow: a || undefined })}
          onEnding={(ending) => void changePlanEnding(ending)}
          onReverse={selDraw.kind === 'draw' ? reverseAnno : undefined}
          // a Wand is Grundriss, not a hose: no Typ, no Leitung Nr., no Trupp (types · role)
          onContent={selDraw.role ? undefined : (content) => patchCommit(selDraw.id, { content })}
          // the Leitung's Ø, as on the Karte (Lage ↔ Plan parity). The Wassertransport itself is
          // the Karte's: a sheet has no ground and no Höhenprofil — the relay only rides along.
          onHose={selDraw.role ? undefined : (hose) => patchCommit(selDraw.id, { hose })}
          onLineNo={selDraw.role ? undefined : (lineNo) => { patchCommit(selDraw.id, { lineNo }); onLineRenumber?.(selDraw.id, lineNo) }}
          // on the stack the line's storey is its tile: stepping it MOVES the line rather than
          // writing a badge (lib/whiteboard · movedToStorey)
          onFloorTag={stack ? (floorTag) => moveLineToStorey(selDraw.id, floorTag) : (floorTag) => patchCommit(selDraw.id, { floorTag })}
          onTrupp={onLinkLineTrupp && !selDraw.role ? (truppId) => onLinkLineTrupp(selDraw.id, truppId) : undefined}
          // a plain person on the Leitung (types · BoardAnno.person) – the one line edit on a sheet
          // that writes a Verlauf row, as it does on the Karte (lib/drawingEdit · personChange)
          onPerson={selDraw.kind === 'draw' && !selDraw.role ? (person) => {
            const change = personChange(selDraw.person, person)
            patchCommit(selDraw.id, { person }, { patch: wirePerson({ person }) })
            const [x, y, floor] = selDraw.pts?.[0] ?? []
            if (change) log('pen', fillTemplate(appConfig.copy.log.entityEdited, { name: lineLabel(selDraw), changes: change }), { annoId: selDraw.id, x, y, floor: floor ?? selDraw.floor })
          } : undefined}
          people={rosterNames}
          trupps={trupps.filter((t) => !truppOut(t)).map((t) => ({ id: t.id, name: t.name }))}
          usedLineNos={annos.filter((a) => a.kind === 'draw' && a.id !== selDraw.id && a.lineNo != null).map((a) => a.lineNo!)}
          truppOnLine={truppForLine(selDraw, trupps)?.name}
          truppOnLineOut={truppIsOut(truppForLine(selDraw, trupps))}
          onShowTrupp={onShowTrupp && truppForLine(selDraw, trupps) ? () => onShowTrupp(truppForLine(selDraw, trupps)!.id) : undefined}
          // Linie ↔ Wand on every sheet, flat plans too (owner 28.10.2026: Lage ↔ Plan parity) –
          // the Wand TOOL stays the Gebäude stack's
          onWand={selDraw.kind === 'draw' ? (wand) => setWallRole(selDraw, wand) : undefined}
          wandBlocked={wandBlockHint(wandBlock(selDraw, trupps, selDraw))}
          onShowDistance={(showDistance) => patchCommit(selDraw.id, { showDistance: showDistance || undefined })}
          // metres in, plan-width fraction out — the stepper only exists on a calibrated sheet
          onRadius={(radiusM) => {
            if (!activeScale) return
            const n = circleRadiusN(radiusM, activeScale.mPerU, measureAR)
            if (n != null) patchCommit(selDraw.id, { radiusN: Math.max(appConfig.drawing.circleMinRadiusN, Math.min(CIRCLE_MAX_N, n)) })
          }}
          onHatch={(hatch, fillOpacity) => patchCommit(selDraw.id, { hatch: hatch || undefined, fillOpacity })}
          attachmentLabels={Object.fromEntries((['start', 'end'] as const).flatMap((endpoint) => {
            const a = endpoint === 'start' ? selDraw.startAttachment : selDraw.endAttachment
            if (!a) return []
            const target = annos.find((x) => x.id === a.target.id)
            const label = target?.kind === 'draw' ? lineLabel(target) : target?.label ?? target?.text ?? appConfig.copy.drawingEditor.line
            return [[endpoint, label]]
          }))}
          onRouting={(endpoint, routing) => {
            const key = endpoint === 'start' ? 'startAttachment' : 'endAttachment'
            const a = selDraw[key]; if (a) patchCommit(selDraw.id, { [key]: { ...a, routing } })
          }}
          onDetach={detachPlanEndpoint}
          onFocusAttachment={(endpoint) => {
            const a = endpoint === 'start' ? selDraw.startAttachment : selDraw.endAttachment
            if (a) setSelId(a.target.id)
          }}
          // Verriegeln — the same control the Lage's line editor has, on the same field name
          // (types · BoardAnno.locked mirrors Drawing.locked). Locking DESELECTS, because a locked
          // shape can no longer be tapped: leaving its panel open would offer edits to something
          // that has just stopped accepting them. ⚠️ Not `readOnly` — that is the whole SURFACE
          // being locked for a viewer, and a viewer may not change this flag at all.
          locked={!!selDraw.locked}
          onToggleLock={readOnly ? undefined : () => {
            patchCommit(selDraw.id, { locked: selDraw.locked ? undefined : true })
            if (!selDraw.locked) setSelId(null)
          }}
          // «Zentrieren», as on the Karte (SHEETS.9): the board centred on the drawing, zoom kept
          onCenter={() => { const c = annoMiddle(selDraw); centerOnPoint(c.x, c.y, c.floor, scale) }}
          onDelete={() => void removeWithConnections(selDraw)}
          onClose={() => setSelId(null)}
        />
      )}

      {/* selected-shape editor — the SAME colour sheet as the Lage map (size + rotation
          live on the canvas handles). A read-only surface opens it read-only, like the Lage
          (MapDetailPanels): what the Form is, no control (RBAC audit 22.10.2026). */}
      {editorSlotFree && !readOnly && selShape && (
        <ShapeEditor
          key={selShape.id}
          entity={selShape}
          onColor={(c) => patchCommit(selShape.id, { color: c })}
          // ±25 % steps scale BOTH axes: sizeN is the width and the height is width × aspect
          onScale={(f) => patchCommit(selShape.id, { sizeN: Math.max(SHAPE_MIN_N, Math.min(SHAPE_MAX_N[selShape.shape ?? 'square'], (selShape.sizeN ?? SHAPE_DEFS[selShape.shape ?? 'square'].defaultSizeN) * f)) })}
          // A Rotation has one size and it is the RUN between its two ends; the loop's width
          // follows from it. Same rebuild as the Lage map, in plan-width fractions — the buttons
          // are the two ends' gesture in fixed steps (lib/shapes · rotationBox).
          onScaleLength={(f) => {
            const run = rotationRun(selShape.sizeN ?? SHAPE_DEFS.rotation.defaultSizeN, selShape.aspect)
            const box = rotationBox(Math.max(SHAPE_MIN_N, Math.min(rotN.maxN, run * f)), rotN.w)
            patchCommit(selShape.id, { sizeN: box.size, aspect: Math.round(box.aspect * 1000) / 1000 })
          }}
          onStop={(v) => patchCommit(selShape.id, { stop: v })}
          onCarrier={(v) => patchCommit(selShape.id, { carrier: v })}
          onReverse={() => patchCommit(selShape.id, { reverse: !selShape.reverse || undefined })}
          onStrokeW={(w) => patchCommit(selShape.id, { strokeW: w })}
          onFill={(fillOpacity, hatch) => patchCommit(selShape.id, { fillOpacity, hatch: hatch || undefined })}
          onCorners={(sharp) => patchCommit(selShape.id, { sharpCorners: sharp || undefined })}
          // locking DESELECTS (same as a locked Fläche): the ink goes click-through and the
          // LockChip becomes the only door back in
          onToggleLock={() => { patchCommit(selShape.id, { locked: !selShape.locked || undefined }); if (!selShape.locked) setSelId(null) }}
          locked={selShape.locked}
          onCenter={() => centerOnPoint(selShape.x ?? 0.5, selShape.y ?? 0.5, selShape.floor ?? 0, scale)}
          onDelete={() => void removeWithConnections(selShape)}
          onClose={() => setSelId(null)}
        />
      )}
      {editorSlotFree && readOnly && selShape && (
        <ShapeEditor key={selShape.id} readOnly entity={selShape}
          onCenter={() => centerOnPoint(selShape.x ?? 0.5, selShape.y ?? 0.5, selShape.floor ?? 0, scale)} onClose={() => setSelId(null)} />
      )}

      {copyFrom != null && stack && (
        <StoreyCopySheet from={copyFrom}
          storeys={allFloorsTTB.map((f) => ({ floor: f, name: storeyName(f), items: grundrissOf(annos, f, isGebaeudeSymbol) }))}
          onCopy={(targets) => copyStorey(copyFrom, targets)} onClose={() => setCopyFrom(null)} />
      )}

      {paletteOpen && sym.ready && (
        <Palette sym={sym} onPick={pickSymbol} onPickShape={pickShape}
          // PHONE: the draw tools, the Notiz and the Trupp are the sheet's first section there —
          // the same five the Karte's sheet carries (lib/toolFold), by the plan's own ids
          tools={planTools} onPickTool={(id) => armTool(id as BoardTool)}
          onClose={() => { setPaletteOpen(false); if (!pending && !pendingShape) setTool('pan') }} />
      )}

      {truppPick && (
        /* ⚠️ Modal → lib/overlays (focus trap + restore, scroll-lock, Esc, backdrop dismissal).
           The hand-rolled scrim it replaces had none of those, and the board's own Escape handler
           fired underneath it. The hand-rolled carve-out (docs/ui-conventions.md · Overlays) is for the NON-modal tool docks. */
        <Overlay open onClose={() => setTruppPick(null)} className="wb-trupp-pick ui-dialog" ariaLabel={appConfig.copy.whiteboard.selectTrupp}>
          <div className="wb-trupp-pick-head">{appConfig.copy.whiteboard.selectTrupp}
            <button type="button" className="ip-x" aria-label={appConfig.copy.closeDialog} onClick={() => setTruppPick(null)}><Icon id="close" /></button></div>
          {/* twin of the Lage picker (IncidentWorkspace): a Trupp already on THIS plan is
              greyed out, because picking it would move its chip rather than add one. One on
              the map, another plan or another building's Modul 1 stays selectable — that is a real move.
              ⚠️ …and one that is OUT is offered too (05.09.), for the reason the Lage's twin
              spells out: the crew at the vehicle is exactly the one whose place gets asked
              about. It says «Draussen» rather than being withheld. */}
          {trupps.map((t) => {
            const here = t.planId === sheetSlot(activeId) && annosAll.some((a) => a.id === t.annoId)
            return (
              <button
                key={t.id} className={`wb-trupp-opt${here ? ' placed' : ''}`} disabled={here}
                onClick={() => { placeTeamChip(truppPick.x, truppPick.y, truppPick.floor, t); setTruppPick(null) }}
              >
                <span className="wb-trupp-ring" style={{ color: truppColors?.[t.id] }} /><b>{t.name}</b>
                {/* «AS» — this crew is under Presslufatmer. Both lists mix Atemschutz-Trupps and
                    work squads, and the difference matters before the chip lands. Quiet blue: a
                    fact about the Trupp, never the board's amber/red (a clock running out). */}
                {isAtemschutzTrupp(t) && <span className="wb-trupp-as" title={appConfig.copy.atemschutz.kindAtemschutz}>{appConfig.copy.atemschutz.asMark}</span>}
                {here
                  ? <i>{appConfig.copy.whiteboard.truppPlacedHere}</i>
                  : truppOut(t) ? <i>{truppStateWord(t)}</i>
                  : (t.lineNo != null || t.lineNumber) ? <i>{fillTemplate(appConfig.copy.atemschutz.lineChip, { n: t.lineNo ?? t.lineNumber ?? '' })}</i> : null}
              </button>
            )
          })}
          <button className="wb-trupp-opt wb-trupp-generic" onClick={() => { placeTeamChip(truppPick.x, truppPick.y, truppPick.floor); setTruppPick(null) }}>
            <Icon id="plus" />{appConfig.copy.whiteboard.newTeam}
          </button>
        </Overlay>
      )}

      {/* Messen — the SAME panel the Lage map uses (bottom-centred); metrics come from the plan
          calibration (no elevation profile), and it nudges to calibrate until a scale is set. */}
      {tool === 'measure' && (
        <MeasurePanel
          mode={measMode}
          coords={measPath}
          profile={null}
          profileLoading={false}
          showProfile={false}
          metrics={{ lengthM: measLenM, areaM2: measAreaM2, perimeterM: measPerimM }}
          blocked={!calibrated}
          // blocked = no scale, which an editor never sees here: Messen is at «Massstab» then (usePlanMeasure)
          hint={appConfig.copy.whiteboard.scale.needsCalibrationViewer}
          // «Als Linie/Fläche übernehmen»: the measured nodes become a real Linie resp. Fläche on
          // this plan. Board coords are whole-board normalized, so each point is folded back into
          // its storey tile (the space every stored `pts` lives in) before addLine/addArea sees it.
          // Unreachable while the plan is uncalibrated — the panel then shows the hint, not the
          // readout, so neither adopt button is rendered.
          onAdopt={!readOnly && measPath.length >= (measMode === 'line' ? 2 : 3)
            ? () => {
                // a Linie keeps the storey under each node; a Fläche lives on ONE storey — its
                // first point's — exactly like the node tool, which pins every vertex of a ring
                // to the floor it was started on.
                const floorOf = (y: number) => (stack ? floorAt(y) : draftFloorRef.current)
                const ringFloor = floorOf(measPath[0][1])
                const pts: BoardPoint[] = measPath.map((n) => place(n, measMode === 'line' ? floorOf(n[1]) : ringFloor))
                setMeasPath(() => []) // the adopted path – the other mode's stays
                if (measMode === 'line') addLine(pts)
                else addArea(pts)
              }
            : undefined}
          // ⚠️ NOT offered on an automatically referenced sheet. `scaleAuto` means the metres come
          // from the Kartenverknüpfung, and the same rule the Plan sheet's Massstab follows holds here:
          // an automatic scale is a READING, never a shortcut into a second, competing manual
          // calibration. «Neu kalibrieren» under a plan that is already tied to the map read as
          // «this is not calibrated» — the opposite of the truth. The reading takes its place.
          onCalibrate={readOnly || scaleAuto ? undefined : () => setTool('scale')}
          calibrateLabel={appConfig.copy.whiteboard.scale.calibrate}
          recalibrateLabel={appConfig.copy.whiteboard.scale.recalibrate}
          /* …and it names the RIGHT source. Same discriminator as the Plan sheet's Massstab (factsScale): only a
             georef fit comes «aus der Kartenverknüpfung» — the Gebäude's scale comes from its
             Grundriss, and the panel used to tell the operator about a link the stack has not got. */
          scaleNote={scaleAuto
            ? georefFit || packMPerU ? appConfig.copy.whiteboard.scale.chipAutoHint : appConfig.copy.whiteboard.scale.chipAutoStackHint
            : undefined}
        />
      )}

      {/* Maßstab — metre-entry popover after the two reference taps: a clean −/+ stepper */}
      {calPrompt && (
        <PlanScalePrompt refMInput={refMInput} setRefMInput={setRefMInput} why={calPrompt.why} photo={!!active.photo}
          onCommit={commitCalibration} onClose={closeCalPrompt} />
      )}

      {/* The facts about a plan that no page of it states — WHICH object, at what scale, and how it
          sits on the map — in one row in the stage's quiet corner, and since sweep 28.10.2026 (#8)
          behind ONE chip: the Objekt (on the Gebäude: the building) with one lamp, the sheet
          behind it (PlanFactsSheet, see `factsShown`). Objekt and Maßstab were a bespoke glass
          chip in the top-left and a pill down here until 26.09.; then three pills, two of them
          lamps for one subject. */}
      {!georefArmed && nearbyBanner}
      {/* In the Wiedergabe the scrubber stands on this row: the object's chips give way, as on the
          Karte (MapControls · rowAllowed). What is a way OUT stays: the Tafel's pages, the armed
          «Karte verknüpfen» and the picker's «Zurück zum Gebäude». Nothing left ⇒ no row, because
          its presence alone lifts the message lane (15-mobile · --float-row). */}
      {(!replay || strip || (georefArmed && !isPhone) || pickerWayBack) && <div className={cx('wb-botleft', beside && 'wb-beside')} style={beside ? { '--chip-lane': `${(vp.w - fit.w - (stack ? STACK_LABEL_LANE : 0)) / 2}px` } as React.CSSProperties : undefined}>
      {/* ⚠️ While «Karte verknüpfen» is armed, this row carries the INSTRUMENT and nothing else.
          One mode, one indicator: the facts that were in this row are not what anyone is reading
          mid-pairing. They come straight back when the mode ends. On a phone the instrument is the
          bar instead (GeorefMode · GeorefModeBars), so this row simply stays empty of it. */}
      {georefArmed && !isPhone ? <GeorefInstrument mode={georef} /> : <>
      {/* the Tafel's pages: «which sheet», in the row where a plan says «which place» (owner).
          R1 (owner, 27.10.2026): the Objekt shares ONE glass with its Gebäude-Info, each half its
          own tap. Calibrating changes nothing here: its indicator is the Messen dock's «Massstab». */}
      {/* on the stack the building chip stands where the Objekt chip does (that one is dropped
          there), sharing the glass with its Gebäude-Info */}
      {strip}
      {!replay && <span className="wb-join">{objectChip}{stack && buildingChip}{buildingFloat}</span>}
      {pickerWayBack}
      {!replay && readingsChip}
      </>}
      </div>}

      {/* #3: persist a fresh calibration station-wide so plans measure out of the box next time */}
      {savePrompt && !readOnly && !active.photo && (
        <PlanScalePersist scale={savePrompt} activeId={activeId} onDone={() => setSavePrompt(null)} />
      )}

      {/* The Plan sheet (PlanFactsSheet) — in the Passung's dock, one row above the chip that
          opened it on a tablet, the slide-up sheet on a phone.
          ⚠️ Deliberately NOT the shared <Popover>. That one is modal-ish by construction: it
          portals, manages focus and dismisses on the first press anywhere outside — over a LIVE
          board that means the next tap on a symbol is eaten by the dismissal instead of
          selecting it. src/lib/overlays/Popover.tsx says exactly this in its own header: for
          surfaces that must stay live underneath, keep the hand-rolled dock. */}
      {factsOpen && (
        <GeorefDock label={factsTitle} onClose={closeFacts}>
          <PlanFactsSheet title={factsTitle} onClose={closeFacts} place={factsPlace} link={factsLink} scale={factsScale} />
        </GeorefDock>
      )}

      {georefTransferOpen && active && georefTransferTargets.length > 0 && (
        <GeorefTransfer
          source={active}
          targets={georefTransferTargets}
          onTransfer={transferGeoref}
          onClose={() => setGeorefTransferOpen(false)}
          onDone={() => { setGeorefTransferOpen(false); setQualityFor(null) }}
        />
      )}

      {/* the dashed seam, and nothing but it: the boundary the split created. It carries no
          label — the mode's instruction and the way out are the chip row's instrument on a
          tablet and a shell-level bar on a phone (this component is unmounted for the map half
          of every pair there). See GeorefMode · GeorefSplitSeam. */}
      {georefArmed && !isPhone && <GeorefSplitSeam />}
      {photoPickerSheet}
    </div>
  )
}
