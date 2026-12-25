import { Fragment, useEffect, useState } from 'react'
import type { StyleSpecification } from 'maplibre-gl'
import { Source, Layer, useMap } from 'react-map-gl/maplibre'
import type { LayerDef, LayerId, PreparedMapOverlay } from '../types'
import type { LayerData } from '../lib/layerData'
import { circlePolygon } from '../lib/geo'
import { vis, lineFeat } from '../lib/mapView'
import { isNativeApp } from '../lib/nativePlatform'
import { baseRasters, shownBase } from '../lib/baseRasters'
import { useBornStyle, useTileFade } from '../lib/useOpeningTiles'
import { useNetworkLink } from '../lib/useOnline'
import { useNightTheme } from '../lib/useNightTheme'
import { hatchImageId } from '../lib/draw'
import { POINT_ICON_SIZE_STOPS } from '../lib/mapImages'
import { prefersReducedMotion } from '../lib/reducedMotion'
import { loadLayerData, useLayerData } from '../lib/layerData'
import { LABEL_ATTRIBUTION, LABEL_MAXZOOM, LABEL_TILES, labelLayers } from '../lib/basemapLabels'
import { vectorBaseLayers } from '../lib/swissMap'

/** One prepared overlay as GeoJSON — the same object for the same overlay, so a re-render hands
 *  react-map-gl the data it already has and MapLibre is not made to re-tile it. That matters for
 *  the big ones: the region's ~15 000 underground buildings («Karte & Objekte», one overlay kept
 *  by identity in karte/useKarteOverlays) were re-sent to the worker on every pan's render without it. */
const overlayDataCache = new WeakMap<PreparedMapOverlay, ReturnType<typeof buildOverlayData>>()
function overlayData(overlay: PreparedMapOverlay) {
  let data = overlayDataCache.get(overlay)
  if (!data) { data = buildOverlayData(overlay); overlayDataCache.set(overlay, data) }
  return data
}

/** A circle's polygon, a line, or a set of outlines (each ring its own polygon, so one source
 *  carries every station object of «Karte & Objekte»). */
function buildOverlayData(overlay: PreparedMapOverlay) {
  if (overlay.kind === 'circle') {
    return { type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: circlePolygon(overlay.center, overlay.radiusM) }, properties: {} }
  }
  if (overlay.kind === 'polygons') {
    return {
      type: 'FeatureCollection' as const,
      features: overlay.rings.filter((r) => r.length >= 3).map((r) => ({
        type: 'Feature' as const,
        geometry: { type: 'Polygon' as const, coordinates: [[...r, r[0]]] },
        properties: {},
      })),
    }
  }
  return lineFeat(overlay.coords)
}

/** how long a `fadeIn` overlay takes to reach its opacity — the Karte's markers arrive at the
 *  same pace (lib/karte/arrival) */
const FADE_IN_MS = 280

/** The fill + line pair of a circle / polygons overlay. A polygons overlay with `fadeIn` mounts
 *  transparent and reaches its opacity over FADE_IN_MS on the next frame, carried by MapLibre's
 *  paint transition — «Karte & Objekte»'s outlines, which answer a viewport fetch well after the
 *  map stands (owner, 20.10.2026: «subtle motion for what arrives»). Rings added later (a pan's
 *  new area) change the SOURCE, not the layer, so they never fade; a layer toggled off and on in
 *  Ebenen fades again, which is the same arrival. Reduced motion: MapLibre has no media query, so
 *  the pair asks (lib/reducedMotion) and mounts opaque. */
function FilledOverlay({ overlay, visible }: { overlay: Extract<PreparedMapOverlay, { kind: 'circle' | 'polygons' }>; visible: boolean }) {
  const fade = overlay.kind === 'polygons' && !!overlay.fadeIn && !prefersReducedMotion()
  const [shown, setShown] = useState(!fade)
  useEffect(() => {
    if (shown) return
    const f = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(f)
  }, [shown])
  const k = shown ? 1 : 0
  const transition = fade ? { duration: FADE_IN_MS } : undefined
  const minzoom = overlay.kind === 'polygons' && overlay.minzoom != null ? { minzoom: overlay.minzoom } : {}
  return (
    <>
      <Layer
        id={`l-${overlay.id}-fill`}
        source={`s-${overlay.id}`}
        type="fill"
        {...minzoom}
        layout={vis(visible)}
        // a hatched overlay paints the Schraffur tile of its colour (registered on demand by
        // MapImages' missing-image resolver, like a hatched Fläche). No antialiasing: the
        // rings are adjacent tiles, and antialiased edges drew a seam along every one.
        paint={{
          ...(overlay.kind === 'polygons' && overlay.hatch
            ? { 'fill-pattern': hatchImageId(overlay.color), 'fill-opacity': (overlay.fillOpacity ?? 1) * k, 'fill-antialias': false }
            : { 'fill-color': overlay.color, 'fill-opacity': (overlay.fillOpacity ?? 0.08) * k }),
          ...(transition ? { 'fill-opacity-transition': transition } : {}),
        }}
      />
      <Layer
        id={`l-${overlay.id}-line`}
        source={`s-${overlay.id}`}
        type="line"
        {...minzoom}
        layout={vis(visible)}
        paint={{
          'line-color': overlay.color,
          'line-opacity': (overlay.lineOpacity ?? 0.5) * k,
          'line-width': overlay.lineWidth ?? 2,
          // an outline is solid unless it asks otherwise; a circle keeps its dashes
          ...(overlay.kind === 'circle' || overlay.lineDasharray
            ? { 'line-dasharray': overlay.lineDasharray ?? [2, 2.5] }
            : {}),
          ...(transition ? { 'line-opacity-transition': transition } : {}),
        }}
      />
    </>
  )
}

interface Props {
  layers: LayerDef[]
  preparedOverlays: PreparedMapOverlay[]
  isVisible: (id: LayerId) => boolean
  mapReady: boolean
  /** the map is mounted under the opening cover (lib/bootCover) – lib/useOpeningTiles */
  underCover?: boolean
  /** the style the map was constructed with, when it holds a base already – lib/useOpeningTiles */
  bornStyle?: StyleSpecification
}

/**
 * The raster/vector basemap + overlay layer stack: radio base rasters, canton WMS
 * overlays, local Leitungskataster GeoJSON (point/line), and the prepared incident
 * overlays (zones / circles). Pure MapLibre source/layer config driven by `layers`.
 */
export function MapLayers({ layers, preparedOverlays, isVisible, mapReady, underCover = false, bornStyle }: Props) {
  const map = useMap().current?.getMap()
  const tileFade = useTileFade(map, underCover)
  const online = useNetworkLink()
  const night = useNightTheme()
  const look = { isVisible, online, night, tileFade }
  const baseLayers = layers.filter((l) => l.base)
  const base = shownBase(layers, look)
  useBornStyle(map, bornStyle, baseLayers.flatMap((b) => baseRasters(b, b === base, look)))
  /* The GeoJSON overlays (Leitungskataster) are fetched by the app, not by MapLibre: the Ebenen
     row has to be able to say how far a multi-megabyte Leitungen file has got (lib/layerData),
     and a source pointed at the URL would download it a second time inside the worker. Started
     from an effect while the layer is on, so a layer nobody switched on is never fetched. */
  const vectorLayers = layers.filter((l) => !l.base && l.geojson && isVisible(l.id))
  const loads = useLayerData()
  // ⚠️ JSON, not a comma list (hunt 24.11.2026, karte F7): an offline crop's URL carries
  // «bbox=w,s,e,n», and splitting on commas asked for «bbox=w» plus three relative URLs – the
  // stored crop was never read and the hydrants stayed dark offline
  const vectorKeys = JSON.stringify(vectorLayers.map((l) => [l.id, l.geojson as string]))
  useEffect(() => {
    for (const [id, url] of JSON.parse(vectorKeys) as [string, string][]) loadLayerData(id, url)
  }, [vectorKeys])
  return (
    <>
      {/* base layers (radio). In night mode a light street base swaps to its dark variant
          (Carto Dark Matter) for a real dark map; bases without a dark variant get a gentle dim
          instead (satellite + already-dark bases are left untouched). */}
      {baseLayers.map((b) => {
        const visible = b === base
        // a vector base (the phone apps) has its own night colours and is sharp from one zoom level,
        // with or without a network: one stable source, the colour of the area abroad below it
        if (b.vector) {
          const [abroad, ...drawn] = vectorBaseLayers(`s-${b.id}`, `l-${b.id}`, night)
          return (
            <Fragment key={b.id}>
              <Layer {...abroad} layout={vis(visible)} />
              <Source id={`s-${b.id}`} type="vector" tiles={b.tiles} maxzoom={b.maxzoom} attribution={b.attribution}>
                {drawn.map((l) => <Layer key={l.id} {...l} layout={{ ...l.layout, ...vis(visible) }} />)}
              </Source>
            </Fragment>
          )
        }
        return (
          <Fragment key={b.id}>
            {baseRasters(b, visible, look).map((r) => (
              <Source key={r.id} id={`s-${r.id}`} type="raster" tiles={r.tiles} tileSize={256} maxzoom={r.maxzoom} attribution={b.attribution}>
                <Layer id={`l-${r.id}`} type="raster" layout={vis(r.shown)} paint={r.paint} />
              </Source>
            ))}
            {/* the names over an unlabelled raster, day and night alike (lib/basemapLabels). Same
                stable-source rule as above; the `l-base…` ids keep them in keepBaseBelowDrawings. */}
            {b.labels && (
              <Source id={`s-${b.id}-labels`} type="vector" tiles={LABEL_TILES} maxzoom={LABEL_MAXZOOM} attribution={LABEL_ATTRIBUTION}>
                {labelLayers(`s-${b.id}-labels`, `l-${b.id}-labels`, night).map((l) => (
                  <Layer key={l.id} {...l} layout={{ ...l.layout, ...vis(visible) }}
                    paint={{ ...l.paint, 'text-opacity': (b.opacity ?? 100) / 100 }} />
                ))}
              </Source>
            )}
          </Fragment>
        )
      })}

      {/* overlay raster layers (e.g. canton WMS) — above base, below zones/markers */}
      {layers.filter((l) => !l.base && l.tiles).map((o) => (
        <Source key={o.id} id={`s-${o.id}`} type="raster" tiles={o.tiles} tileSize={256} maxzoom={o.maxzoom} attribution={o.attribution}>
          <Layer id={`l-${o.id}`} type="raster" layout={vis(isVisible(o.id) && (online || !isNativeApp()))} paint={{ 'raster-opacity': (o.opacity ?? 100) / 100, ...tileFade }} />
        </Source>
      ))}

      {/* vector overlays from local GeoJSON (Leitungskataster). Mounted only once the app has
          the collection in hand (lib/layerData), which is also when the Ebenen row stops
          reporting progress — an empty or failed file draws nothing and says so in its row. */}
      {vectorLayers.map((o) => [o, loads.get(o.id)] as const)
        .filter((pair): pair is [LayerDef, Extract<LayerData, { state: 'ready' }>] => pair[1]?.state === 'ready')
        .map(([o, load]) => (
        <Source key={o.id} id={`s-${o.id}`} type="geojson" data={load.data} attribution={o.attribution}>
          {o.vectorKind === 'point' && o.symbol ? (
            <Layer
              id={`l-${o.id}`}
              type="symbol"
              layout={{
                'icon-image': night && o.nightColor ? `icon-${o.id}-night` : `icon-${o.id}`,
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                // the plate (lib/mapImages · onPlate) reads ≈ 14 px from z16 on – the street scale
                // of an Einsatz – and ≈ 9 px at z15 and below (owner, 30.11.2026: at ≈ 24 px the
                // hydrants covered the streets; the plate itself is the pick of UX journeys,
                // 25.11.2026 · B2·52, when the bare symbol at ≈ 10 px did not read as a hydrant)
                'icon-size': ['interpolate', ['linear'], ['zoom'], ...POINT_ICON_SIZE_STOPS],
              }}
              paint={{ 'icon-opacity': (o.opacity ?? 100) / 100 }}
            />
          ) : o.vectorKind === 'point' ? (
            <Layer
              id={`l-${o.id}`}
              type="circle"
              paint={{
                'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 2, 17, 4, 20, 7],
                'circle-color': (night && o.nightColor) || o.color || '#e23',
                'circle-opacity': (o.opacity ?? 100) / 100,
                'circle-stroke-color': '#fff',
                'circle-stroke-width': 1.2,
              }}
            />
          ) : (
            <Layer
              id={`l-${o.id}`}
              type="line"
              layout={{ 'line-cap': 'round', 'line-join': 'round' }}
              paint={{
                'line-color': (night && o.nightColor) || o.color || '#39f',
                'line-opacity': (o.opacity ?? 100) / 100,
                'line-width': ['interpolate', ['linear'], ['zoom'], 14, 0.6, 17, 1.6, 20, 4],
              }}
            />
          )}
        </Source>
      ))}

      {/* hold overlay sources/layers until the style is loaded, else MapLibre logs
          "missing required property source" when a Layer mounts before its Source */}
      {mapReady && preparedOverlays.map((overlay) => (
        <Source
          key={overlay.id}
          id={`s-${overlay.id}`}
          type="geojson"
          data={overlayData(overlay)}
        >
          {overlay.kind === 'circle' || overlay.kind === 'polygons' ? (
            <FilledOverlay overlay={overlay} visible={isVisible(overlay.layer)} />
          ) : (
            <Layer
              id={`l-${overlay.id}`}
              source={`s-${overlay.id}`}
              type="line"
              layout={vis(isVisible(overlay.layer))}
              paint={{
                'line-color': overlay.color,
                'line-width': overlay.width ?? 3,
                'line-dasharray': overlay.dasharray ?? [1.5, 1.2],
              }}
            />
          )}
        </Source>
      ))}
    </>
  )
}
