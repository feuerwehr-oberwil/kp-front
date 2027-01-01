// The Plan surface: the lazy Whiteboard over the active plan document, with everything it reads
// from and writes back to the Einsatz (the tactical store's `board`, the plan histories, the
// Trupps, the Georeferenz). Split out of IncidentWorkspace (E1, 09.10.2026); mounted only while
// `mode === 'plans'` — which is why the plan STACKS live in the workspace, not here. The
// workspace's hooks come in as their own result objects (the store, the object's plans, the
// georeferenced fits, the map actions, the roster, the Trupp actions). The Tafel's photo pages
// (lib/tafelPhoto) get their board half here – the Tafel's sheet, its writer, the sheet switch –
// beside the Verlauf half the workspace hands in (`tafelPhotos`).

import { type ReactNode, type Dispatch, type RefObject, type SetStateAction, Suspense, useCallback, useState } from 'react'
import type { MapRef } from 'react-map-gl/maplibre'
import type { JSX } from 'react/jsx-runtime'
import { LoadingStatus } from '../components/ShellLoader'
import type { TafelPagesProps, TafelPhotoPort } from '../components/Whiteboard'
import { TAFEL_ID } from '../lib/boardForm'
import { stackSheet } from '../lib/buildingPackBinding'
import type { VehicleOverrides } from '../lib/useVehicleLayer'
import type { TruppFinderDoor } from '../components/WbControls'
import { appConfig } from '../config/appConfig'
import { gebaeudeDoc } from '../data/demoIncident'
import type { AtemschutzAlarmState } from '../lib/atemschutz'
import type { AuthUser } from '../lib/auth'
import type { IncidentMeta } from '../lib/incidents'
import { type RailLabels, type SymbolSurface, planSymbolScale } from '../lib/prefs'
import { sheetSlot } from '../lib/sheetHome'
import { type TruppTrail, planGhostTrails } from '../lib/truppTrails'
import type { useBuildingInfo } from '../lib/useBuildingInfo'
import type { useGeorefFits } from '../lib/useGeorefFits'
import type { useIsPhone } from '../lib/useIsPhone'
import { BUILDING_PICK_ID, type useObjectPlans } from '../lib/useObjectPlans'
import type { ObjectStore } from '../lib/useObjectStore'
import type { useSymbols } from '../lib/useSymbols'
import type { useTruppActions } from '../lib/useTruppActions'
import type { PlanScales } from '../lib/workspace'
import type { PlanScale } from '../lib/planScale'
import type { PlanDocument, BoardDoc, BuildingDoc, TimelineEvent, Entity, Trupp, CaptionMode } from '../types'
import type { MapSpot } from '../lib/useHouseStage'
import { Whiteboard } from './lazySurfaces'
import type { useGebaeudeActions } from './useGebaeudeActions'
import type { WorkspaceMode } from './types'
import type { useMapActions } from './useMapActions'
import type { usePlanStacks } from './usePlanStacks'
import type { BoardPresentation } from './usePresentation'
import type { useRosterRoles } from './useRosterRoles'
import { useLatest } from '../lib/useLatest'
import { useZielPick } from '../lib/zielPick'
import { useMapSuppressedCaptions } from '../lib/mapCaptions'
import { useBesideMap } from '../lib/pageWidth'

export interface PlansSurfaceProps {
  mode: WorkspaceMode
  /** the Karte, which stays behind the plan: the house rises from where it stands there */
  mapRef: RefObject<MapRef | null>
  /** the Karte's held vehicle facts (Fahrer, Herkunft) – the Plan's live-vehicle sheet reads them */
  vehicleOverrides: VehicleOverrides
  sym: ReturnType<typeof useSymbols>
  guarded: (surface: string, node: ReactNode, toMap?: boolean) => JSX.Element
  railLabels: RailLabels
  planDocs: PlanDocument[]
  tacticalLocked: boolean
  isPhone: ReturnType<typeof useIsPhone>
  journalOpen: boolean
  replayActive: boolean
  linkScoped: boolean
  activePlanId: string
  setActivePlanId: Dispatch<SetStateAction<string>>
  /** which object's plans these are, and how it was surfaced (lib/useObjectPlans) */
  objectPlans: ReturnType<typeof useObjectPlans>
  buildingInfo: ReturnType<typeof useBuildingInfo>
  incidentMeta: IncidentMeta
  setPickerOpen: Dispatch<SetStateAction<boolean>>
  symbolScale: Record<SymbolSurface, number>
  symbolCaptions: CaptionMode
  /** the «Messungen» chip and the persons' cell of the building's card (components/ReadingsChip,
   *  PersonsChip) for the plan's bottom-left row; null = none */
  readingsChip: ReactNode
  personsChip: ReactNode
  /** the georeferenced sheets and what they project (lib/useGeorefFits) */
  georefFits: ReturnType<typeof useGeorefFits>
  /** the Karte's gestures — a live vehicle dragged on a sheet, «Auf der Karte zeigen» (workspace/useMapActions) */
  mapActions: ReturnType<typeof useMapActions>
  replayBoard: BoardDoc | null
  replayBuilding: BuildingDoc | null
  /** the tactical store (lib/useObjectStore) */
  store: ObjectStore
  trails: TruppTrail[]
  deleteGhostTrail: (id: string) => Promise<void>
  armTrailDrop: (sourceId: string, on: boolean) => void
  building: BuildingDoc | null
  /** the Gebäude's storeys may still come up by themselves (lib/useStoreysComing) */
  storeysComing: boolean
  /** before a mark goes on the Gebäude, and may an open drawing still go there (lib/useShownStack) */
  keepStack: () => void
  stackOpen: () => boolean
  /** the Gebäude's own acts — pick, storeys, Drehung (workspace/useGebaeudeActions) */
  gebaeude: ReturnType<typeof useGebaeudeActions>
  logPlan: (icon: string, text: string, extra?: { kind?: TimelineEvent['kind']; annoId?: string; x?: number; y?: number; floor?: number; subjectId?: string }) => void
  /** the roster's names, ranks and hints for the symbol fields (workspace/useRosterRoles) */
  roster: ReturnType<typeof useRosterRoles>
  addRecent: (name: string) => void
  user: AuthUser | null
  emit: (op_type: string, payload?: Record<string, unknown>, opts?: { observed?: string }) => void
  /** the Plan's per-document undo stacks and the handles the Whiteboard reports up (workspace/usePlanStacks) */
  planStacks: ReturnType<typeof usePlanStacks>
  planFocus: { x: number; y: number; floor: number; annoId?: string; flash?: boolean; unfold?: boolean; scale?: number; span?: { w: number; h: number }; nonce: number } | null
  onPlanUnfolded: () => void
  /** the Präsentationsmodus on the Plan (workspace/usePresentation · board) */
  presentation?: BoardPresentation
  effTrupps: Trupp[]
  truppCounterNames: (exceptId?: string) => (string | undefined)[]
  teamNameTaken: (id: string, label: string) => boolean
  azAlarm: AtemschutzAlarmState
  truppActions: ReturnType<typeof useTruppActions>
  newTruppFromMarker: (markerId: string) => void
  /** «Im Atemschutz zeigen»: the board, landed on that Trupp's card */
  showTrupp: (truppId: string) => void
  planScale: PlanScales
  /** open ONE step on the global ↶ timeline over several writes (Whiteboard · historyGroup) */
  historyGroup: () => () => void
  /** …the plain one, whose parts keep their own steps (Whiteboard · undoGroup) */
  undoGroup: () => () => void
  /** a hand calibration, as one undo step (workspace/planCalibration) */
  calibratePlan: (planId: string, sc: PlanScale) => () => boolean
  /** the Tafel's pages (workspace/useTafelPages) — absent for a link session */
  tafel: TafelPagesProps | undefined
  /** the Verlauf half of the Tafel's photo pages (IncidentWorkspace) — absent for a link session */
  tafelPhotos: Pick<TafelPhotoPort, 'background' | 'take' | 'uploaded'> | undefined
  /** «Trupp finden» on the plan's Trupp dock, the Karte's finder (UX sweep M9) */
  truppFinder: TruppFinderDoor
}

export function PlansSurface({
  mode, mapRef, sym, guarded, railLabels, planDocs, tacticalLocked, isPhone, journalOpen, replayActive,
  linkScoped, activePlanId, setActivePlanId, objectPlans, buildingInfo, incidentMeta,
  setPickerOpen, symbolScale, symbolCaptions, readingsChip, personsChip, georefFits, mapActions,
  replayBoard, replayBuilding, store, trails, deleteGhostTrail, armTrailDrop, building, storeysComing, keepStack, stackOpen, gebaeude, logPlan,
  roster, addRecent, user, emit, planStacks, planFocus, onPlanUnfolded, effTrupps, truppCounterNames, teamNameTaken,
  azAlarm, truppActions, newTruppFromMarker, showTrupp, planScale, calibratePlan, historyGroup, undoGroup, tafel, tafelPhotos, truppFinder, presentation,
  vehicleOverrides,
}: PlansSurfaceProps) {
  // which surface this one was opened from
  const [shown, setShown] = useState<{ mode: WorkspaceMode; from: WorkspaceMode | null }>({ mode, from: null })
  if (shown.mode !== mode) setShown({ mode, from: shown.mode })
  const mapSpot = useCallback<MapSpot>((at) => {
    const map = mapRef.current?.getMap()
    if (!map) return null
    const box = map.getContainer().getBoundingClientRect(), p = map.project(at)
    return [box.left + p.x, box.top + p.y]
  }, [mapRef])
  // beside the Karte the Verlauf stands on the Karte's side
  const besideKarte = useBesideMap()
  const { activeObjectName, activeObjectAddress, activeObjectNearby } = objectPlans
  // the captions the Karte's label pass hid – its twins here hide the same ones (lib/mapCaptions)
  const mapSuppressedCaptions = useMapSuppressedCaptions()
  const { otherName, activeLinkedPlan, floorPack, sheetFloors, planLive, planPhotos } = georefFits
  const { moveLiveOnSheet } = mapActions
  const { board, setBoard } = store
  // the sheet as this render has it open: a write that ends after another building came up still
  // goes to THIS one (lib/sheetHome · writeOpenSheet)
  const sheet = { planId: activePlanId, shown: objectPlans.shownBuilding, annos: board[activePlanId] ?? [] }
  const openId = activePlanId === gebaeudeDoc.id && building ? stackSheet(building) : activePlanId
  const openNow = useLatest(openId)
  const zielPick = useZielPick() === 'picking'
  const { rosterNames, rosterRank, linkRosterFields, personStatus, rosterFieldHints } = roster
  const {
    updateTrupp, askTruppEntry, adoptTruppMarker, releaseTruppMarker, linkTruppLine, unlinkLine,
    linkLineToAttachedTrupp, unlinkLineFromDetachedTrupp, syncLineNoToTrupp,
  } = truppActions
  return (
    <>
      {/* like the map: mounted once the pack has loaded OR failed for good (empty glyph table) */}
      {mode === 'plans' && (sym.ready || sym.error) && guarded('board', (
        /* the chunk is prefetched on idle (loadWhiteboard); on the rare cold switch the fallback is
           the paper frame with the shared loading state */
        <Suspense fallback={<div className="whiteboard"><div className="workspace-loading"><LoadingStatus size="surface">{appConfig.copy.loading}</LoadingStatus></div></div>}><Whiteboard
          railLabels={railLabels}
          verlaufBeside={journalOpen && !besideKarte}
          planHead
          mapSpot={shown.from === 'map' ? mapSpot : undefined}
          plans={planDocs}
          // on desktop the Verlauf drawer docks beside the plan's tool rail (same as the
          // map), so the rail + its zoom/fit footer stay live. Only a phone still parks
          // the plan read-only while Verlauf is open (there it's a full-width bottom sheet).
          // …and while the Trupp form's Ziel is picked on it (lib/zielPick): a tap answers, nothing moves
          readOnly={tacticalLocked || (isPhone && journalOpen) || zielPick}
          locked={tacticalLocked}
          // …but a locked plan still offers the tool that changes nothing (Auswahl; the plan
          // lost Messen 29.08.). Not during replay (the scrubber owns the bottom band) and not
          // behind the phone's Verlauf sheet, which parks the plan entirely.
          slimTools={!replayActive && !(isPhone && journalOpen)}
          // Einsatz-Link session: the Plan sheet's Karte and Massstab (behind the Objekt chip) are the
          // ORIGIN's instruments — an outside viewer can set nothing, so no doors to settings.
          linkViewer={linkScoped}
          activeId={activePlanId}
          // which object's plans these are — named on the Plan surface itself (it decides what
          // the rail lists). A link session is bound to one object, so it gets no switch.
          // Another building's sheet names that one, and says nothing else about the one at the address.
          objectName={otherName ?? activeObjectName}
          objectAddress={otherName ? null : activeObjectAddress}
          buildingInfo={otherName ? null : buildingInfo}
          readingsChip={readingsChip}
          personsChip={personsChip}
          // only the AUTO-surfaced object can be «merely nearby»; a manual pick is the operator's
          objectNearby={otherName ? null : activeObjectNearby}
          incidentId={incidentMeta.id}
          incidentAddress={incidentMeta.address}
          // the Einsatzort on the Gebäude picker — only a REAL coordinate (0/0 is Divera's «none»)
          incidentPos={incidentMeta.lng != null && incidentMeta.lat != null && (incidentMeta.lng !== 0 || incidentMeta.lat !== 0) ? [incidentMeta.lng, incidentMeta.lat] : null}
          // a locked session gets no picker (viewer, el, Führungsansicht, link, replay – RBAC
          // audit V5): the pick is `pickedObjectId` in the shared blob, and a viewer's or the el's
          // switch held on this device only, until the next hydrate. The chip stays a read-out.
          onObjectSwitch={tacticalLocked ? undefined : () => setPickerOpen(true)}
          // A georeferenced Modul has the Karte's real scale, so its tactical symbols follow the
          // Karte setting too. Standalone sheets keep the independent Modul preference.
          symMul={planSymbolScale(symbolScale, !!activeLinkedPlan)}
          captionMode={symbolCaptions}
          mapSuppressedCaptions={mapSuppressedCaptions}
          // …and the half of the Karte that is NOT a record: the live feed, drawn on the paper
          // and editable only in the one way it is on the Karte — a dropped Fahrzeug is «hier
          // ist es wirklich». Everything else the Karte holds arrives in `annos` as an object.
          live={planLive}
          liveFacts={(id) => ({ driver: vehicleOverrides[id]?.fahrer, origin: vehicleOverrides[id]?.herkunft })}
          photos={planPhotos}
          onPlanLiveMove={tacticalLocked ? undefined : moveLiveOnSheet}
          /* ⚠️ REPLAY shows the recorded sheet and nothing else. `replayBoard` is the anno list as
             it was written down, so a plan-drawn object appears exactly as it was — but a Karte
             object standing beside it does NOT, because its place on this paper is derived and
             the derivation would use TODAY's fit on yesterday's record. Absent is the honest
             answer until replay carries the projection it was recorded with (phase 4). */
          annos={replayActive ? replayBoard?.[activePlanId] ?? [] : sheet.annos}
          /* ⚠️ Not during replay: a ghost trail is today's record of a removal, and the replayed
             sheet is what was on the screen at the recorded moment (lib/replay stays VIEW-based). */
          ghostTrails={replayActive ? [] : planGhostTrails(trails, activePlanId, objectPlans.shownBuilding)}
          // a scrub moves chips on and off storeys: never a reason to unfold one (Whiteboard · F4)
          replay={replayActive}
          onGhostTrail={tacticalLocked ? undefined : (id) => void deleteGhostTrail(id)}
          // «Marker und Spur löschen» on a chip: arm the ghosting to write it already deleted
          onTrailDrop={tacticalLocked ? undefined : armTrailDrop}
          onChange={(next, opts) => {
            if (tacticalLocked) return
            if (activePlanId === gebaeudeDoc.id) keepStack()
            store.writeSheet({ ...sheet, replaced: openNow.current !== openId }, next, opts)
          }}
          sheetOpen={() => activePlanId !== gebaeudeDoc.id || stackOpen()}
          sheetNow={replayActive ? undefined : () => store.sheetNow(sheet)}
          building={replayActive ? replayBuilding : building}
          storeysComing={storeysComing}
          floorPack={floorPack}
          sheetFloors={sheetFloors}
          // ⚠️ Every writer below that changes the shared blob is wired WITH the lock (RBAC audit
          // 22.10.2026, hardening): the Whiteboard already withholds the doors on a locked plan, but
          // a writer that cannot be reached is the second wall, not the first one's replacement.
          // the Gebäude's own acts — pick, storeys, Drehung (workspace/useGebaeudeActions)
          onSelectBuilding={gebaeude.selectBuilding}
          // the two faces of the ONE «Gebäude» rail tile. Both plan ids stay real documents —
          // this only moves the active one, which is what makes the merged tile navigable at all
          // (railPlanTiles reads activePlanId to decide which face the tile wears).
          onBuildingFace={(face) => setActivePlanId(face === 'pick' ? BUILDING_PICK_ID : gebaeudeDoc.id)}
          onReorient={tacticalLocked ? undefined : gebaeude.reorient}
          onAddFloor={gebaeude.addFloor}
          onRemoveFloor={gebaeude.removeFloor}
          sym={sym}
          rosterNames={rosterNames}
          rosterRank={rosterRank}
          onRosterFields={tacticalLocked ? undefined : linkRosterFields}
          // the same two roster read-outs the Lage's symbol panel has shown all along: who that
          // name already is ON the dropdown entry, and the contradiction a filled field carries
          // UNDER it. A plan symbol is not an Entity, so the hint call is fed its parts.
          personStatus={personStatus}
          fieldHints={(symbol, label, fields) => rosterFieldHints({ kind: 'symbol', symbol, label, fields } as Entity)}
          // Symbol→Mittel on the plan, with the Lage's exact gate and the shared count: a TLF
          // placed on Modul 1 books onto the Material sheet like one placed on the Karte
          onRecent={addRecent}
          log={logPlan}
          authorName={user?.display_name}
          emit={emit}
          historyRef={planStacks.planHist}
          hist={planStacks.planHistory}
          setHist={planStacks.setPlanHistory}
          onCheckpoint={planStacks.rememberPlanStep}
          onStepEnd={planStacks.endPlanStep}
          onStepLabel={planStacks.onPlanStepLabel}
          views={planStacks.planViews}
          measures={planStacks.planMeasures}
          fitRef={planStacks.planFit}
          keysRef={planStacks.planKeys}
          focus={planFocus}
          onUnfolded={onPlanUnfolded}
          presentation={presentation}
          trupps={effTrupps}
          truppColors={truppActions.truppColors()}
          // the Karte's markers, the other plans' chips, the ghost trails and every Trupp ever
          // registered (its `trupps` prop leaves the removed ones out), for the one Trupp counter
          placedTeamNames={() => truppCounterNames()}
          teamNameTaken={teamNameTaken}
          truppSeverities={azAlarm.severities}
          // the plan's Trupp tool placed a chip FOR a Trupp — same ask as every other placement:
          // the picture now says the crew is there, so «einrücken?» belongs here (askTruppEntry)
          onLinkTrupp={tacticalLocked ? undefined : (annoId, truppId) => { updateTrupp(truppId, { annoId, planId: sheetSlot(activePlanId) }); void askTruppEntry(truppId) }}
          // …and the chip's half of the join, joined from the picture rather than from the card —
          // the identical wiring the map marker's menu gets, through the identical action, so the
          // takeover confirm and the «einrücken?» ask exist exactly once for both surfaces
          onTeamTrupp={tacticalLocked ? undefined : (annoId, truppId) => {
            if (truppId) void adoptTruppMarker(truppId, annoId)
            else releaseTruppMarker(annoId)
          }}
          onTeamNewTrupp={tacticalLocked ? undefined : newTruppFromMarker}
          onLinkLineTrupp={tacticalLocked ? undefined : (annoId, truppId) => (truppId ? linkTruppLine(truppId, annoId) : unlinkLine(annoId))}
          // a Leitung end snapped onto a Trupp's chip IS the Leitung pick (15.09.) — the same
          // call the Karte makes from its own magnet (lib/useMapDrawing · onLineAttached)
          onLineAttached={tacticalLocked ? undefined : (annoId, attachment) => { linkLineToAttachedTrupp(annoId, attachment) }}
          historyGroup={historyGroup}
          undoGroup={undoGroup}
          onLineDetached={tacticalLocked ? undefined : (annoId, previous) => { unlinkLineFromDetachedTrupp(annoId, previous) }}
          onLineRenumber={tacticalLocked ? undefined : syncLineNoToTrupp}
          // the plan chip's twin of the map marker's jump — it points at the card too
          onShowTrupp={showTrupp}
          tafel={tafel}
          // a photo page's sheet writes the Tafel's own pages from here, on the live sheet and with
          // the lock (the second wall, as `onChange`); during replay it reads the recorded Tafel
          tafelPhotos={tafelPhotos && {
            ...tafelPhotos,
            sheet: (replayActive ? replayBoard : board)?.[TAFEL_ID] ?? [],
            sheetNow: () => store.liveViews().board[TAFEL_ID] ?? [],
            write: (fn) => { if (!tacticalLocked) setBoard((b) => ({ ...b, [TAFEL_ID]: fn(b[TAFEL_ID] ?? []) })) },
            open: setActivePlanId,
          }}
          truppFinder={truppFinder}
          planScale={planScale}
          onCalibrate={tacticalLocked ? undefined : calibratePlan}
        /></Suspense>
      ))}
    </>
  )
}
