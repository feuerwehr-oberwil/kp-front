// The Karte as a GeoJSON file (RFC 7946) for Zivilschutz, Polizei or Kanton – the «Karte
// herunterladen (GeoJSON)» row of the Rapport's PDF ▾ menu (ReportPreflight). Built on THIS
// device from the objects the Karte shows (visible Ebenen only, the screen's own filter), so it
// works offline and carries the edits not yet sent; the collection's `metadata` says so, with
// the Einsatz and the moment. Names stay in, as the screen shows them (a Trupp's «Müller H.»).
//
// What becomes what (docs/rapport.md › «The Karte as GeoJSON»):
// - symbol, placed or live vehicle, note, Form, Trupp → a Point;
// - Linie → a LineString, its attached ends where the screen draws them (resolveMapDrawings);
// - Fläche → a Polygon, ring closed and counter-clockwise;
// - Absperrkreis → a Polygon of its outline, with `radiusM`: every GIS draws a polygon, few read
//   a radius off a Point, and the number still rides along.
// Left out: photo markers (the picture is a station-login URL), live crew positions (`person`:
// personal, never part of the record), a Trupp's Spur, and what the screen derives (the pumps
// a Leitung draws, ERG rings).

import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import type { Drawing, Entity, LayerDef } from '../types'
import { appConfig } from '../config/appConfig'
import { circlePolygon } from './geo'
import { effectiveLayer } from './mapView'
import { resolveMapDrawings } from './lineAttachments'
import { symbolLegendText } from './symbols'
import { endTagPerson } from './endTagSpots'
import { formatDateTime } from './report'
import { fillTemplate } from './format'
import { downloadBlob } from './download'
import { reportFilenameHint } from './reportPdf'

/** One object's facts – the words first, then how it is drawn. Absent = not set on the object. */
export interface LageProps {
  kind: Entity['kind'] | Drawing['kind']
  /** the object's own words: a symbol's Bezeichnung, a vehicle's or a Trupp's name, a note's text */
  name?: string
  /** the legend line the printed Kroki carries – «Art · Bezeichnung · Details · Status» */
  description?: string
  /** the symbol pack's name (FireGIS) */
  symbol?: string
  shape?: Entity['shape']
  color?: string
  rotation?: number
  floor?: number
  count?: number
  /** «Gelöscht / erledigt» – when (ISO) */
  doneAt?: string
  /** a GPS position, not placed by hand */
  live?: boolean
  sizeM?: number
  // Linie
  lineNo?: number
  content?: Drawing['content']
  /** the person on the Leitung, as its end tag shows it (a Trupp's leader stands on its marker) */
  person?: string
  // Fläche (an Abschnitt)
  leiter?: string
  auftrag?: string
  hatch?: boolean
  // Absperrkreis
  radiusM?: number
}

export interface LageMetadata {
  einsatz: string
  einsatzId: string
  adresse?: string
  /** the moment this device built the file (deployment clock) */
  exportedAt: string
  /** which state the file holds – this device's, edits not yet sent included */
  stand: string
}

export type LageCollection = FeatureCollection<Geometry, LageProps> & {
  /** read by GDAL/QGIS as the layer name */
  name: string
  metadata: LageMetadata
}

export interface LageGeojsonArgs {
  entities: Entity[]
  drawings: Drawing[]
  layers: LayerDef[]
  /** `startedAt` names the file only, like the PDF's */
  incident: { id: string; title: string; address?: string | null; startedAt: string }
  exportedAt: string
}

/** Close the ring and turn it counter-clockwise (RFC 7946 §3.1.6, the right-hand rule). */
function outerRing(coords: Position[]): Position[] {
  const [first, last] = [coords[0], coords[coords.length - 1]]
  const ring = first[0] === last[0] && first[1] === last[1] ? coords : [...coords, first]
  let twiceArea = 0
  for (let i = 0; i < ring.length - 1; i++) twiceArea += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
  return twiceArea < 0 ? [...ring].reverse() : ring
}

function entityFeature(e: Entity): Feature<Geometry, LageProps> | null {
  if (e.kind === 'photo' || e.kind === 'person') return null
  if (e.kind === 'note' && !e.label?.trim()) return null
  const name = e.label?.trim() || undefined
  return {
    type: 'Feature',
    id: e.id,
    geometry: { type: 'Point', coordinates: e.coord },
    properties: {
      kind: e.kind,
      name,
      // a Trupp and a note ARE their words; the rest carry the Kroki's legend line, every detail in
      description: e.kind === 'team' || e.kind === 'note' ? name : symbolLegendText(e, 'all') ?? undefined,
      symbol: e.symbol,
      shape: e.kind === 'shape' ? e.shape ?? 'square' : undefined,
      color: e.color,
      rotation: e.rotation,
      floor: e.floor,
      count: e.count,
      doneAt: e.done?.at,
      live: e.live,
      sizeM: e.sizeM,
    },
  }
}

function drawingFeature(d: Drawing): Feature<Geometry, LageProps> | null {
  const base = { kind: d.kind, name: d.label?.trim() || undefined, color: d.color }
  if (d.kind === 'line') {
    if (d.coords.length < 2) return null
    return {
      type: 'Feature', id: d.id,
      geometry: { type: 'LineString', coordinates: d.coords },
      properties: { ...base, lineNo: d.lineNo, content: d.content, person: endTagPerson(d) },
    }
  }
  if (d.kind === 'area') {
    const ring = d.coords.length ? outerRing(d.coords) : []
    // a Polygon needs four positions with the closing one (RFC 7946 §3.1.6): A, B, A is no Fläche
    if (ring.length < 4) return null
    return {
      type: 'Feature', id: d.id,
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: { ...base, leiter: d.abschnittLeiter, auftrag: d.abschnittAuftrag, hatch: d.hatch },
    }
  }
  if (!d.coords[0] || !(d.radiusM && d.radiusM > 0)) return null
  return {
    type: 'Feature', id: d.id,
    // the last position IS the first: cos/sin of 2π leave the computed one a hair off (RFC 7946 §3.1.6)
    geometry: { type: 'Polygon', coordinates: circlePolygon(d.coords[0], d.radiusM, 64).map((r) => [...r.slice(0, -1), r[0]]) },
    properties: { ...base, radiusM: d.radiusM, hatch: d.hatch },
  }
}

/** The Karte's objects as one FeatureCollection, WGS84 `[lng, lat]`. Pure: the caller passes
 *  the moment (`exportedAt`) and what the screen shows. */
export function lageGeojson({ entities, drawings, layers, incident, exportedAt }: LageGeojsonArgs): LageCollection {
  const visible = (id: string) => layers.find((l) => l.id === id)?.visible ?? true
  // a row without a position is skipped, as the map skips it (MapMarkers) – a Linie attached to
  // one keeps its stored end
  const placed = entities.filter((e) => Array.isArray(e.coord))
  const ents = placed.filter((e) => visible(effectiveLayer(e))).map(entityFeature)
  const draws = visible(appConfig.defaults.drawingLayerId)
    ? resolveMapDrawings(drawings, placed).map(drawingFeature)
    : []
  return {
    type: 'FeatureCollection',
    name: fillTemplate(appConfig.copy.report.krokiState, { title: incident.title, at: formatDateTime(exportedAt) }),
    metadata: {
      einsatz: incident.title,
      einsatzId: incident.id,
      adresse: incident.address ?? undefined,
      exportedAt,
      stand: appConfig.copy.preflight.geojsonStand,
    },
    features: [...ents, ...draws].filter((f) => f !== null),
  }
}

/** Build the file and save it as «Karte_<Beginn>_<Stichwort>_<Adresse>.geojson» – the PDF's name. */
export function downloadLageGeojson(args: LageGeojsonArgs): void {
  const { title, address, startedAt } = args.incident
  const blob = new Blob([JSON.stringify(lageGeojson(args), null, 1)], { type: 'application/geo+json' })
  void downloadBlob(blob, `Karte_${reportFilenameHint({ title, address, startedAt }) || 'Einsatz'}.geojson`)
}
