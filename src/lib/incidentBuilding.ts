import { useEffect, useState } from 'react'
import type { ExpressionSpecification, Map as MlMap, MapSourceDataEvent } from 'maplibre-gl'
import type { LngLat } from '../types'
import { storedStationObjects } from './api/stationReference'
import { ringContains } from './footprintPick'
import { onLinkPage } from './linkMode'
import { VECTOR_TILE_MAX_ZOOM } from './offlineTiles'

/** A building: outer ring first, then its courtyards. */
type Polygon = LngLat[][]
type Tile = { z: number; x: number; y: number }
/** The part of a tile's feature read here. MapLibre names the tile a feature came out of. */
interface TileFeature { geometry: GeoJSON.Geometry; tile?: Tile }

/** The features of a `building` layer that stand above ground: swisstopo's tiles carry underground
 *  ones too; CARTO's have no class and all pass. The apps' base draws its houses with it. */
export const ABOVE_GROUND: ExpressionSpecification = ['!', ['in', ['get', 'class'], ['literal', ['covered_bridge', 'underground', 'coverage']]]]

/** The building that contains `at`, null when none does: one that only stands close would be a guess
 *  (same rule as lib/karte/places · outlineFor). Of several the LARGEST: a tower stands on its whole
 *  building. */
function buildingAt(shapes: readonly unknown[], at: LngLat): Polygon | null {
  let best: Polygon | null = null, bestArea = 0
  for (const g of shapes as (GeoJSON.Geometry | null | undefined)[]) {
    const polys = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : []
    for (const p of polys as Polygon[]) {
      if (!ringContains(p[0], at) || p.slice(1).some((hole) => ringContains(hole, at))) continue
      const area = ringArea(p[0])
      if (area > bestArea) { best = p; bestArea = area }
    }
  }
  return best
}

const ringArea = (r: readonly LngLat[]) =>
  Math.abs(r.reduce((sum, [x, y], i) => { const [px, py] = r[(i || r.length) - 1]; return sum + px * y - x * py }, 0)) / 2

/** how near to its tile's edge a corner counts as cut off, in tiles: ~0.2 m, under one step of the
 *  tile's own grid and over the rounding of its coordinates */
const AT_EDGE = 1e-4
/** inside the tile, `margin` away from its edge */
function inTile({ z, x, y }: Tile, [lng, lat]: LngLat, margin = 0): boolean {
  const r = (lat * Math.PI) / 180, n = 2 ** z
  const tx = ((lng + 180) / 360) * n - x, ty = ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n - y
  return Math.min(tx, 1 - tx, ty, 1 - ty) >= margin
}

/** The building at `at` out of the tile it lies in. ⚠️ A tile cuts a building off at its edge, and
 *  half an outline is worse than none: one that reaches the edge is not drawn. MapLibre slices the
 *  tiles further up to the zoom on screen (200 m at zoom 17), so a wider view may hold it whole.
 *  null = no building there. undefined = no answer in these: the tile is missing or cuts it. */
export function tileBuildingAt(features: readonly TileFeature[], at: LngLat): Polygon | null | undefined {
  // not a neighbour tile's copy, it is cut as well; nor a tile too coarse to carry every building
  const own = features.filter((f) => f.tile && f.tile.z >= VECTOR_TILE_MAX_ZOOM && inTile(f.tile, at))
  // a wider tile may still stand in for one that is loading or failed: each on its own, the first whole one
  const answers = [...new Set(own.map((f) => f.tile?.z))].map((z) => {
    const here = own.filter((f) => f.tile?.z === z), found = buildingAt(here.map((f) => f.geometry), at)
    const tile = here[0].tile
    return !found || (tile && found[0].every((p) => inTile(tile, p, AT_EDGE))) ? found : undefined
  })
  return answers.find((a) => a !== undefined)
}

/** The building at `at` among the footprints this device holds of the station's objects, whole and
 *  there without a network. Not on a link's page: it may not read the station's catalogue. */
async function storedBuildingAt(at: LngLat): Promise<Polygon | null> {
  const held = onLinkPage() ? null : await storedStationObjects()
  return buildingAt(held?.objects.map((o) => o.footprint) ?? [], at)
}

/** Is `at` on screen, and every tile of `source` in view loaded (or failed)? */
const standsAt = (map: MlMap, source: string, at: LngLat) =>
  !!map.getSource(source) && map.isSourceLoaded(source) && map.getZoom() >= VECTOR_TILE_MAX_ZOOM && map.getBounds().contains(at)

/** The outline of the Einsatz building, null while there is none: the station object's footprint this
 *  device holds, else the one in the tiles the map has loaded in `source` – no request of its own, so
 *  it is there without a network wherever the street names are. The tiles are read when the map comes
 *  to rest, and again only at another zoom step or once another one has loaded. */
export function useIncidentBuilding(map: MlMap | undefined, source: string, [lng, lat]: LngLat): Polygon | null {
  const key = `${source} ${lng} ${lat}`
  const [found, setFound] = useState<{ key: string; rings: Polygon | null } | null>(null)
  const done = found?.key === key
  useEffect(() => {
    if (!map || done) return
    let off = false, read: number | null = null // the zoom step of the tiles read last
    const look = () => {
      const step = Math.floor(map.getZoom())
      if (read === step || !standsAt(map, source, [lng, lat])) return
      read = step
      const rings = tileBuildingAt(map.querySourceFeatures(source, { sourceLayer: 'building', filter: ABOVE_GROUND }), [lng, lat])
      if (rings !== undefined) setFound({ key, rings })
    }
    const came = (e: MapSourceDataEvent) => { if (e.sourceId === source && e.tile) read = null }
    void storedBuildingAt([lng, lat]).catch(() => null).then((rings) => {
      if (off) return
      if (rings) { setFound({ key, rings }); return }
      map.on('sourcedata', came)
      map.on('idle', look)
      look()
    })
    return () => { off = true; map.off('sourcedata', came); map.off('idle', look) }
  }, [map, done, key, source, lng, lat])
  return done ? found.rings : null
}
