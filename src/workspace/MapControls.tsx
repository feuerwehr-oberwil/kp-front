// The Karte's floating controls on top of the map — the Wiedergabe's view bar (Ebenen · Ansichten
// · + −, MapViewControls), the replay/locked variants — plus the phone backdrop and the Ebenen dock.
// Split out of IncidentWorkspace (E1, 09.10.2026) verbatim; `mapUI` and `panel` gate them as before.

import { Suspense, useRef, useState, type RefObject, type Dispatch, type SetStateAction } from 'react'
import type { MapRef } from 'react-map-gl/maplibre'
import { BuildingFloat } from '../components/BuildingFloat'
import { LayerPanel } from '../components/LayerPanel'
import { MapViewControls } from '../components/MapViewControls'
import { Button } from '../components/Button'
import { PointShareSheet } from '../components/PointShareSheet'
import { ViewBar } from '../components/ToolRail'
import type { ViewsApi } from '../components/MapViewsMenu'
import { WeatherBadge } from '../components/TopBar'
import { WeatherRadarControls } from '../components/weatherLazy'
import { appConfig } from '../config/appConfig'
import { hasBuildingContent } from '../lib/buildingCard'
import { fmtLV95, fmtWGS } from '../lib/geo'
import type { useGeorefMode } from '../lib/georefMode'
import { type GeorefPlan, planRasterRows } from '../lib/georefTwins'
import { Icon } from '../lib/icons'
import type { useBuildingInfo } from '../lib/useBuildingInfo'
import { useCoordReadout, type CoordPicker } from '../lib/useCoordPicker'
import { type LiveValue } from '../lib/liveValue'
import { useBesideChips } from '../lib/useBesideChips'
import type { useIsPhone } from '../lib/useIsPhone'
import type { MapCamera, WeatherData, LayerDef, LayerId } from '../types'
import type { MeasuredPoint } from '../lib/readingsList'
import { ReadingsChip } from '../components/ReadingsChip'
import type { PersonsOverview, PersonsRow } from '../lib/personsOverview'
import { PersonsChip } from '../components/PersonsChip'
import { MagazinChip } from '../components/MagazinChip'
import type { MagazinPerson } from '../lib/attendanceOrt'
import { undergroundLayerDef } from '../lib/underground'
import type { LayerPreset } from '../lib/layerPreset'
import type { RailLabels } from '../lib/prefs'
import type { KarteWeather } from './useKarteWeather'
import { readsStrip } from '../lib/laneVars'

export interface MapControlsProps {
  mapUI: boolean
  mapUtility: boolean
  mapRef: RefObject<MapRef | null>
  /** where the Karte looks (IncidentWorkspace · camera): the aiming read-out's centre */
  camera: LiveValue<MapCamera>
  viewsApi: ViewsApi
  readOnly: boolean
  isEl: boolean
  viewsOpen: boolean
  toggleViews: (open: boolean) => void
  coord: CoordPicker
  panel: 'layers' | null
  layersPreset: LayerPreset
  /** «Beschriftung der Werkzeugleisten» (lib/prefs · railLabelsFor): the read-only cluster's words */
  railLabels: RailLabels
  /** a content layer is off on this device – the Ebenen button's amber dot */
  layersHidden: boolean
  /** the Einsatz's category: the Ebenen rows it switches on by default say so (LayerPanel · category) */
  incidentType?: string | null
  togglePanel: (name: 'layers') => void
  isPhone: ReturnType<typeof useIsPhone>
  displayWeather: WeatherData | null
  weatherStale: boolean
  openWeatherDetails: () => void
  replayActive: boolean
  georefMode: ReturnType<typeof useGeorefMode>
  buildingInfo: ReturnType<typeof useBuildingInfo>
  /** the Gebäude card's first open on this device (lib/buildingFirstOpen) */
  buildingFirst: { autoOpen: boolean; waits: boolean; markRead: () => void }
  setPanel: Dispatch<SetStateAction<'layers' | null>>
  composerOpen: boolean
  journalOpen: boolean
  offlineReadyOpen: boolean
  layers: LayerDef[]
  toggleLayer: (id: LayerId) => void
  setOpacity: (id: LayerId, v: number) => void
  linkedPlans: GeorefPlan[]
  twinLayers: Record<string, boolean>
  twinLayerOpacity: Record<string, number>
  setAllLayers: (visible: boolean) => void
  resetLayers: () => void
  /** the weather layer (workspace/useKarteWeather): its radar pill joins the chip row */
  weather: KarteWeather
  /** the «Messungen» chip (components/ReadingsChip): every Messpunkt worst first, and the way to
   *  one. Null in a replay; no chip while none is placed. */
  readings: { points: MeasuredPoint[]; go: (p: MeasuredPoint) => void } | null
  /** the «Personen» chip (components/PersonsChip): the overview read off the picture, and the way
   *  to a row's symbol. Null in a replay; no chip while no counted symbol stands. */
  persons: { overview: PersonsOverview; go: (row: PersonsRow) => void } | null
  /** who is still at the Magazin (lib/attendanceOrt · magazinCrew): the «Magazin» chip, none while
   *  it is empty. Empty in a replay and on a closed Einsatz – it is about this minute. */
  magazin: MagazinPerson[]
}

export function MapControls({
  mapUI, mapUtility, mapRef, camera, viewsApi, readOnly, isEl, viewsOpen, toggleViews, coord, panel,
  layersPreset, layersHidden, incidentType, togglePanel, isPhone, displayWeather, weatherStale, openWeatherDetails, replayActive,
  georefMode, buildingInfo, buildingFirst, setPanel, composerOpen, journalOpen, offlineReadyOpen, layers,
  toggleLayer, setOpacity, linkedPlans, twinLayers, twinLayerOpacity, setAllLayers, resetLayers,
  weather, readings, persons, magazin, railLabels,
}: MapControlsProps) {
  // The Karte's ONE bottom-left chip row (below): the building's card (Gebäude, «Personen»), «Messungen»,
  // «Magazin» and the radar pill, in that order. Each piece is decided HERE, so the row exists only when one of them has something to
  // say — its presence alone lifts the message lane (08-toasts, 15-mobile · --float-row).
  const rowAllowed = !replayActive && !georefMode.planId
  const showBuilding = rowAllowed && hasBuildingContent(buildingInfo)
  const showReadings = rowAllowed && !!readings?.points.length
  const showPersons = rowAllowed && !!persons && persons.overview.groups.length + persons.overview.points.length > 0
  // …and it opens by itself the first time (lib/buildingFirstOpen) — not over a panel, the Verlauf
  // or the composer the operator went to: it waits until they come back to the bare Karte
  const buildingAutoOpen = buildingFirst.autoOpen && panel === null && !viewsOpen && !composerOpen && !journalOpen && !offlineReadyOpen
  const wxRadarInRow = rowAllowed && weather.on && !!weather.layer && weather.radarOn
  // a phone's one line has no room for it beside the radar's scrubber
  const showMagazin = rowAllowed && magazin.length > 0
  const magazinYields = isPhone && wxRadarInRow
  const magazinChip = showMagazin && <MagazinChip people={magazin} compact={isPhone} />
  return (
    <>
      {mapUI && (
        <>
          {/* the Karte's view controls where the rail is gone – the Wiedergabe on a tablet or
              laptop (its scrubber owns the bottom band the rail's Messen readout would land in):
              the SAME set in the SAME bottom-right view bar as the editable Lage's
              (MapViewControls; owner, Üben feedback 27.11.2026 – they floated top right, in
              another order). On a phone the tool bar's footer carries them. */}
          {mapUtility && (
            <ViewBar of="replay" label={appConfig.copy.navRail.viewBar} labelled={railLabels === 'short'}>
              <MapViewControls
                onZoomIn={() => mapRef.current?.zoomIn()} onZoomOut={() => mapRef.current?.zoomOut()}
                // `|| isEl`: saved camera views live in the shared blob (cameraViews), which the
                // el record slice never pushes — offering «Speichern» would fake a shared save
                views={viewsApi} readOnly={readOnly || isEl}
                viewsOpen={viewsOpen} onViewsOpenChange={toggleViews}
                coordsOn={coord.mode !== 'off'} onToggleCoords={coord.cycle}
                layersOn={panel === 'layers'} onToggleLayers={() => togglePanel('layers')}
                layersPreset={layersPreset} layersHidden={layersHidden}
              />
            </ViewBar>
          )}

          {/* phone: the wind read-out floats top-right under the bar — the top bar clipped it at
              the screen edge (that bar already carries switcher · Einsatzuhr · undo/redo ·
              Verlauf). On a read-only surface too (owner, EL phone sweep D3, 10.11.2026: «only
              show the weather in the map views»): in the bar it cut the Einsatz's title to
              «Schloss…» as soon as the Trupp clock stood beside it. The compass is NOT up here: it sits
              in the tool bar, beside Ebenen, where the map's other controls are (05.08.2026). It
              floated here again for one day (18.09.) and came back down — above the bar its menu
              opened half a screen away from the thumb that asked for it. */}
          {isPhone && displayWeather?.wind_dir_deg != null && (
            <div className="phone-wx" ref={readsStrip}>
              <WeatherBadge weather={displayWeather} stale={weatherStale} onOpenMeteo={openWeatherDetails} camera={camera} floating />
            </div>
          )}

          {/* coordinate readout — bottom-centre; aiming follows the cursor, set is locked.
              hidden during replay so it never stacks under the bottom-centre scrubber. The ✕ on
              its right (THE `.ip-x`, 44px pad) is the same exit in both states — the mode used to
              be leavable only from the compass menu, two taps away, while it swallowed every map
              tap (02.09.). Its instruction is the readout's own last line, at the map's foot where
              Messen's stands (DockInfo · MapHelpCard). Never under Messen any more: Koordinaten
              is a tool, so the two are never on together (IncidentWorkspace · coord). */}
          {/* The Karte's bottom-left chip row — the same place and recipe as the plan's
              (Whiteboard · .wb-botleft), so Lage and Plan say it in one spot: the Gebäude chip and
              the radar pill. ONE row for both — two rows in one slot covered each other
              (09.10.2026). Rendered only with something to say: the row's presence alone lifts
              the message lane. Not during replay (a past Lage, and its scrubber owns the foot) or
              «Karte verknüpfen». On a phone it stays one line: the
              Gebäude chip keeps its words, the radar pill gives way (WeatherLayer.module.css). */}
          {(showBuilding || showReadings || showPersons || showMagazin || wxRadarInRow) && (
            <div className="wb-botleft wx-row">
              {/* one card for the building: its facts, and «Personen» + who is not yet rescued */}
              {(showBuilding || showPersons) && (
                <span className="wb-join">
                  {showBuilding && <BuildingFloat info={buildingInfo} autoOpen={buildingAutoOpen} waits={buildingFirst.waits} onRead={buildingFirst.markRead} />}
                  {showPersons && <PersonsChip overview={persons.overview} compact={isPhone} onGo={persons.go} />}
                </span>
              )}
              {/* «Messungen» + the worst reading: the list of every Messpunkt (ReadingsChip) */}
              {showReadings && <ReadingsChip points={readings.points} compact={isPhone} onGo={readings.go} />}
              {/* «Magazin» + who waits there: their names (MagazinChip) */}
              {!magazinYields && magazinChip}
              {wxRadarInRow && (
                // until the radar's own piece stands there, the chip keeps its place
                <Suspense fallback={magazinYields ? magazinChip : null}>
                  <WeatherRadarControls radar={weather.radar} picked={weather.playback.picked}
                    playing={weather.playback.playing} onPick={weather.playback.pick}
                    onTogglePlaying={weather.playback.togglePlaying} stale={weather.radarStale} now={weather.now} />
                </Suspense>
              )}
            </div>
          )}

          {coord.mode !== 'off' && !replayActive && <CoordReadout coord={coord} camera={camera} layers={layers} />}

        </>
      )}

      {/* No click-away backdrop any more (17.11.2026): the Ebenen panel answers a tap beside it
          itself, on every width (LayerPanel · lib/overlays/layer) – the phone's catcher was the
          only one, the tablet's tap went on to the map. */}

      {/* the Ebenen dock (.layers-card z201) sits ABOVE the +Eintrag composer / Verlauf
          scrim that covers every other map popup, so it needs an explicit guard to hide
          with them — otherwise it pokes through the modal (parity with the tool popups) */}
      {mapUI && panel === 'layers' && !composerOpen && !journalOpen && !offlineReadyOpen && (
        <LayerPanel
          layers={layers}
          onToggle={toggleLayer}
          onOpacity={setOpacity}
          twins={planRasterRows(linkedPlans, twinLayers, twinLayerOpacity)}
          // …directly under «Lage», wherever the deployment's config calls that group: the sheet
          // a symbol was drawn on belongs beside that symbol, not past Wasser and Gefahren.
          twinsAfterGroup={layers.find((l) => l.id === appConfig.defaults.operationalLayerId)?.group}
          // «Unterirdische Bauten» right under the plans (owner, review round 6)
          groupsAfterTwins={[undergroundLayerDef().group]}
          onShowAll={() => setAllLayers(true)}
          onHideAll={() => setAllLayers(false)}
          onReset={resetLayers}
          preset={layersPreset}
          category={incidentType}
          weather={weather.row}
          onClose={() => setPanel(null)}
        />
      )}
    </>
  )
}

/** The coordinate read-out, a leaf of its own: while aiming it follows the cursor and, before the
 *  cursor has moved, the map centre – both change far more often than the Karte's controls do.
 *  A locked point can be handed on: «Punkt teilen» (PointShareSheet). */
function CoordReadout({ coord, camera, layers }: { coord: CoordPicker; camera: LiveValue<MapCamera>; layers: LayerDef[] }) {
  const at = useCoordReadout(coord, camera)
  const [sharing, setSharing] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  useBesideChips(card, !!at)
  if (!at) return null
  return (
    <>
    <div ref={card} className={`coord-read${coord.mode === 'aim' ? ' aiming' : ''}`} role="status">
      <div className="cr-rows">
        <div className="cr-row"><span className="cr-tag">LV95</span><span className="cr-val">{fmtLV95(at[0], at[1])}</span></div>
        <div className="cr-row"><span className="cr-tag">WGS84</span><span className="cr-val">{fmtWGS(at[0], at[1])}</span></div>
      </div>
      <button type="button" className="ip-x cr-x" title={appConfig.copy.nav.coordsExit} aria-label={appConfig.copy.nav.coordsExit} onClick={() => coord.setMode('off')}>
        <Icon id="close" />
      </button>
      <div className="cr-hint">{coord.mode === 'aim' ? appConfig.copy.nav.coordsHint : appConfig.copy.nav.coordsLocked}</div>
      {coord.mode === 'set' && (
        <Button variant="primary" className="cr-share" icon={<Icon id="share-ios" />} onClick={() => setSharing(true)}>{appConfig.copy.nav.pointShare}</Button>
      )}
    </div>
    {sharing && coord.mode === 'set' && <PointShareSheet at={at} layers={layers} onClose={() => setSharing(false)} />}
    </>
  )
}
