import type { LngLat } from '../types'
import { fmtLV95, wgs84ToLV95 } from './geo'

/** The federal map with a pin on the point, in the metres the message names. Opens without a login;
 *  `z` is the viewer's own LV95 zoom step (10 = the 1:10 000 national map, paths and junctions). */
const mapLink = (at: LngLat) => {
  const [e, n] = wgs84ToLV95(at[0], at[1]).map(Math.round)
  return `https://map.geo.admin.ch/#/map?center=${e},${n}&z=10&crosshair=marker`
}

/** The whole message of «Punkt teilen»: the name somebody typed, the LV95 pair for the radio and the
 *  link. ⚠️ Nothing of the Einsatz goes in here: it leaves for a partner outside the app. */
export const pointMessage = (at: LngLat, name = '') =>
  [name.trim(), `LV95 ${fmtLV95(at[0], at[1])}`, mapLink(at)].filter(Boolean).join('\n')
