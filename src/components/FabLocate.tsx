import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'

/** «Mein Standort» on a phone's bare map: one round crosshair above «Eintrag», where every map app has
 *  it (15-mobile · .fab-locate). The row in «Ansichten» and the key G do the same (MapViewsMenu). */
export function FabLocate({ onLocate }: { onLocate: () => void }) {
  const name = appConfig.copy.mapViews.locate
  return <button type="button" className="fab-locate" aria-label={name} title={name} onClick={onLocate}><Icon id="locate" /></button>
}
