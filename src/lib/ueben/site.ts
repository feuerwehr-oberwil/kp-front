// «Üben»: the practice site – the small invented scene every fresh practice Einsatz starts with
// (lib/practice/localServer · ensurePracticeIncident writes it as the first workspace): Hydrant H1
// south-west of the Einsatzort pin. The pin itself is the practice Einsatz's own position (its
// lat/lng), not a site object – the drills get it as `einsatzort` (`siteOf`).
//
// Placed in METRES from the station's own map centre (deploymentConfig · deploymentDefaultCenter),
// so the real terrain and streets lie under it and the Wassertransport profile is a real one. The
// name is generic on purpose – «H1» – never a station fact: nothing here may read as the Wehr's
// own hydrant or building (owner, 19.11.2026: invented site names that looked like station facts
// confused him; 24.11.2026: no Eingang and no Übungsgebäude – the Leitung ends at the Einsatzort).
//
// The ids are FIXED, not `newId`s: they are seed data, like data/demoIncident's `hyd1`, and the
// drills find the site by them (`siteOf`). A site object the operator removed is simply missing –
// the drill says so and «Neu beginnen» brings the site back.

import { appConfig } from '../../config/appConfig'
import { formatSymbolName } from '../format'
import type { Drawing, Entity, LngLat } from '../../types'

export const SITE_IDS = { h1: 'ueben-h1' } as const

/** `[lng, lat]` `eastM` metres east and `northM` metres north of `c` (flat earth – a few hundred
 *  metres off the centre, the error is millimetres). */
export function offsetM(c: LngLat, eastM: number, northM: number): LngLat {
  const mPerLat = 110540
  const mPerLng = 111320 * Math.cos((c[1] * Math.PI) / 180)
  return [c[0] + eastM / mPerLng, c[1] + northM / mPerLat]
}

/** The scene, laid out around `c` – the practice Einsatz's own position, where its Einsatzort pin
 *  stands: Hydrant H1 some 60 m south-west of it. */
export function siteScene(c: LngLat): { entities: Entity[]; drawings: Drawing[] } {
  const C = appConfig.copy.ueben.site
  return {
    entities: [
      {
        id: SITE_IDS.h1, kind: 'symbol', layer: appConfig.defaults.operationalLayerId, coord: offsetM(c, -45, -40),
        symbol: 'SI Ueberflurhydrant', label: C.hydrant, subtitle: formatSymbolName('SI Ueberflurhydrant'),
      },
    ],
    drawings: [],
  }
}

/** The site as it stands in the workspace now: H1 (`undefined` once removed) and `einsatzort`,
 *  the practice Einsatz's position – the centre `siteScene` was laid out around. */
export function siteOf(entities: readonly Entity[], einsatzort: LngLat) {
  return { h1: entities.find((e) => e.id === SITE_IDS.h1), einsatzort }
}
export type Site = ReturnType<typeof siteOf>
