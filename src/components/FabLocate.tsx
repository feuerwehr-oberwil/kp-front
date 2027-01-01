import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { useLiveValue } from '../lib/liveValue'
import { mapIsOnMe, ownPosition } from '../lib/ownPosition'
import type { ViewsApi } from './MapViewsMenu'

/** «Mein Standort» on a phone's bare map: one round crosshair above «Eintrag», where every map app has
 *  it (15-mobile · .fab-locate), blue while the map is centred on the device. The row in «Ansichten»
 *  and the key G do the same (MapViewsMenu); the Karte home has it without that menu (karte/KarteViewButtons). */
export function FabLocate({ views: { onLocate, camera } }: { views: Pick<ViewsApi, 'onLocate' | 'camera'> }) {
  const name = appConfig.copy.mapViews.locate
  const onMe = mapIsOnMe(useLiveValue(ownPosition), useLiveValue(camera))
  return <button type="button" className="fab-locate" data-on-me={onMe || undefined} aria-label={name} title={name} onClick={onLocate}><Icon id="locate" /></button>
}
