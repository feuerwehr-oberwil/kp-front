// Which tiles go when an Einsatz write needs room (lib/tileEvict). The iPhone app has its own (src/native).
import { LEGACY_TILE_CACHES, tileTransaction } from './tileStore'

/** Reclaim station tiles before touching the incident cache. */
export async function dropTileBatch(batch: number) {
  const removed = await dropOldestTiles('station', batch)
  if (removed >= batch) return removed
  return removed + (await dropLegacyTiles(LEGACY_TILE_CACHES.map) || await dropOldestTiles('map', batch - removed))
}

/** Select and delete by ownership in one transaction so an incident claim cannot race eviction. */
async function dropOldestTiles(kind: 'station' | 'map', limit: number): Promise<number> {
  let removed = 0
  const done = await tileTransaction('readwrite', store => {
    const cursor = store.index('age').openKeyCursor(IDBKeyRange.bound([kind, -Infinity], [kind, Infinity]))
    cursor.onsuccess = () => {
      const c = cursor.result
      if (!c || removed >= limit) return
      store.delete(c.primaryKey)
      removed++
      c.continue()
    }
  })
  return done === null ? 0 : removed
}

/** Delete the legacy map-tile cache; how many tiles it held (0 without one). */
async function dropLegacyTiles(name: string): Promise<number> {
  if (typeof caches === 'undefined' || !(await caches.has(name))) return 0
  const held = (await (await caches.open(name)).keys()).length
  return (await caches.delete(name)) ? held : 0
}
