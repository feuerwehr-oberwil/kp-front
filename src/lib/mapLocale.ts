import { appConfig } from '../config/appConfig'

/** MapLibre's own words in the app's language: pass it as `locale` to EVERY `<Map>`. Without it the
 *  canvas, the ⓘ and the zoom buttons speak English, in the tooltip and to a screen reader. A
 *  function, because the copy's language is only known once the app has started. */
export function mapLocale() {
  const { nav, navRail } = appConfig.copy
  return {
    'Map.Title': navRail.map,
    'AttributionControl.ToggleAttribution': nav.mapSources,
    'NavigationControl.ZoomIn': nav.zoomIn,
    'NavigationControl.ZoomOut': nav.zoomOut,
    'NavigationControl.ResetBearing': nav.resetNorth,
  }
}
