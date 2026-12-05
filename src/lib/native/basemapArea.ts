// Plan station raster coverage before allocating tile lists. Reduce the top zoom for large areas.
import { OFFLINE_RASTER_MAX_ZOOM, tileRequestUrl, tilesForBounds, type LngLatBounds } from '../offlineTiles'

/** Extend an envelope with the coordinates in a GeoJSON geometry or feature collection. */
export function extendArea(bounds: LngLatBounds, value: unknown): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    const [x, y] = value
    if (typeof x === 'number' && typeof y === 'number') {
      if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 180 && Math.abs(y) <= 85) {
        bounds.west = Math.min(bounds.west, x)
        bounds.east = Math.max(bounds.east, x)
        bounds.south = Math.min(bounds.south, y)
        bounds.north = Math.max(bounds.north, y)
      }
    } else value.forEach(v => extendArea(bounds, v))
  } else {
    for (const field of ['features', 'geometry', 'geometries', 'coordinates'] as const) {
      if (field in value) extendArea(bounds, Reflect.get(value, field))
    }
  }
}

export function emptyArea(): LngLatBounds {
  return { west: Infinity, east: -Infinity, south: Infinity, north: -Infinity }
}

/** Allow 350 m beyond the outermost object or reference feature on each side. */
export function margin(b: LngLatBounds): LngLatBounds {
  const dy = 350 / 111320
  const dx = dy / Math.cos((b.north + b.south) * Math.PI / 360)
  return { west: b.west - dx, east: b.east + dx, north: b.north + dy, south: b.south - dy }
}

export function planArea(bounds: LngLatBounds, groups: string[][]) {
  const urls: string[] = []
  const bytesPerTile = 32_000
  let maxZoom = 0
  for (let z = 8; z <= OFFLINE_RASTER_MAX_ZOOM; z++) {
    const [nw] = tilesForBounds({ ...bounds, south: bounds.north, east: bounds.west }, z, z)
    const [se] = tilesForBounds({ ...bounds, north: bounds.south, west: bounds.east }, z, z)
    if (!nw || !se) break
    const count = (se.x - nw.x + 1) * (se.y - nw.y + 1) * groups.length
    if ((urls.length + count) * bytesPerTile > 180_000_000) break
    for (const tile of tilesForBounds(bounds, z, z)) {
      for (const templates of groups) urls.push(tileRequestUrl(templates, z, tile.x, tile.y))
    }
    maxZoom = z
  }
  return { urls, maxZoom, estimatedBytes: urls.length * bytesPerTile }
}
