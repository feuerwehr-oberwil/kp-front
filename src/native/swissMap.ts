// The app's lib/swissMap (scripts/native-build · twins): the street base is swisstopo's official
// base map, as vector tiles with our own drawing rules (owner, 24.12.2026: «swisstopo, always»).
//
//   · The same tiles come from swisstopo online and from the station's copy on the device
//     (lib/native/basemapSync), so the map looks the same with and without a network.
//   · No swisstopo font or icon: the names are set in our own Noto Sans (lib/basemapLabels · MAP_GLYPHS).
//   · The tiles end at the border: the country is laid on a ground of its own colour, so abroad does
//     not look like an empty field, and a station abroad keeps CARTO.
import type { ExpressionSpecification, FillLayerSpecification, FilterSpecification, LayerSpecification, LineLayerSpecification, SymbolLayerSpecification } from 'maplibre-gl'
import type * as Browser from '../lib/swissMap'
import { deploymentDefaultCenter } from '../lib/deploymentConfig'
import { MAP_GLYPHS } from '../lib/basemapLabels'
import { VECTOR_TILE_MAX_ZOOM } from '../lib/offlineTiles'

const TILES = 'https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/{z}/{x}/{y}.pbf'

/** A station without a position is taken as Swiss, like the app's own fallback centre. */
function inSwitzerland(): boolean {
  const at = deploymentDefaultCenter()
  return !at || (at[0] > 5.9 && at[0] < 10.6 && at[1] > 45.8 && at[1] < 47.9)
}

export const streetBase: typeof Browser.streetBase = (carto) => inSwitzerland()
  ? {
      ...carto, label: 'swisstopo', tiles: [TILES], nightTiles: undefined, labels: undefined,
      vector: true, maxzoom: VECTOR_TILE_MAX_ZOOM, attribution: '© swisstopo',
    }
  : carto

const DAY = {
  abroad: '#e9e6e1', ground: '#fbf8f3', wood: '#dcebd0', green: '#eaf1dc', ice: '#e6f0f3', rock: '#ece8e1', public: '#f6ecec',
  parking: '#f0ede7', water: '#cfe5ea', waterText: '#4c7f8f', building: '#f1e6d6', buildingEdge: '#dccbb4',
  roadEdge: '#d5c8b7', mainRoad: '#fdf0a8', road: '#ffffff', path: '#b9ab98', rail: '#b8b2ab', power: '#c9c3bb',
  border: '#c9b6cf', street: '#5f5a53', house: '#8a6f4c', place: '#3d3a36', field: '#8f887e', poi: '#6d6a76',
}
const NIGHT: typeof DAY = {
  abroad: '#0b0d0f', ground: '#15181c', wood: '#1b2420', green: '#191f1d', ice: '#1e262b', rock: '#1d2023', public: '#1f1d22',
  parking: '#1c2024', water: '#1d2b36', waterText: '#7fa6b8', building: '#2a2f36', buildingEdge: '#3d444d',
  roadEdge: '#0f1114', mainRoad: '#5a5236', road: '#3a414a', path: '#4b525b', rail: '#444a52', power: '#383e46',
  border: '#5a4b62', street: '#b9c1ca', house: '#a3937a', place: '#e3e7ec', field: '#7d858e', poi: '#98a0ad',
}

const MAIN = ['primary', 'secondary', 'tertiary']
const MOTORWAY = ['motorway', 'trunk']
const STREETS = [...MOTORWAY, ...MAIN, 'minor', 'service']
const RAILS = ['rail', 'transit']
const WAYS = ['track', 'path', 'footway', 'trail', 'via_ferrata']
const LIFTS = ['aerialway_transportation', 'aerialway_goods', 'cable_car', 'chair_lift', 'drag_lift', 'gondola', 'ferry', 'car_ferry']

type Rule = ExpressionSpecification
/** A map layer with its tile layer as `layer`; the source comes later. */
type Drawn<L> = L extends unknown ? Omit<L, 'source' | 'source-layer'> & { layer: string } : never
const cls: Rule = ['get', 'class']
const is = (field: string, ...values: (string | number)[]): Rule => ['in', ['get', field], ['literal', values]]
const not = (rule: Rule): Rule => ['!', rule]
const all = (...rules: Rule[]): FilterSpecification => ['all', ...rules]
/** One value per class of way, `other` for the rest. */
const byClass = (motorway: number, main: number, other: number): Rule => ['match', cls, MOTORWAY, motorway, MAIN, main, other]
/** Values at zoom levels, straight between them. */
const zoomed = (...stops: (number | Rule)[]): Rule => ['interpolate', ['linear'], ['zoom'], ...stops] as Rule
/** A width that keeps its size on the ground from zoom 13 up (each level doubles it). */
const onGround = (...stops: (number | Rule)[]): Rule => ['interpolate', ['exponential', 2], ['zoom'], ...stops] as Rule

const bridge = is('brunnel', 'bridge')
const tunnel = is('brunnel', 'tunnel')
const ground = not(is('brunnel', 'bridge', 'tunnel'))
const street = is('class', ...STREETS)
// about 11, 7.5 and 5.5 metres
const streetWidth = onGround(5, byClass(0.8, 0.4, 0.2), 10, byClass(2, 1.1, 0.4), 13, byClass(3, 1.8, 1), 20, byClass(220, 150, 110))
const streetEdge = onGround(5, byClass(1, 0.6, 0.3), 10, byClass(3, 1.8, 0.6), 13, byClass(4.4, 3, 2), 20, byClass(228, 158, 116))
const houses = not(is('class', 'covered_bridge', 'underground', 'coverage'))

/** Bottom to top. `source` and the id prefix are added by `vectorBaseLayers`. */
function rules(c: typeof DAY) {
  const text = (color: string, width = 1.4) => ({ 'text-color': color, 'text-halo-color': c.ground, 'text-halo-width': width })
  const name = ['get', 'name:latin'] satisfies Rule
  const regular = ['NotoSans-Regular']
  const bold = ['NotoSans-Bold']
  const streetFill = { 'line-color': ['match', cls, [...MOTORWAY, ...MAIN], c.mainRoad, c.road] satisfies Rule, 'line-width': streetWidth }
  const streetEdges = { 'line-color': c.roadEdge, 'line-width': streetEdge }
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const
  const way = { 'line-color': c.path, 'line-width': zoomed(12, 0.5, 15, ['match', cls, 'track', 1.6, 1.1], 18, ['match', cls, 'track', 4, 2.4]) }
  const railWidth = zoomed(8, 0.5, 13, 1.1, 16, 1.8, 19, 3)
  return [
    { id: 'country', type: 'fill', layer: 'administrative_unit', filter: all(is('class', 'country'), is('iso_a2', 'CH', 'LI')), paint: { 'fill-color': c.ground } },
    { id: 'wood', type: 'fill', layer: 'landcover', filter: is('class', 'wood'), paint: { 'fill-color': c.wood } },
    { id: 'green', type: 'fill', layer: 'landcover', filter: is('subclass', 'park', 'allotments', 'vineyard', 'orchard', 'plant_nursery', 'golf_course', 'swamp'), paint: { 'fill-color': c.green } },
    { id: 'ice', type: 'fill', layer: 'landcover', filter: is('class', 'ice'), paint: { 'fill-color': c.ice } },
    { id: 'rock', type: 'fill', layer: 'landcover', filter: is('class', 'rock', 'sand'), paint: { 'fill-color': c.rock } },
    { id: 'grounds', type: 'fill', layer: 'landuse', filter: is('class', 'pitch', 'sports', 'cemetery', 'camp_site', 'caravan_site', 'zoo', 'recreation', 'horse_racing', 'swimming_pool'), paint: { 'fill-color': c.green } },
    { id: 'public', type: 'fill', layer: 'landuse', filter: is('class', 'school', 'college', 'university', 'hospital'), paint: { 'fill-color': c.public } },
    { id: 'parking', type: 'fill', layer: 'landuse', filter: is('class', 'parking'), paint: { 'fill-color': c.parking } },
    { id: 'airfield', type: 'fill', layer: 'aeroway', filter: is('class', 'runway', 'taxiway', 'apron'), paint: { 'fill-color': c.parking } },
    { id: 'water', type: 'fill', layer: 'water', paint: { 'fill-color': c.water } },
    {
      id: 'stream', type: 'line', layer: 'waterway', filter: is('class', 'river', 'stream', 'canal', 'ditch'), layout: round,
      paint: { 'line-color': c.water, 'line-width': zoomed(6, 0.6, 12, 1.2, 15, ['interpolate', ['linear'], ['get', 'width'], 1, 1.8, 10, 6], 19, ['interpolate', ['linear'], ['get', 'width'], 1, 4, 10, 16]) },
    },
    { id: 'border', type: 'line', layer: 'boundary', filter: ['all', ['<=', ['get', 'admin_level'], ['step', ['zoom'], 4, 11, 8]], not(is('maritime', 1))], paint: { 'line-color': c.border, 'line-width': zoomed(6, ['match', ['get', 'admin_level'], 2, 1.4, 0.7], 16, ['match', ['get', 'admin_level'], 2, 3, 1.6]), 'line-dasharray': [4, 2] } },

    { id: 'tunnel', type: 'line', layer: 'transportation', filter: all(tunnel, is('class', ...STREETS, ...RAILS)), paint: { 'line-color': c.roadEdge, 'line-width': zoomed(8, 0.6, 13, 1.6, 17, 6), 'line-dasharray': [2, 1.5] } },
    { id: 'rail', type: 'line', layer: 'transportation', minzoom: 8, filter: all(ground, is('class', ...RAILS)), paint: { 'line-color': c.rail, 'line-width': railWidth } },
    { id: 'way', type: 'line', layer: 'transportation', minzoom: 12, filter: all(ground, is('class', ...WAYS), not(is('subclass', 'steps'))), paint: { ...way, 'line-dasharray': [3, 1.2] } },
    { id: 'steps', type: 'line', layer: 'transportation', minzoom: 14, filter: is('subclass', 'steps'), paint: { 'line-color': c.path, 'line-width': zoomed(14, 1.6, 18, 6), 'line-dasharray': [0.5, 0.35] } },
    { id: 'street-works', type: 'line', layer: 'transportation', minzoom: 12, filter: ['in', '_construction', cls], paint: { 'line-color': c.path, 'line-width': zoomed(12, 0.8, 18, 5), 'line-dasharray': [1.5, 1.5] } },
    { id: 'street-edge', type: 'line', layer: 'transportation', filter: all(ground, street), layout: round, paint: streetEdges },
    { id: 'street', type: 'line', layer: 'transportation', filter: all(ground, street), layout: round, paint: streetFill },

    { id: 'house', type: 'fill', layer: 'building', minzoom: 13, filter: houses, paint: { 'fill-color': c.building } },
    { id: 'house-edge', type: 'line', layer: 'building', minzoom: 15, filter: houses, paint: { 'line-color': c.buildingEdge, 'line-width': zoomed(15, 0.5, 19, 1.4) } },
    { id: 'platform', type: 'fill', layer: 'construct', minzoom: 14, paint: { 'fill-color': c.parking } },

    { id: 'bridge-edge', type: 'line', layer: 'transportation', filter: all(bridge, street), paint: streetEdges },
    { id: 'bridge', type: 'line', layer: 'transportation', filter: all(bridge, street), paint: streetFill },
    { id: 'bridge-rail', type: 'line', layer: 'transportation', minzoom: 8, filter: all(bridge, is('class', ...RAILS)), paint: { 'line-color': c.rail, 'line-width': railWidth } },
    { id: 'bridge-way', type: 'line', layer: 'transportation', minzoom: 12, filter: all(bridge, is('class', ...WAYS), not(is('subclass', 'steps'))), paint: way },
    { id: 'lift', type: 'line', layer: 'transportation', minzoom: 11, filter: is('class', ...LIFTS), paint: { 'line-color': c.rail, 'line-width': 1.2, 'line-dasharray': [6, 3] } },
    { id: 'power', type: 'line', layer: 'building_ln', minzoom: 13, filter: is('class', 'power_line'), paint: { 'line-color': c.power, 'line-width': 1.2 } },

    { id: 'field-name', type: 'symbol', layer: 'area_name', minzoom: 15, filter: all(is('subclass', 'field'), ['==', ['geometry-type'], 'Point']), layout: { 'text-field': name, 'text-font': regular, 'text-size': 12, 'text-letter-spacing': 0.05 }, paint: text(c.field) },
    { id: 'house-number', type: 'symbol', layer: 'housenumber', minzoom: 16.5, layout: { 'text-field': ['get', 'housenumber'], 'text-font': regular, 'text-size': zoomed(16.5, 10, 19, 14), 'text-padding': 1 }, paint: text(c.house, 1) },
    { id: 'poi-name', type: 'symbol', layer: 'poi', minzoom: 15, filter: all(['has', 'name:latin'], is('class', 'school', 'college', 'university', 'hospital', 'place_of_worship', 'castle', 'sports_centre', 'swimming_pool', 'zoo', 'cemetery')), layout: { 'text-field': name, 'text-font': regular, 'text-size': zoomed(15, 11, 18, 13), 'text-max-width': 8 }, paint: text(c.poi) },
    { id: 'station-name', type: 'symbol', layer: 'poi', minzoom: 13, filter: all(['has', 'name:latin'], is('subclass', 'railway_station')), layout: { 'text-field': name, 'text-font': bold, 'text-size': zoomed(13, 11, 18, 14), 'text-max-width': 8 }, paint: text(c.poi) },
    { id: 'stream-name', type: 'symbol', layer: 'waterway', minzoom: 12, filter: ['has', 'name:latin'], layout: { 'text-field': name, 'text-font': regular, 'text-size': 12, 'symbol-placement': 'line', 'symbol-spacing': 400 }, paint: text(c.waterText) },
    { id: 'water-name', type: 'symbol', layer: 'water_name', minzoom: 8, filter: ['==', ['geometry-type'], 'Point'], layout: { 'text-field': name, 'text-font': regular, 'text-size': 13 }, paint: text(c.waterText) },
    { id: 'peak-name', type: 'symbol', layer: 'mountain_peak', minzoom: 11, layout: { 'text-field': name, 'text-font': regular, 'text-size': 12 }, paint: text(c.field) },
    { id: 'way-name', type: 'symbol', layer: 'transportation_name', minzoom: 16, filter: is('class', ...WAYS), layout: { 'text-field': name, 'text-font': regular, 'text-size': zoomed(16, 11, 19, 14), 'symbol-placement': 'line', 'symbol-spacing': 350 }, paint: text(c.street) },
    { id: 'street-name', type: 'symbol', layer: 'transportation_name', minzoom: 13.5, filter: street, layout: { 'text-field': ['coalesce', name, ['match', cls, MOTORWAY, ['get', 'ref'], '']], 'text-font': regular, 'text-size': zoomed(13.5, 11, 16, 13, 19, 17), 'symbol-placement': 'line', 'symbol-spacing': 350 }, paint: text(c.street) },
    { id: 'quarter-name', type: 'symbol', layer: 'place', minzoom: 12, maxzoom: 17, filter: is('class', 'neighbourhood', 'hamlet', 'isolated_dwelling', 'suburb', 'quarter'), layout: { 'text-field': name, 'text-font': regular, 'text-size': zoomed(12, 11, 16, 14), 'text-max-width': 8 }, paint: text(c.place) },
    { id: 'town-name', type: 'symbol', layer: 'place', maxzoom: 16, filter: is('class', 'city', 'town', 'village'), layout: { 'text-field': name, 'text-font': bold, 'text-size': zoomed(6, ['match', cls, 'city', 14, 10], 13, ['match', cls, 'city', 24, 'town', 18, 15]), 'text-max-width': 8, 'symbol-sort-key': ['get', 'rank'] }, paint: text(c.place, 1.8) },
  ] satisfies Drawn<FillLayerSpecification | LineLayerSpecification | SymbolLayerSpecification>[]
}

export const vectorBaseLayers: typeof Browser.vectorBaseLayers = (source, idPrefix, night) => {
  const c = night ? NIGHT : DAY
  return [
    { id: `${idPrefix}-abroad`, type: 'background', paint: { 'background-color': c.abroad } },
    ...rules(c).map(({ id, layer, ...rule }) => ({ ...rule, id: `${idPrefix}-${id}`, source, 'source-layer': layer }) as LayerSpecification),
  ]
}

export const vectorBaseStyle: typeof Browser.vectorBaseStyle = (base, source, night, idPrefix = source) => base?.vector && base.tiles
  ? {
      version: 8,
      glyphs: MAP_GLYPHS,
      sources: { [source]: { type: 'vector', tiles: base.tiles, maxzoom: base.maxzoom, attribution: base.attribution } },
      layers: vectorBaseLayers(source, idPrefix, night),
    }
  : null
