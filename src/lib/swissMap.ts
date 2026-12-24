// The base map of the phone apps, as the web build sees it: there is none, the web draws CARTO.
// The app build puts src/native/swissMap.ts in this file's place (scripts/native-build · twins).
import type { LayerSpecification } from 'maplibre-gl'
import type { LayerDef } from '../types'

/** The street base this build draws: CARTO here, swisstopo's vector tiles in the apps. */
export const streetBase = (carto: LayerDef): LayerDef => carto

/** The drawing rules of a `vector` base (types · LayerDef) over one source, ids `<prefix>-<name>`. */
export const vectorBaseLayers: (source: string, idPrefix: string, night: boolean) => LayerSpecification[] = () => []
