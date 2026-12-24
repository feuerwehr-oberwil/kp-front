// The app's lib/tileStore (vite.config · nativeApp puts it in its place): the tiles are in the
// Swift proxy's store, one cache per kind. Same functions, same answers.
import type * as Browser from '../lib/tileStore'
import { proxy } from './proxy'

type Kind = Parameters<typeof Browser.tileUrls>[0]
const cache = (kind: Kind) => `tile:${kind}`
/** The station's own tiles are kept by path, the map's by their full address. */
const key = (url: string) => {
  const full = new URL(url, location.href)
  return full.host === location.host ? full.pathname + full.search : full.href
}
const address = (stored: string) => stored.startsWith('/') ? `${location.protocol}//${location.host}${stored}` : stored
const quiet = <T,>(answer: Promise<T>, otherwise: T) => answer.catch(() => otherwise)

export const tileUrls: typeof Browser.tileUrls = (kind) =>
  quiet<string[] | null>(proxy.keys(cache(kind)).then((keys) => keys.map(address)), null)
export const readTile: typeof Browser.readTile = (url) =>
  quiet(proxy.entry(key(url)).then((res) => res?.blob() ?? null), null)
export const hasTile: typeof Browser.hasTile = async (url) => (await readTile(url)) !== null
export const deleteTiles: typeof Browser.deleteTiles = (urls) =>
  urls.length ? quiet(proxy.remove(cache('map'), { urls: urls.map(key) }), 0) : Promise.resolve(0)
export const countTiles: typeof Browser.countTiles = async (kind) => (await tileUrls(kind))?.length ?? 0
export const clearTiles: typeof Browser.clearTiles = async () => {
  try { await Promise.all((['map', 'plan', 'manifest', 'station'] as const).map((kind) => proxy.remove(cache(kind)))); return true } catch { return false }
}
/** Never filled in the app; the web code asks for these names first. */
export const LEGACY_TILE_CACHES: typeof Browser.LEGACY_TILE_CACHES = { map: 'map-tiles', plan: 'plan-tiles', manifest: 'plan-tile-manifests' }
