import type { LayerSpecification, RasterLayerSpecification, StyleSpecification } from 'maplibre-gl'
import type { LayerDef } from '../types'
import { EMPTY_STYLE, vis } from './mapView'
import { OFFLINE_RASTER_MAX_ZOOM, offlineBase } from './offlineTiles'
import { vectorBaseStyle } from './swissMap'

// Night mode dims the basemap so it's mostly dark without losing detail (buildings/roads stay
// visible) — a gentle dim, NOT a full dark/black swap. Applied to the BASE raster only, so the
// tactical overlays/symbols keep their real colours. Each basemap stays itself (no swap), just
// darker; satellite imagery is left untouched.
const NIGHT_BASE_PAINT = { 'raster-brightness-max': 0.6, 'raster-saturation': -0.1, 'raster-contrast': 0.1 } as const
// A true-dark raster (Carto Dark Matter) at night: dark roofs on a near-black ground, far less light
// for eyes that come out of the dark. Its own tones in a z17 tile, of 255: ground 14, roofs 57, roads
// 65–88. MapLibre's shader is `mix(min, max, v)`, so this pair makes them about 20, 42 and 47–58:
// the same order, no tone lost. Roofs with a thin edge are drawn on top (MapLayers · ROOF).
const DARK_BASE_PAINT = { 'raster-brightness-min': 0.05, 'raster-brightness-max': 0.566 } as const

/** A tile stands at once. ⚠️ MapLibre (6.14) fades the tiles of a raster that comes with the style, and of
 *  one whose fade was SET later – a `<Layer>` that only adds itself never fades. With a fade it
 *  holds back the `idle` the opening cover waits for, and it keeps and draws the tiles of the zooms beside
 *  the current one, ~15 % more work for each move of the map. */
const TILES_AT_ONCE = { 'raster-fade-duration': 0 } as const

/** What decides which raster of which base is on screen, and how it is painted. */
export interface BaseLook {
  isVisible: (id: string) => boolean
  /** the browser's link state (lib/useOnline · useNetworkLink) */
  online: boolean
  night: boolean
}

/** The base on screen: the chosen one, or offline the one this device holds tiles of. */
export function shownBase(layers: readonly LayerDef[], { isVisible, online }: Pick<BaseLook, 'isVisible' | 'online'>): LayerDef | undefined {
  const bases = layers.filter((l) => l.base)
  const selected = bases.find((b) => isVisible(b.id))
  return online ? selected : offlineBase(bases, selected)
}

/** One raster of a base: `s-<id>` is its source, `l-<id>` its layer. */
export interface BaseRaster {
  id: string
  tiles: string[] | undefined
  maxzoom: number | undefined
  shown: boolean
  paint: NonNullable<RasterLayerSpecification['paint']>
}

/**
 * The rasters one base is drawn with, in drawing order – one `<Source>` + `<Layer>` pair each.
 *
 * A base WITH a dark variant has BOTH as STABLE sources and just toggles their visibility on theme
 * change — NEVER remounting the base source. Re-keying it (the old approach) made react-map-gl
 * re-add the base layer ON TOP of the drawings, burying them until a refresh. react-map-gl appends
 * every layer without a beforeId and re-adds late-loading sources on each `styledata`, so a raster
 * that loads after the (synchronous) draw layers lands ON TOP and paints over them. MapView keeps
 * the base pinned below the drawings via a styledata re-order (keepBaseBelowDrawings).
 * And MapLibre fixes maxzoom at source creation: the online and the offline source are both kept,
 * so a disconnect during a tile load cannot retain the online zoom ceiling.
 */
export function baseRasters(b: LayerDef, shown: boolean, { online, night }: Omit<BaseLook, 'isVisible'>): BaseRaster[] {
  const hasNight = !!b.nightTiles // a purpose-built dark raster beats dimming
  const dim = night && !b.dark && !hasNight && b.icon !== 'sat' // dim only when there's no dark swap
  const paint = { 'raster-opacity': (b.opacity ?? 100) / 100, ...TILES_AT_ONCE }
  return [false, true].flatMap((offline) => {
    const id = b.id + (offline ? '-offline' : '')
    const selected = shown && offline === !online
    const maxzoom = offline ? Math.min(b.maxzoom ?? OFFLINE_RASTER_MAX_ZOOM, OFFLINE_RASTER_MAX_ZOOM) : b.maxzoom
    return [
      { id, tiles: b.tiles, maxzoom, shown: selected && !(night && hasNight), paint: { ...paint, ...(dim ? NIGHT_BASE_PAINT : {}), ...(night && b.dark ? DARK_BASE_PAINT : {}) } },
      ...(hasNight ? [{ id: `${id}-night`, tiles: b.nightTiles, maxzoom, shown: selected && night, paint: { ...paint, ...DARK_BASE_PAINT } }] : []),
    ]
  })
}

/**
 * The style a map opens with under the opening cover, and in the phone apps always: the empty one plus
 * the ONE base on screen (a raster, or the apps' vector base), exactly as MapLayers draws it –
 * react-map-gl finds it in place and leaves it. A `<Source>` can only add itself once the style has
 * loaded and React has rendered again, and the first tile left that much later (~0.25 s on a tablet).
 */
export function firstMapStyle(layers: readonly LayerDef[], look: BaseLook): StyleSpecification {
  const base = shownBase(layers, look)
  if (base?.vector) {
    const { sources, layers: drawn } = vectorBaseStyle(base, `s-${base.id}`, look.night, `l-${base.id}`) ?? EMPTY_STYLE
    return { ...EMPTY_STYLE, sources, layers: drawn.map((l) => ({ ...l, layout: { ...l.layout, ...vis(true) } }) as LayerSpecification) }
  }
  const raster = base ? baseRasters(base, true, look).find((r) => r.shown) : undefined
  if (!raster?.tiles) return EMPTY_STYLE
  const { id, tiles, maxzoom, paint } = raster
  return {
    ...EMPTY_STYLE,
    sources: { [`s-${id}`]: { type: 'raster', tiles, tileSize: 256, ...(maxzoom != null && { maxzoom }), ...(base?.attribution && { attribution: base.attribution }) } },
    layers: [{ id: `l-${id}`, type: 'raster', source: `s-${id}`, layout: vis(true), paint }],
  }
}
