import { liveValue } from './liveValue'
import { haversineM } from './geo'
import { groundPxPerM } from './mapView'
import type { LngLat, MapCamera } from '../types'

/** Where this device stands: the blue dot of the open map (MapView writes and clears it, the Karte's
 *  «Mein Standort» writes it too) and what turns the location button blue (FabLocate). */
export const ownPosition = liveValue<LngLat | null>(null)

/** How far the map's middle may lie from the dot and still be «on you»: an ease lands close, not exact. */
const ON_ME_PX = 12

/** Is the settled map centred on the device? */
export const mapIsOnMe = (me: LngLat | null, { center, zoom }: MapCamera): boolean =>
  !!me && haversineM(me, center) * groundPxPerM(center[1], zoom) <= ON_ME_PX
