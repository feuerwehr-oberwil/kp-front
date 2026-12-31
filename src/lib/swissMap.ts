// The base map of the phone apps, as the web build sees it: there is none, the web draws CARTO.
// The app build puts src/native/swissMap.ts in this file's place (scripts/native-build · twins).
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl'
import type { LayerDef } from '../types'

/** The street base this build draws: CARTO here, swisstopo's vector tiles in the apps. */
export const streetBase = (carto: LayerDef): LayerDef => carto

/** The drawing rules of a `vector` base (types · LayerDef) over one source, ids `<prefix>-<name>`. */
export const vectorBaseLayers: (source: string, idPrefix: string, night: boolean) => LayerSpecification[] = () => []

/** A `vector` base as a whole map style, for the small maps that draw nothing else (the pickers, the
 *  georeference loupe, the Kroki's frame). `null`: this base has none, draw its pictures. */
export const vectorBaseStyle: (base: LayerDef | undefined, source: string, night: boolean, idPrefix?: string) => StyleSpecification | null = () => null
