// Native area sync writes into the tile store used by the service worker.
import { tileTransaction } from '../tileStore'

/** Station downloads have a separate age-index kind, so adding them never trims incident tiles. */
export async function stationTile(url: string) {
  const record = await tileTransaction<{ at: number; body: Blob } | undefined>('readonly', store => store.get(url))
  return record && { at: record.at, bytes: record.body.size }
}

export async function storeStationTile(url: string, body: Blob, at: number) {
  return (await tileTransaction('readwrite', store => {
    const prior = store.get(url)
    prior.onsuccess = () => {
      // An incident may have acquired this tile since the inventory. Keep its ownership.
      const kind = prior.result?.kind === 'map' ? 'map' : 'station'
      store.put({ kind, at, type: body.type, body }, url)
    }
  })) !== null
}

/** Drop only station-owned records outside the current plan (including a retired CARTO key). */
export async function pruneStationTiles(wanted: ReadonlySet<string>) {
  await tileTransaction('readwrite', store => {
    const cursor = store.index('age').openKeyCursor(IDBKeyRange.bound(['station', 0], ['station', Infinity]))
    cursor.onsuccess = () => {
      const c = cursor.result
      if (!c) return
      if (!wanted.has(String(c.primaryKey))) store.delete(c.primaryKey)
      c.continue()
    }
  })
}
