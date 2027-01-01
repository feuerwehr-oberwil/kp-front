import { appConfig } from '../../config/appConfig'
import { Icon } from '../../lib/icons'
import { LOCATE_KEY } from '../../lib/hotkeys'
import { isTurned, useMapBearing } from '../../lib/liveBearing'
import { useLiveValue } from '../../lib/liveValue'
import { mapIsOnMe, ownPosition } from '../../lib/ownPosition'
import { CompassGlyph } from '../MapViewsMenu'
import { RailKey } from '../ToolRail'
import type { KarteViews } from './useKarteCamera'

/** The compass of the Karte home: there only while the map is turned, and a tap turns it north.
 *  `phone`: a round one over «Mein Standort»; else the first tile of the view bar, so that the others
 *  keep their place. */
export function KarteCompass({ views, phone }: { views: KarteViews; phone: boolean }) {
  const C = appConfig.copy
  if (!isTurned(useMapBearing(views.camera))) return null
  const glyph = <CompassGlyph camera={views.camera} className="vrail-compass" />
  return (
    <button type="button" className={phone ? 'fab-locate' : 'vrail-nbtn'} title={C.mapViews.north} aria-label={C.mapViews.north} onClick={views.onResetNorth}>
      {phone ? glyph : <><span className="vrail-glyph">{glyph}</span><span className="vrail-label">{C.karte.tools.northShort}</span></>}
    </button>
  )
}

/** «Mein Standort» as a tile of the view bar (the phone's round one: FabLocate); tapped again there it
 *  shows the whole area (useKarteCamera · useKarteViews) */
export function KarteLocate({ views }: { views: KarteViews }) {
  const C = appConfig.copy
  const onMe = mapIsOnMe(useLiveValue(ownPosition), useLiveValue(views.camera))
  return (
    <button type="button" className="vrail-nbtn vrail-locate" data-on-me={onMe || undefined} title={C.mapViews.locate} aria-label={C.mapViews.locate} onClick={views.onLocate}>
      <span className="vrail-glyph"><Icon id="locate" /></span><span className="vrail-label">{C.karte.tools.locateShort}</span><RailKey k={LOCATE_KEY} />
    </button>
  )
}
