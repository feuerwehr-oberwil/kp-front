// Which of the map's layers this phone holds (components/karte/useKarteLoading): the station's two maps by the
// record of their download, its own layers by the copy of their file. Asks no server.
import { heldLayerFile } from '../compactReference'
import { cacheProbeable } from '../karte/availability'
import { heldMaps } from './basemapSync'

/** The layers that can be told, each `held` or `missing`; one that only exists online is left out. */
export async function heldLayers(layers: readonly (readonly [id: string, file: string | null])[]): Promise<Map<string, 'held' | 'missing'>> {
  const out = await heldMaps()
  if (!cacheProbeable()) return out
  await Promise.all(layers.map(async ([id, file]) => {
    if (!file?.startsWith('/api/reference/geo:')) return
    const copy = await heldLayerFile(file, { cacheName: 'station-geodata' }).catch(() => null)
    if (copy !== null) out.set(id, copy ? 'held' : 'missing')
  }))
  return out
}
