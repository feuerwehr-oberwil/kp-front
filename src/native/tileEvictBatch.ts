// The app's lib/tileEvictBatch (vite.config · nativeApp puts it in its place).
import type * as Browser from '../lib/tileEvictBatch'
import { proxy } from './proxy'

export const dropTileBatch: typeof Browser.dropTileBatch = async (batch) => {
  const station = await proxy.remove('tile:station', { oldest: batch }).catch(() => 0)
  return station >= batch ? station : station + await proxy.remove('tile:map', { oldest: batch - station }).catch(() => 0)
}
