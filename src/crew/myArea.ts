// The area as this phone's page knows it. ⚠️ A member's own area never leaves the phone: the phone's
// part decides «in» or «out» against it, the station's boundary is only the start.
import { ApiError } from '../lib/api'
import { idbDel, idbGet, idbSet } from '../lib/idb'
import type { CrewApi, HomeArea } from './api'
import { fromGeo, toGeo, type Area } from './area'

const HOME = 'crew.homeArea'
const OWN = 'crew.ownArea'

export interface AreaState {
  /** the station's boundary, null = it has none */
  home: HomeArea | null
  /** drawn by the member; null = the station's */
  own: Area | null
}

export async function readArea(api: CrewApi, version: string | null): Promise<AreaState> {
  const [kept, own] = await Promise.all([idbGet<HomeArea>(HOME), idbGet<Area>(OWN)])
  if (!version) return { home: null, own }
  if (kept?.version === version) return { home: kept, own }
  try {
    const home = await api.homeArea()
    await idbSet(HOME, home)
    return { home, own }
  } catch (e) {
    return { home: e instanceof ApiError && e.status === 404 ? null : kept, own }
  }
}

/** The shape the phone watches and the page shows. The station's own is watched as it is, unsimplified. */
export const watched = ({ home, own }: AreaState) =>
  own ? toGeo(own) : !home ? null : home.area.type === 'Polygon' ? { type: 'MultiPolygon' as const, coordinates: [home.area.coordinates] } : home.area

export const startArea = ({ home, own }: AreaState): Area => own ?? (home ? fromGeo(home.area) : [])

/** null = back to the station's. */
export async function keepOwn(own: Area | null) {
  await (own ? idbSet(OWN, own) : idbDel(OWN))
}

export const forgetArea = () => Promise.all([idbDel(HOME), idbDel(OWN)])
