// The app's lib/native/stationTileStore (vite.config · nativeApp puts it in its place).
import type * as Browser from '../lib/native/stationTileStore'
import { proxy } from './proxy'
import { tileUrls } from './tileStore'

const CACHE = 'tile:station'

export const stationTile: typeof Browser.stationTile = async (url) => {
  const kept = await proxy.entry(url).catch(() => undefined)
  return kept && { at: Number(kept.headers.get('x-kp-at')), bytes: (await kept.blob()).size }
}
export const storeStationTile: typeof Browser.storeStationTile = (url, body, at) =>
  proxy.store(CACHE, url, body, at).catch(() => false)
export const pruneStationTiles: typeof Browser.pruneStationTiles = async (wanted) => {
  const urls = (await tileUrls('station'))?.filter((url) => !wanted.has(url)) ?? []
  if (urls.length) await proxy.remove(CACHE, { urls })
}
