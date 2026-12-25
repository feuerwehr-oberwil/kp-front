import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EMPTY_STYLE,
  fc,
  isRotatableSym,
  isVehicleSym,
  lineFeat,
  pathSegmentCount,
  polyFeat,
  pxPerM,
  groundShapePx,
  firstViewState,
  fitContainer,
  resumeViewState,
  shapePx,
  effectiveLayer,
  symPx,
  vis,
  nativeDrawingChromeVisible,
  lineLabelAction,
  MAP_INHERITED_FONT_FAMILY,
} from './mapView'
import { appConfig } from '../config/appConfig'
import { VEHICLE_SYMBOLS } from './symbols'
import type { Entity, LngLat } from '../types'

const ent = (over: Partial<Entity>): Entity => ({
  id: 'e', kind: 'symbol', layer: 'l', coord: [7, 47], ...over,
})

describe('EMPTY_STYLE / vis', () => {
  it('is an empty MapLibre style v8 that names our own glyphs for the basemap labels', () => {
    expect(EMPTY_STYLE).toEqual({ version: 8, glyphs: '/fonts/{fontstack}/{range}.pbf', sources: {}, layers: [] })
  })
  it('vis toggles MapLibre visibility', () => {
    expect(vis(true)).toEqual({ visibility: 'visible' })
    expect(vis(false)).toEqual({ visibility: 'none' })
  })
})

describe('nativeDrawingChromeVisible', () => {
  it('hides every native drawing label and decoration during side-by-side georeferencing', () => {
    expect(nativeDrawingChromeVisible(true, true)).toBe(false)
    expect(nativeDrawingChromeVisible(true, false)).toBe(true)
    expect(nativeDrawingChromeVisible(false, false)).toBe(false)
  })
})

describe('lineLabelAction', () => {
  it('opens only an overdue linked Trupp; every other label opens the line details', () => {
    expect(lineLabelAction('tr1', 'crit')).toEqual({ kind: 'trupp', id: 'tr1' })
    expect(lineLabelAction('tr1', 'warn')).toEqual({ kind: 'drawing' })
    expect(lineLabelAction(undefined, 'crit')).toEqual({ kind: 'drawing' })
  })
  it('answers a Ziel pick even on an overdue Trupp\'s line', () => {
    expect(lineLabelAction('tr1', 'crit', true)).toEqual({ kind: 'drawing' })
  })
})

describe('pxPerM / symPx / shapePx — world-scaled sizing', () => {
  it('pxPerM grows with zoom level', () => {
    const lat = 47
    expect(pxPerM(lat, 18)).toBeGreaterThan(pxPerM(lat, 16))
  })

  it('pxPerM is positive and finite for a normal lat/zoom', () => {
    const v = pxPerM(47, 17)
    expect(v).toBeGreaterThan(0)
    expect(Number.isFinite(v)).toBe(true)
  })

  it('symPx clamps to the [28, 48] px band', () => {
    // very low zoom → tiny → clamps up to the 28px floor
    expect(symPx('symbol', 47, 1)).toBe(28)
    // very high zoom → huge → clamps to the 48px ceiling (no ballooning)
    expect(symPx('symbol', 47, 25)).toBe(48)
  })

  it('symPx gives a vehicle its own 34px floor — its name is inside the glyph', () => {
    // the floor the owner's tablet zoom lands on: a vehicle must carry a readable name there
    expect(symPx('vehicle', 47, 1)).toBe(34)
    // and ONLY the vehicle: nothing else bakes a name in, so nothing else grows
    for (const kind of ['symbol', 'hydrant', 'command', 'area', 'mystery']) expect(symPx(kind, 47, 1)).toBe(28)
    // the ceiling is shared — a higher floor must not lift the top of the band
    expect(symPx('vehicle', 47, 25)).toBe(48)
  })

  it('symPx scales the whole band by the S/M/L mul factor', () => {
    // L (1.3×) lifts both the floor and the ceiling proportionally
    expect(symPx('symbol', 47, 1, 1.3)).toBeCloseTo(28 * 1.3)
    expect(symPx('symbol', 47, 25, 1.3)).toBeCloseTo(48 * 1.3)
    // including the vehicle's own floor
    expect(symPx('vehicle', 47, 1, 1.3)).toBeCloseTo(34 * 1.3)
  })

  it('symPx uses the per-kind metre size (vehicle bigger than hydrant at same zoom)', () => {
    // pick a zoom where the bigger kind sits above the floor
    const z = 19.5
    expect(symPx('vehicle', 47, z)).toBeGreaterThanOrEqual(symPx('hydrant', 47, z))
  })

  it('symPx falls back to 8 m for an unknown kind', () => {
    const z = 17
    expect(symPx('mystery', 47, z)).toBe(symPx('symbol', 47, z)) // both default to 8m
  })

  // hunt 24.11.2026, karte F2: a 40 m Absperrung covered 20 m of ground – the live map's zoom
  // counts 512-px tiles, and the shape was sized on the 256-px scale
  it('groundShapePx is ground-true on the live map: 40 m are 40 m of MapLibre Mercator at any zoom', () => {
    const lat = 47.5
    for (const z of [12, 18, 22]) {
      // MapLibre: world = 512 · 2^z CSS px; one metre = 1 / (2π · 6371008.8 · cos lat) Mercator units
      // (maplibre-gl src/geo/mercator_coordinate.ts · meterInMercatorCoordinateUnits)
      const perM = (512 * 2 ** z) / (2 * Math.PI * 6371008.8 * Math.cos((lat * Math.PI) / 180))
      // within 0.25 %: the tiles' Web-Mercator radius (6378137) against MapLibre's mean one (6371008.8)
      expect(Math.abs(groundShapePx(40, lat, z) / perM - 40)).toBeLessThan(0.1)
    }
  })

  it('shapePx clamps to the [24, 900] px range and defaults size to 40 m', () => {
    expect(shapePx(undefined, 47, 1)).toBe(24)
    expect(shapePx(5000, 47, 20)).toBe(900)
    // …unless the caller hands its own ceiling — a Rotation is meant to span the map, and the
    // general 900 was what stopped a long run from following the drag (lib/shapes · SHAPE_MAX_PX)
    expect(shapePx(5000, 47, 20, 12000)).toBeGreaterThan(900)
    // a defined size threads through the same scaling as the 40m default
    expect(shapePx(40, 47, 12)).toBe(shapePx(undefined, 47, 12))
  })
})

describe('symbol predicates', () => {
  it('isVehicleSym is true only for the generic vehicle symbol', () => {
    expect(isVehicleSym(ent({ symbol: appConfig.symbols.vehicleName }))).toBe(true)
    expect(isVehicleSym(ent({ symbol: 'VKF Feuer' }))).toBe(false)
    expect(isVehicleSym(ent({ kind: 'shape', symbol: appConfig.symbols.vehicleName }))).toBe(false)
  })

  it('isRotatableSym requires kind symbol + a rotatable symbol name', () => {
    expect(isRotatableSym(ent({ symbol: appConfig.symbols.vehicleName }))).toBe(true)
    expect(isRotatableSym(ent({ symbol: 'VKF Feuer' }))).toBe(false) // not rotatable
    expect(isRotatableSym(ent({ symbol: undefined }))).toBe(false)
    expect(isRotatableSym(ent({ kind: 'shape', symbol: appConfig.symbols.vehicleName }))).toBe(false)
  })
})

describe('GeoJSON feature builders', () => {
  it('fc wraps features in a FeatureCollection', () => {
    expect(fc([1, 2] as never[])).toEqual({ type: 'FeatureCollection', features: [1, 2] })
  })

  it('lineFeat builds a LineString feature with props', () => {
    const coords: LngLat[] = [[7, 47], [8, 48]]
    expect(lineFeat(coords, { color: 'red' })).toEqual({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: coords },
      properties: { color: 'red' },
    })
  })

  it('lineFeat defaults to empty props', () => {
    expect(lineFeat([[7, 47]]).properties).toEqual({})
  })

  it('polyFeat closes the ring by repeating the first coord', () => {
    const coords: LngLat[] = [[0, 0], [1, 0], [1, 1]]
    const f = polyFeat(coords)
    expect(f.geometry.type).toBe('Polygon')
    expect(f.geometry.coordinates[0]).toEqual([[0, 0], [1, 0], [1, 1], [0, 0]])
  })
})

// Consumed once per map instance. It matters on the SECOND instance: after a WebGL context loss
// the map is rebuilt, and snapping the operator back to the incident's opening framing mid-Lage
// would be its own small disaster.
describe('resumeViewState — surviving a context-loss remount', () => {
  const center: LngLat = [7.6, 47.5]

  it('uses the incident framing on a first mount (no live view yet)', () => {
    expect(resumeViewState(null, center, 17.6, 0)).toEqual({ longitude: 7.6, latitude: 47.5, zoom: 17.6, bearing: 0 })
  })

  it('resumes the live view — including a rotated bearing — on a rebuild', () => {
    const live = { center: [7.61, 47.51] as LngLat, zoom: 19.2, bearing: 142 }
    expect(resumeViewState(live, center, 17.6, 0)).toEqual({ longitude: 7.61, latitude: 47.51, zoom: 19.2, bearing: 142 })
  })

  it('keeps a zeroed live view rather than falling back to the initial one', () => {
    const live = { center: [0, 0] as LngLat, zoom: 0, bearing: 0 }
    expect(resumeViewState(live, center, 17.6, 30)).toEqual({ longitude: 0, latitude: 0, zoom: 0, bearing: 0 })
  })
})

// Born on the bare Einsatzort, the map loaded a whole screen of tiles nobody sees before it was fitted
// to the Einsatz's content and loaded the second – the opening cover waited for both.
describe('firstViewState — the frame a map is born with', () => {
  const center: LngLat = [7.6, 47.5]
  const content: LngLat[] = [[7.61, 47.52], [7.59, 47.49], [7.6, 47.5]]

  it('frames the content of the Einsatz from the first tile on, with the fit\'s own padding and zoom cap', () => {
    expect(firstViewState(null, content, center, 17.6, 0)).toMatchObject({
      bounds: [[7.59, 47.49], [7.61, 47.52]],
      fitBoundsOptions: { padding: 48, maxZoom: 18 },
    })
  })

  it('frames an Einsatz with more drawing points than a call takes arguments', () => {
    const line = Array.from({ length: 200_000 }, (_, i): LngLat => [7.5 + i / 1e6, 47.4 + i / 2e6])
    expect(firstViewState(null, line, center, 17.6, 0)).toMatchObject({ bounds: [line[0], line[199_999]] })
  })

  it('stands on the one place when all the content is there, at the opening zoom', () => {
    expect(firstViewState(null, [[7.61, 47.52], [7.61, 47.52]], center, 17.6, 0))
      .toEqual({ longitude: 7.61, latitude: 47.52, zoom: 17.6, bearing: 0 })
  })

  it('stands on the Einsatzort when there is no content', () => {
    expect(firstViewState(null, [], center, 17.6, 0)).toEqual({ longitude: 7.6, latitude: 47.5, zoom: 17.6, bearing: 0 })
  })

  it('never frames over a live view: a rebuilt map comes back where it was', () => {
    const live = { center: [7.7, 47.6] as LngLat, zoom: 19.2, bearing: 142 }
    expect(firstViewState(live, content, center, 17.6, 0)).toEqual({ longitude: 7.7, latitude: 47.6, zoom: 19.2, bearing: 142 })
  })
})

// MapLibre's own resize() does not look: at the same size it clears the canvas and ends in a moveend.
describe('fitContainer — a resize only for a container that has another size', () => {
  const map = (container: [number, number], canvas: [string, string]) => {
    const resize = vi.fn()
    fitContainer({
      getContainer: () => ({ clientWidth: container[0], clientHeight: container[1] }),
      getCanvas: () => ({ style: { width: canvas[0], height: canvas[1] } }),
      resize,
    } as unknown as Parameters<typeof fitContainer>[0])
    return resize
  }

  it('leaves a map alone that fills its container, at a fractional pixel ratio too', () => {
    expect(map([1280, 900], ['1280px', '900px'])).not.toHaveBeenCalled()
    expect(map([1023, 767], ['1023.2px', '766.8px'])).not.toHaveBeenCalled()
  })

  it('gives it the new size, also from the size MapLibre assumes for a container without one', () => {
    expect(map([1280, 900], ['400px', '300px'])).toHaveBeenCalledOnce()
    expect(map([1280, 860], ['1280px', '900px'])).toHaveBeenCalledOnce()
  })
})

// A hand-placed TLF and a live GPS TLF are the same thing to an operator; only the live ones
// were ever put on the Fahrzeuge layer, so «Fahrzeuge» ausblenden left the placed ones on screen.
describe('effectiveLayer', () => {
  it('answers Fahrzeuge for a driven vehicle whatever its stored layer says', () => {
    for (const name of ['VKF Fahrzeug', 'VKF Drehleiter', 'VKF Hubretter', 'FW Boot']) {
      expect(effectiveLayer(ent({ symbol: name, layer: 'taktisch' }))).toBe(appConfig.gps.layerId)
    }
  })

  it('leaves everything else on the layer it was stored on', () => {
    expect(effectiveLayer(ent({ symbol: 'VKF Drohne', layer: 'taktisch' }))).toBe('taktisch')
    expect(effectiveLayer(ent({ symbol: 'VKF Luefter mobil', layer: 'taktisch' }))).toBe('taktisch')
    expect(effectiveLayer(ent({ kind: 'note', layer: 'markup' }))).toBe('markup')
  })

  it('counts the same segments for the "+" handles as for the tap-the-line hit test', () => {
    // a line of n points has n-1 segments; an area closes back to the first, so it has n …
    expect(pathSegmentCount(4, false)).toBe(3)
    expect(pathSegmentCount(4, true)).toBe(4)
    // … but only once it is actually a ring — two points are still just a line
    expect(pathSegmentCount(2, true)).toBe(1)
    // nothing to insert INTO below two points
    expect(pathSegmentCount(1, false)).toBe(0)
    expect(pathSegmentCount(0, true)).toBe(0)
  })

  it('derives the vehicle set from the presets, not a hand-kept list', () => {
    // a vehicle is what carries a Fahrer — the config comment's "driven vehicles"
    expect(VEHICLE_SYMBOLS.has('VKF Fahrzeug')).toBe(true)
    expect(VEHICLE_SYMBOLS.has('Grosslüfter')).toBe(true)
    expect(VEHICLE_SYMBOLS.has('VKF Drohne')).toBe(false)
  })
})

// owner on #383 (review round 4): the Karte never zooms past the last level the visible base serves
// sharply; the Einsatz keeps 21 for precise placement
describe('baseMaxMapZoom / mapMaxZoom', () => {
  it('the Einsatz (no cap asked) reaches 21 on every base; the Karte stops at the base', async () => {
    const { mapMaxZoom } = await import('./mapView')
    for (const maxzoom of [20, 19, undefined]) expect(mapMaxZoom({ maxzoom })).toBe(21)
    expect(mapMaxZoom({ maxzoom: 20 }, false)).toBe(21)
    expect(mapMaxZoom({ maxzoom: 20 }, true)).toBe(19)
    expect(mapMaxZoom({ maxzoom: 19 }, true)).toBe(18)
  })

  it('is the base\'s last tile level drawn 1:1 — one map zoom below it on the 512 px grid', async () => {
    const { baseMaxMapZoom, MAP_MAX_ZOOM } = await import('./mapView')
    expect(baseMaxMapZoom({ maxzoom: 20 })).toBe(19) // CARTO, swissimage
    expect(baseMaxMapZoom({ maxzoom: 19 })).toBe(18) // OSM
    expect(baseMaxMapZoom({})).toBe(MAP_MAX_ZOOM) // a base that does not say keeps the old ceiling
    expect(baseMaxMapZoom(null)).toBe(MAP_MAX_ZOOM)
    expect(baseMaxMapZoom({ maxzoom: 24 })).toBe(MAP_MAX_ZOOM)
  })
})

/* Sol review of #730: `.note-pill` sets no font-family, so on the Karte it inherits MapLibre's
   stack, not Sora. A 93 px «Eingang Nord» note draws one line (27.3 px) in Chromium; measured in
   Sora (81.2 px of text in a 74.2 px measure) it was booked two lines high and could still hide
   an end tag that clears it. Widths are Chromium's, 500 12px. */
describe('noteBoxPx — a note is measured in the font the map draws it in', () => {
  const WIDTH: Record<string, Record<string, number>> = {
    map: {
      'Eingang Nord': 73.38,
      'Atemschutz-': 66.69, 'Atemschutz-Sammelplatz-': 140.04, 'Sammelplatz-': 73.35, 'Sammelplatz-Nord': 99.36,
      Nord: 26.01, 'Atemschutz-Sammelplatz-Nord': 166.05,
    },
    sora: { 'Eingang Nord': 81.19 },
  }
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

  /** noteBoxPx from a fresh module, measuring through a canvas that knows the two fonts */
  const freshNoteBoxPx = async () => {
    const ctx = { font: '', measureText(t: string) { return { width: WIDTH[this.font.includes(MAP_INHERITED_FONT_FAMILY) ? 'map' : 'sora'][t] ?? t.length * 6.4 } } }
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
    vi.resetModules()
    return (await import('./mapView')).noteBoxPx
  }

  it('a 93 px «Eingang Nord» note, just under the wrap, is one line high', async () => {
    const noteBoxPx = await freshNoteBoxPx()
    // 1.35 × 12 = 16.2 → 16 px of text, plus .38em × 2 + a 1 px border on each side
    expect(noteBoxPx({ label: 'Eingang Nord', noteW: 93 })).toEqual({ w: 93, h: 16 + 2 * 0.38 * 12 + 2 })
  })

  it('…and one px of measure less wraps it', async () => {
    const noteBoxPx = await freshNoteBoxPx()
    // 92 px − 18.8 px of chrome = 73.2 px of measure, under the text's 73.38 px
    expect(noteBoxPx({ label: 'Eingang Nord', noteW: 92 }).h).toBe(32 + 2 * 0.38 * 12 + 2)
  })

  // Sol round 2 on #730: two wraps the emulation drew differently from Chromium
  it('a trailing line break draws no line (pre-wrap): «Eingang Nord⏎» at 93 px is one line', async () => {
    const noteBoxPx = await freshNoteBoxPx()
    expect(noteBoxPx({ label: 'Eingang Nord\n', noteW: 93 }).h).toBe(16 + 2 * 0.38 * 12 + 2)
  })

  it('a line breaks after a hyphen: «Atemschutz-|Sammelplatz-|Nord» at 105 px is three lines, not a word broken into two', async () => {
    const noteBoxPx = await freshNoteBoxPx()
    // Chromium draws 59.7 px; 3 × 16.2 = 48.6 → 49 px of text
    expect(noteBoxPx({ label: 'Atemschutz-Sammelplatz-Nord', noteW: 105 }).h).toBe(49 + 2 * 0.38 * 12 + 2)
  })

  it('the stack is MapLibre\'s own, as its stylesheet sets it on the map', () => {
    const css = readFileSync(new URL('../../node_modules/maplibre-gl/dist/maplibre-gl.css', import.meta.url), 'utf8')
    const mapFont = /\.maplibregl-map\{font:[^ ]+ ([^;}]+)/.exec(css)?.[1]
    const bare = (stack: string) => stack.replace(/["']/g, '').replace(/\s*,\s*/g, ',')
    expect(mapFont && bare(mapFont)).toBe(bare(MAP_INHERITED_FONT_FAMILY))
  })
})
