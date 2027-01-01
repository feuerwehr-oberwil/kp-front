// Which of the map's layers this phone holds (lib/useHeldLayers): the station's two maps by the record of their
// download, its own layers and registers by their copy. Asks no server.
import { HELD_REGISTERS } from '../api/stationReference'
import { heldLayerFile } from '../compactReference'
import { idbRead } from '../idb'
import { cacheProbeable } from '../karte/availability'
import { heldMaps } from './basemapSync'

/** The layers and registers that can be told, each `held` or `missing`; one that only exists online, or whose
 *  store did not answer, is left out. `known` is the last answer: what was held is not read again, because a
 *  look at a copy moves the whole file out of the phone's store. */
export async function heldLayers(layers: readonly (readonly [id: string, file: string | null])[], known: ReadonlyMap<string, 'held' | 'missing'> = new Map()): Promise<Map<string, 'held' | 'missing'>> {
  const before = new Map([...known].filter(([, state]) => state === 'held'))
  const out = new Map([...await heldMaps(before), ...before])
  const say = (id: string, held: boolean) => { out.set(id, held ? 'held' : 'missing') }
  await Promise.all([
    ...Object.values(HELD_REGISTERS).filter((key) => !before.has(key)).map(async (key) => { const copy = await idbRead(key); if (copy.ok) say(key, copy.value != null) }),
    ...(cacheProbeable() ? layers : []).map(async ([id, file]) => {
      if (before.has(id) || !file?.startsWith('/api/reference/geo:')) return
      const copy = await heldLayerFile(file, { cacheName: 'station-geodata' }).catch(() => null)
      if (copy !== null) say(id, !!copy)
    }),
  ])
  return out
}
