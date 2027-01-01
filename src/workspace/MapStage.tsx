// The Karte itself: the MapView with the tactical picture (or the reconstructed past during a
// replay), the live vehicles and crew, the reference layers and the linked plans' rasters — or
// the boot placeholder while the symbol pack loads. Split out of IncidentWorkspace (E1,
// 09.10.2026); every writer it calls is the workspace's. The workspace's hooks come in as their
// own result objects (the selection, the store, the drawing surface, the map actions, the Trupp
// and team-marker actions), so a new action is one edit in the hook and one here.
// The Karte stays mounted under every surface (its MapLibre instance, sources and camera survive a
// switch) but renders only while it can be seen – see `FreezableMapView`.

import type { KarteWeather } from './useKarteWeather'
import type { useMapActions } from './useMapActions'
import { memo, useMemo, type ComponentProps, type ReactNode, type RefObject, type Dispatch, type SetStateAction } from 'react'
import type { MapRef } from 'react-map-gl/maplibre'
import type { JSX } from 'react/jsx-runtime'
import { MapView } from '../components/MapView'
import { chromeKey } from '../components/useLabelPass'
import { Splash } from '../components/Splash'
import { appConfig } from '../config/appConfig'
import type { AtemschutzAlarmState } from '../lib/atemschutz'
import { useGeorefMode } from '../lib/georefMode'
import type { SymbolSurface } from '../lib/prefs'
import { SHAPE_TWO_POINT } from '../lib/shapes'
import { type TruppTrail, mapGhostTrails } from '../lib/truppTrails'
import { undoToast } from '../lib/ui'
import { sameProps, useSteadyProps } from '../lib/steadyProps'
import { useChangeTick } from '../lib/useChangeTick'
import { useMapKeyboardBackstop } from '../lib/mapKeyboard'
import { setMapSuppressedCaptions } from '../lib/mapCaptions'
import { clearLiveGeometry, liveGeometry, patchDoc, showLiveGeometry } from '../lib/liveGeometry'
import { magnetLayerPoints } from '../lib/layerPoints'
import { layerDataSnapshot } from '../lib/layerData'
import { isHose } from '../lib/followLine'
import { usePruneSelection } from '../lib/pruneSelection'
import { answerZielPick, nearestZielPoint, useZielPick, zielPicking } from '../lib/zielPick'
import { recordKey } from '../lib/undoKeys'
import type { useCoordPicker } from '../lib/useCoordPicker'
import type { useMapDrawing } from '../lib/useMapDrawing'
import type { useMeasure } from '../lib/useMeasure'
import type { ObjectStore } from '../lib/useObjectStore'
import type { useSymbols } from '../lib/useSymbols'
import type { useTacticalSelection } from '../lib/useTacticalSelection'
import type { useTeamMarkerActions } from '../lib/useTeamMarkerActions'
import type { useTruppActions } from '../lib/useTruppActions'
import type { VehiclePosition } from '../lib/useVehicleLayer'
import type { Entity, LayerDef, Incident, LngLat, MapCamera, Trupp, PreparedMapOverlay, LayerId, Drawing, CaptionMode } from '../types'
import type { LiveValue } from '../lib/liveValue'

/** the follow has no group */
const NONE: string[] = []
const NOOP = () => {}

type MapViewProps = ComponentProps<typeof MapView>
/** MapView's function props that it calls WHILE RENDERING – they keep their identity (lib/steadyProps) */
const RENDER_FNS: (keyof MapViewProps)[] = ['isVisible']

/**
 * The MapView, rendering only for a prop that changed – and not at all while `frozen`.
 *
 * ⚠️ Not for every workspace commit (KP phone, 29.11.2026: another device's Meldung on the Karte
 * rendered 258 components in 31–35 ms script at ÷4 – the whole map, its 53 layers and every
 * marker – where the Checkliste took 50 in 17 ms). The workspace writes ~45 fresh closures per
 * render, so its handlers go through steady wrappers (lib/steadyProps · useSteadyProps) and the
 * memo compares the rest by identity (`sameProps`). A handler that comes or goes (the locked
 * Lage's `undefined`) still renders it: what exists decides what the map offers.
 *
 * Off the Karte the map is covered (the Atemschutz, Anwesenheit and Checkliste veil, the Mittel and
 * Rapport backdrops, the Plan's `visibility: hidden`, the phone's rule for every surface), so it
 * skips every render there – label pass, markers, projections (the commit that freezes it still
 * renders, see the comparator). The first render with `frozen` false takes the latest props in the
 * SAME commit that shows the map, so a jump paints the current scene. Its own state, its effects on
 * it (first fit, the settle for the opening cover, the coarse GPS fix) and the `mapRef` instance stay
 * live while frozen, and the handlers stay current. It is not frozen where its output is used:
 * behind a plan with twins of its objects, whose captions follow its label pass.
 */
const StillMapView = memo(
  function StillMapView({ frozen: _frozen, ...props }: MapViewProps & { frozen: boolean }) {
    return <MapView {...props} />
  },
  // Skipped: a commit that keeps it frozen and its cover unchanged, and a live commit that changed
  // no prop. Rendered: the commit that freezes it or covers it (`offScreen`), so the map learns it
  // went off screen and ends what hung on it – a node hold's delete would fire on a timer into a
  // hidden map otherwise (UX sweep 29.11.2026 #10, MapView · vertexPress) – and the one that thaws it.
  (prev, next) => (prev.frozen && next.frozen && prev.offScreen === next.offScreen)
    || (!prev.frozen && !next.frozen && sameProps(prev, next)),
)
function FreezableMapView(props: MapViewProps & { frozen: boolean }) {
  const steady = useSteadyProps(props, RENDER_FNS)
  const { frozen, ref } = props
  // What the map used to get from rendering with every workspace commit, kept without it: the
  // label pass walls its labels off the floating chrome, read when the map renders, and the chrome
  // moves with the workspace (useLabelPass · chromeKey) – also while the map was frozen, which a
  // return to the Karte compares; and the map's keys reopen after a focused field went away
  // (lib/mapKeyboard).
  const renderTick = useChangeTick(chromeKey, !frozen)
  useMapKeyboardBackstop(() => (ref && typeof ref === 'object' ? ref.current?.getMap() : null))
  return <StillMapView {...steady} renderTick={renderTick} />
}

export interface MapStageProps {
  sym: ReturnType<typeof useSymbols>
  guarded: (surface: string, node: ReactNode, toMap?: boolean) => JSX.Element
  mapRef: RefObject<MapRef | null>
  mapEntities: Entity[]
  drawings: Drawing[]
  tacticalLocked: boolean
  mapLayers: LayerDef[]
  isVisible: (id: LayerId) => boolean
  mapOverlays: PreparedMapOverlay[]
  hydrantEdge: boolean
  georefPlanRasters: { id: string; url: string; opacity: number; coordinates: [[number, number], [number, number], [number, number], [number, number]] }[]
  /** the «Niederschlag (Radar)» layer while it is on (workspace/useKarteWeather · mapRadar) */
  weatherRadar: KarteWeather['mapRadar']
  symbolScale: Record<SymbolSurface, number>
  symbolCaptions: CaptionMode
  incidentView: Incident
  initialFitPoints: LngLat[] | undefined
  locateReq: number
  /** where the Karte looks (IncidentWorkspace · camera): MapView writes it on every move end */
  camera: LiveValue<MapCamera>
  onBasemapUnavailable: () => void
  onMapDrawn: () => void
  onMapSettled: () => void
  /** this Einsatz opened under the cover (IncidentWorkspace · openCover) */
  underCover?: boolean
  /** the tool, the place gesture and the selection (lib/useTacticalSelection) */
  selection: ReturnType<typeof useTacticalSelection>
  /** the tactical store (lib/useObjectStore) */
  store: ObjectStore
  /** the Karte's drawing surface — draft, style, Drawing CRUD (lib/useMapDrawing) */
  mapDrawing: ReturnType<typeof useMapDrawing>
  /** the Karte's gestures and commands (workspace/useMapActions) */
  mapActions: ReturnType<typeof useMapActions>
  truppActions: ReturnType<typeof useTruppActions>
  teamMarkers: ReturnType<typeof useTeamMarkerActions>
  patchEntity: (id: string, patch: Partial<Entity>) => void
  editNoteId: string | null
  setEditNoteId: Dispatch<SetStateAction<string | null>>
  noteTextLive: (id: string, v: string) => void
  noteTextCommit: (id: string, v: string) => void
  setNotePanelId: Dispatch<SetStateAction<string | null>>
  effTrupps: Trupp[]
  azAlarm: AtemschutzAlarmState
  /** «Im Atemschutz zeigen»: the board, landed on that Trupp's card */
  showTrupp: (truppId: string) => void
  newTruppFromMarker: (markerId: string) => void
  removeTeamWithTrail: (id: string) => Promise<void>
  trails: TruppTrail[]
  deleteGhostTrail: (id: string) => Promise<void>
  measure: ReturnType<typeof useMeasure>
  coord: ReturnType<typeof useCoordPicker>
  rotStart: LngLat | null
  flashDrawingId: string | null
  setDrawTap: Dispatch<SetStateAction<{ id: string; x: number; y: number } | null>>
  /** a hand places a live vehicle (useMapActions · placeVehicle) */
  placeVehicle: (id: string, pos: VehiclePosition) => void
  /** the Karte is on screen, alone or beside a page (lib/splitView) – else the map is frozen
   *  (FreezableMapView) */
  mapShown: boolean
  /** the plan on screen shows the Karte's objects as twins, whose captions the map's label pass
   *  decides (lib/mapCaptions) – the map stays live behind it */
  planTwins: boolean
}

export function MapStage({
  sym, guarded, mapRef, mapEntities, drawings, tacticalLocked, mapLayers, isVisible, mapOverlays, hydrantEdge,
  georefPlanRasters, weatherRadar, symbolScale, symbolCaptions, incidentView,
  initialFitPoints, locateReq, camera, onBasemapUnavailable, onMapDrawn, onMapSettled, underCover, selection, store, mapDrawing,
  mapActions, truppActions, teamMarkers, patchEntity, editNoteId, setEditNoteId, noteTextLive,
  noteTextCommit, setNotePanelId, effTrupps, azAlarm, showTrupp, newTruppFromMarker, removeTeamWithTrail,
  trails, deleteGhostTrail, measure, coord, rotStart, flashDrawingId, setDrawTap, placeVehicle, mapShown, planTwins,
}: MapStageProps) {
  const {
    tool, pendingShape, selectedId, setSelectedId, selectedDrawingId, setSelectedDrawingId, followedLineId, setFollowedLineId,
    selectedDrawIds, setSelectedDrawIds, selectedEntityIds, setSelectedEntityIds,
  } = selection
  const { doc, commit, setDocRaw, beginDrag, endDrag } = store
  // the Trupp form's Ziel is being picked here (lib/zielPick): a symbol tap answers, nothing moves
  const zielPick = useZielPick() === 'picking'

  // The canvas routes a tap inside a drawing to onSelectDrawing, even on a hydrant.
  // Both canvas callbacks resolve the reference point before the enclosing drawing.
  function pickCanvasZiel(tap?: { x: number; y: number }, drawingId?: string) {
    const map = mapRef.current
    if (map && tap) {
      const layers = magnetLayerPoints(mapLayers, isVisible, layerDataSnapshot(), sym.byName)
      const point = nearestZielPoint(tap, layers, (coord) => map.project(coord))
      if (point) { answerZielPick(point); return }
    }
    const drawing = drawingId && drawings.find((d) => d.id === drawingId)
    if (drawing && drawing.label?.trim()) answerZielPick(drawing)
  }
  // an undo or another device removed the lit Leitung: the follow goes with it
  usePruneSelection({ objects: drawings, one: followedLineId, setOne: setFollowedLineId, many: NONE, setMany: NOOP })
  /** select this drawing alone, which opens its editor; null = nothing selected */
  const editDrawing = (id: string | null) => {
    if (id && zielPicking()) { pickCanvasZiel(undefined, id); return }
    setSelectedDrawingId(id); setSelectedDrawIds([]); setSelectedEntityIds([]); setSelectedId(null)
  }
  // seen on its own surface, and over the Plan while «Karte verknüpfen» splits the screen or
  // «Deckung prüfen» lays the plan on it (09-whiteboard.css) – both run with a georef plan set;
  // and needed behind a plan whose twins hide the captions the map hides
  const georefPlan = useGeorefMode().planId
  const live = mapShown || !!georefPlan || planTwins
  const {
    draft, setDraft, areaMode, lineNodes, setDraftPointAttachment, draftStartAttachment, freehandKind, onFreehand, createCircle,
    drawColor, drawWidth, drawDashed, selectedDrawing, patchDrawingById, editDrawingCoords,
    editDrawingRadius, insertDrawingVertex, deleteDrawingVertex, setDrawingAttachment, moveLabel,
  } = mapDrawing
  const {
    finishSelection, onMapClick, onMarquee, transformGroup, startEntityMove, streamEntityMove,
    finishEntityMove, deleteEntity, undockTeam, duplicateSelection,
  } = mapActions
  const { adoptTruppMarker, releaseTruppMarker, linkTruppLine, unlinkTruppLine } = truppActions
  const { markTeamPosition, renameTeam, clearTeamTrail } = teamMarkers
  // one array per `trails`, not per render – the map renders for a changed prop (FreezableMapView)
  const ghostTrails = useMemo(() => mapGhostTrails(trails), [trails])
  return (
    <>
      {/* the map mounts once the pack has loaded OR failed for good — with an empty glyph table a
          symbol renders as its empty chip, which beats a splash that never ends (02.09.) */}
      {(sym.ready || sym.error) ? guarded('map', (
        <FreezableMapView
          frozen={!live}
          offScreen={!mapShown && !georefPlan}
          ref={mapRef}
          entities={mapEntities}
          readOnly={tacticalLocked}
          layers={mapLayers}
          byName={sym.byName}
          symMul={symbolScale.map}
          captionMode={symbolCaptions}
          onCaptionSuppressionChange={setMapSuppressedCaptions}
          initialCenter={incidentView.center}
          showOrigin={incidentView.located}
          fitPoints={initialFitPoints}
          underCover={underCover}
          locateNonce={locateReq}
          editNoteId={editNoteId}
          onNoteText={noteTextLive}
          onNoteCommit={noteTextCommit}
          onNoteEdit={tacticalLocked ? undefined : (id) => { setSelectedId(id); setSelectedDrawingId(null); setEditNoteId(id) }}
          // the ⚙ stays on a locked surface — it opens the note READ-ONLY (a long note is
          // truncated on the map, and reading it is not editing it)
          onNotePanel={(id) => {
            if (zielPick || tool === 'measure') return // the tap already landed as a measuring point (onSelect)
            setNotePanelId(id)
          }}
          trupps={effTrupps}
          truppSeverities={azAlarm.severities}
          // …and it LANDS on the card: the board can be a wall of Trupps, so «Im Atemschutz
          // zeigen» points at the one that was tapped (same gesture as the alarm row's «Zum
          // Trupp»). Without the focus the jump answered «which one is this?» with a list.
          onShowTrupp={showTrupp}
          // the marker's half of the Trupp join — the same action the Atemschutz card's picker
          // calls, so the takeover confirm and the «einrücken?» ask exist exactly once
          onTeamTrupp={tacticalLocked ? undefined : (entityId, truppId) => {
            if (truppId) void adoptTruppMarker(truppId, entityId)
            else releaseTruppMarker(entityId)
          }}
          onTeamNewTrupp={tacticalLocked ? undefined : newTruppFromMarker}
          onTeamMark={tacticalLocked ? undefined : markTeamPosition}
          onTeamRename={tacticalLocked ? undefined : renameTeam}
          onTeamClearTrail={tacticalLocked ? undefined : clearTeamTrail}
          onTeamRemoveWithTrail={tacticalLocked ? undefined : (id) => void removeTeamWithTrail(id)}
          // the searched areas removed Trupp markers left behind (lib/truppTrails); without the
          // writer the label is a read-out (MapMarkers)
          ghostTrails={ghostTrails}
          onGhostTrail={tacticalLocked ? undefined : (id) => void deleteGhostTrail(id)}
          // «Lösen» on a joined Trupp marker: it lets go of the Leitung on BOTH sides (anchor +
          // the Trupp's own number), which is a Trupp-record write and therefore outside the
          // Karte's document undo — so it quits with the confirm-with-undo toast one-shot ops
          // use here, and re-linking is the exact inverse call.
          onTeamUnlink={tacticalLocked ? undefined : (entityId, lineId) => {
            const marker = doc.entities.find((e) => e.id === entityId)
            const truppId = marker?.truppId
            if (!truppId) return
            // …and the hose lets go of the marker with it (useTruppActions · unlinkTruppLine)
            unlinkTruppLine(truppId)
            // …and the marker steps away from the end it just left (15.09., «places it away»), so
            // the two do not keep standing on one pixel looking joined. The hose end stays put.
            const map = mapRef.current
            if (map && marker?.coord) {
              const p = map.project(marker.coord)
              const c = map.unproject([p.x + 36, p.y + 36])
              patchEntity(entityId, { coord: [c.lng, c.lat] })
            }
            undoToast(appConfig.copy.atemschutz.lineUnlinkedToast, () => { linkTruppLine(truppId, lineId) },
              [recordKey('trupps', truppId), recordKey('objects', lineId), recordKey('objects', entityId)])
          }}
          // the pill's «Lösen» for the OTHER bond (15.09.): a docked marker lets go of its symbol
          // without the detail sheet – dragging cannot part them any more, it moves both. The
          // same path as the Trupp panel's «Lösen»: its row and its «Rückgängig» toast
          onTeamUndock={tacticalLocked ? undefined : undockTeam}
          preparedOverlays={mapOverlays}
          hydrantEdge={hydrantEdge}
          onSelectionDone={finishSelection}
          // the linked sheets themselves, as a raster backdrop under the ink — a picture of the
          // paper, not an object on it, which is why THIS one is not a projection of anything
          georefPlanRasters={georefPlanRasters}
          weatherRadar={weatherRadar}
          isVisible={isVisible}
          selectedId={selectedId}
          // Messen: a tap on a symbol is a measuring point FROM ITS CENTRE, never a selection —
          // opening the detail panel mid-measurement read as the tool cancelling itself
          // (Feldtest 09.09.). Drawings need no branch: `placing` already routes their taps to
          // the plain map click, which appends the tapped point.
          onSelect={(e) => {
            // Named markers (including vehicles and notes) and pack symbols can all name a Ziel.
            if (zielPicking()) { if (e.label?.trim() || e.symbol) answerZielPick(e); return }
            if (tool === 'measure') { measure.setPath((d) => [...d, e.coord as LngLat]); return }
            setSelectedId(e.id); setSelectedDrawingId(null); setSelectedDrawIds([]); setSelectedEntityIds([])
          }}
          onMapClick={(at) => {
            if (!zielPicking()) { onMapClick(at); return }
            pickCanvasZiel(mapRef.current?.project(at))
          }}
          pickingZiel={zielPick}
          drawings={drawings}
          drawingsVisible={isVisible(appConfig.defaults.drawingLayerId)}
          draft={draft}
          draftKind={tool === 'area' && areaMode === 'nodes' ? 'area' : lineNodes ? 'line' : null}
          placing={tool !== 'select'}
          onDraftDrag={(i, c) => setDraft((pts) => pts.map((p, j) => (j === i ? c : p)))}
          onDraftInsert={(i, c) => setDraft((pts) => { const next = [...pts]; next.splice(i, 0, c); return next })}
          onDraftDelete={(i) => setDraft((pts) => pts.filter((_, j) => j !== i))}
          onDraftPointAttachment={setDraftPointAttachment}
          draftStartAttachment={draftStartAttachment}
          measurePoints={tool === 'measure' ? measure.path : []}
          measureKind={tool === 'measure' ? measure.mode : null}
          onMeasureDrag={(i, c) => measure.setPath((pts) => pts.map((p, j) => (j === i ? c : p)))}
          onMeasureInsert={(i, c) => measure.setPath((pts) => { const next = [...pts]; next.splice(i, 0, c); return next })}
          onMeasureDelete={(i) => measure.setPath((pts) => pts.filter((_, j) => j !== i))}
          measureLabels={measure.labels}
          draggable={!tacticalLocked && tool === 'select' && !zielPick}
          onMarkerDragStart={startEntityMove}
          onMarkerMove={streamEntityMove}
          onMarkerDragEnd={finishEntityMove}
          // a locked session gets no rotate / resize handles at all (MapMarkers draws one only
          // where its writer is wired) — the Plan's parity (RBAC audit 22.10.2026)
          onRotate={tacticalLocked ? undefined : (id, deg) => { placeVehicle(id, { rotation: deg }) }}
          // a Form's turn / size / Rotation end: the moves are only shown (lib/liveGeometry – a store
          // write per move re-rendered the whole workspace, KP phone 29.11.2026) and 'end', which
          // carries no patch of its own (MapMarkers · shapeUp), writes what was shown, once
          onShapeTransform={tacticalLocked ? undefined : (id, patch, phase) => {
            if (phase === 'start') { clearLiveGeometry(); beginDrag(); return }
            const shown = { ...liveGeometry()?.entities?.[id], ...patch }
            if (phase === 'move') { showLiveGeometry({ entities: { [id]: shown } }); return }
            if (Object.keys(shown).length) setDocRaw((d) => patchDoc(d, { entities: { [id]: shown } }))
            clearLiveGeometry()
            endDrag()  // fold the whole gesture into a single undo step
          }}
          onView={camera.set}
          onBasemapUnavailable={onBasemapUnavailable}
          onDrawn={onMapDrawn}
          onSettled={onMapSettled}
          picking={coord.mode === 'aim'}
          onCursor={coord.setAim}
          onPick={(c) => {
            coord.setPicked(c); coord.setAim(null)
            coord.setMode('set')
          }}
          pickedPoint={coord.mode === 'set' ? coord.picked : null}
          placeMagnet={tool === 'shape' && !!pendingShape && SHAPE_TWO_POINT[pendingShape] && !tacticalLocked}
          placeAnchor={tool === 'shape' && !!pendingShape ? rotStart : null}
          freehand={freehandKind}
          onFreehand={onFreehand}
          circleEnabled={tool === 'circle' && !tacticalLocked}
          onCircle={createCircle}
          drawColor={drawColor}
          drawWidth={drawWidth}
          drawDashed={drawDashed}
          selectedDrawingId={selectedDrawingId}
          flashDrawingId={flashDrawingId}
          followedLineId={tool === 'select' ? followedLineId : null}
          onEditDrawing={editDrawing}
          onSelectDrawing={(id, at) => {
            if (zielPicking()) { pickCanvasZiel(at, id); return }
            // remember WHERE it was tapped, paired with the id — the panel nudge anchors on it for
            // a drawing too big for its bounds to mean anything. Any other way into the selection
            // (Verlauf jump, a just-finished stroke) leaves a stale id here and is simply ignored.
            setDrawTap(at ? { id, x: at.x, y: at.y } : null)
            const line = drawings.find((d) => d.id === id)
            // a second tap on the lit line edits it, as «Bearbeiten» does;
            // Koordinaten owns the bottom of the screen while it is open: no card beside it
            if (!line || id === selectedDrawingId || id === followedLineId || !isHose(line) || coord.mode !== 'off') { editDrawing(id); return }
            editDrawing(null); setFollowedLineId(id)
          }}
          onUnlockDrawing={tacticalLocked ? undefined : (id) => { patchDrawingById(id, { locked: undefined }); setSelectedDrawingId(id); setSelectedDrawIds([]); setSelectedEntityIds([]); setSelectedId(null) }}
          onUnlockShape={tacticalLocked ? undefined : (id) => { commit((d) => ({ ...d, entities: d.entities.map((e) => (e.id === id ? { ...e, locked: undefined } : e)) })); setSelectedId(id); setSelectedDrawingId(null); setSelectedDrawIds([]); setSelectedEntityIds([]) }}
          onDelete={deleteEntity}
          selectedDrawing={selectedDrawing}
          onDrawingEdit={editDrawingCoords}
          onDrawingRadius={editDrawingRadius}
          // a pump a Leitung draws, dragged along it: its pin as an edit of that line – one undo
          // step, no Verlauf row (a pin is planning, lib/drawingEdit)
          onLinePumpPin={tacticalLocked ? undefined : patchDrawingById}
          onDrawingVertexInsert={insertDrawingVertex}
          onDrawingVertexDelete={deleteDrawingVertex}
          onDrawingAttachment={setDrawingAttachment}
          onLabelMove={tacticalLocked ? undefined : moveLabel}
          marqueeEnabled={tool === 'lasso' && !tacticalLocked && coord.mode === 'off'}
          selectedDrawIds={selectedDrawIds}
          selectedEntityIds={selectedEntityIds}
          onMarquee={onMarquee}
          onGroupTransform={transformGroup}
          onDuplicate={tacticalLocked ? undefined : duplicateSelection}
        />
      // the Karte's own card offers no «Zur Karte»: that button would lead to the view it is on
      ), false) : (
        <Splash inApp sub={appConfig.copy.loadingSubtitle} />
      )}
    </>
  )
}
