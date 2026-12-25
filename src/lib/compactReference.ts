/**
 * The station's large files in columns, read back to exactly what they are: the Leitungen layers, the
 * address and building registers and the outline sets go out in less than half the bytes that way
 * (backend app/compact_reference, which names the numbers and writes them).
 *
 * A read asks with `form=c1` and hands the answer to `plainReference`, which knows columns by their
 * `compact` key and gives everything else back untouched – so an older server, which ignores the
 * parameter, and a file the columns cannot say exactly are read the same way.
 *
 * ⚠️ `backend/tests/fixtures/compact_reference.json` holds both halves together: this side reads its
 * columns to exactly its plain answers. A coordinate is a whole number of 10^-scale degrees, and
 * dividing gives the very number the decimal text would have parsed to.
 */

import { onLinkPage } from './linkMode'

export const COMPACT_FORM = 'c1'

/** Each distinct value once, and per row which one it is. */
interface Column<T> { d: T[]; i: number[] }
/** Whole-number steps x, y, x, y … from the pair before, in units of 10^-scale. */
interface Steps { scale: number; c: number[] }
type Position = [number, number]
type Nested = Position | Nested[]

interface CompactGeometry extends Steps { compact: 'geometry/1'; type: string; n: number[] }
interface CompactGeo extends Steps {
  compact: 'geo/1'
  head: Record<string, unknown>
  f: { geometry: { type: string } }[]
  i: number[]
  n: number[]
}
interface CompactAddresses extends Steps {
  compact: 'addresses/1'
  street: Column<string>
  number: string[]
  postal: Column<string>
  place: Column<string>
}
interface CompactBuildings {
  compact: 'buildings/1'
  egid: number[]
  gwr: Record<string, Column<unknown>>
  plants: Column<unknown>
  entrances: Steps & { count: number[]; street: Column<string>; number: (string | null)[]; place: Column<string> }
}
type Compact = CompactGeometry | CompactGeo | CompactAddresses | CompactBuildings

/** Columns name their layout (`geo/1`). Any other `compact` is a plain file's own member. */
const isCompact = (v: unknown): v is Compact =>
  !!v && typeof v === 'object' && 'compact' in v && typeof v.compact === 'string' && /^\w+\/\d+$/.test(v.compact)

/** The points of `steps`, one after the other. */
function pointReader({ scale, c }: Steps): () => Position {
  const unit = 10 ** scale
  let at = 0, x = 0, y = 0
  return () => {
    x += c[at++]
    y += c[at++]
    return [x / unit, y / unit]
  }
}

/** How deep `coordinates` nests around its points, per geometry type. */
const DEPTH: Record<string, number> = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 }

/** The next geometry's `coordinates`: `count` says how long each list around the points is. */
function nested(depth: number, count: () => number, point: () => Position): Nested {
  if (depth === 0) return point()
  const out = new Array<Nested>(count())
  for (let k = 0; k < out.length; k++) out[k] = nested(depth - 1, count, point)
  return out
}

function geometryReader(columns: Steps & { n: number[] }): (type: string) => Nested {
  const point = pointReader(columns)
  let at = 0
  return (type) => nested(DEPTH[type], () => columns.n[at++], point)
}

function features({ head, f, i, ...columns }: CompactGeo) {
  const next = geometryReader(columns)
  return {
    ...head,
    // the parts features share stay shared: the map only reads them
    features: i.map((k) => ({ ...f[k], geometry: { ...f[k].geometry, coordinates: next(f[k].geometry.type) } })),
  }
}

function addresses({ compact: _, street, number, postal, place, scale, c, ...rest }: CompactAddresses) {
  const point = pointReader({ scale, c })
  return { ...rest, rows: number.map((nr, k) => [street.d[street.i[k]], nr, postal.d[postal.i[k]], place.d[place.i[k]], ...point()]) }
}

function buildings({ compact: _, egid, gwr, plants, entrances, ...rest }: CompactBuildings) {
  const point = pointReader(entrances)
  const { count, street, number, place } = entrances
  const facts = Object.entries(gwr)
  let id = 0, door = 0
  const rows = Object.fromEntries(egid.map((step, k) => {
    id += step
    const doors = Array.from({ length: count[k] }, () => {
      const name = street.d[street.i[door]], nr = number[door]
      return [...point(), nr === null ? name : `${name} ${nr}`, place.d[place.i[door++]]]
    })
    return [String(id), { gwr: Object.fromEntries(facts.map(([field, column]) => [field, column.d[column.i[k]]])), entrances: doors, plants: plants.d[plants.i[k]] }]
  }))
  return { ...rest, rows }
}

/** What an answer says, whichever way it was written. The caller still checks the shape, as it does
 *  for a plain answer. Throws for columns a later server might write. */
export function plainReference(answer: unknown): unknown {
  if (!isCompact(answer)) return answer
  switch (answer.compact) {
    case 'geometry/1': return { type: answer.type, coordinates: geometryReader(answer)(answer.type) }
    case 'geo/1': return features(answer)
    case 'addresses/1': return addresses(answer)
    case 'buildings/1': return buildings(answer)
    default: throw new Error('unknown columns')
  }
}

// --- the layers of the map -------------------------------------------------------------------------

/** The address a map layer is fetched and kept under; any other file keeps its own. */
export const layerFileUrl = (url: string): string =>
  /\/api\/reference\/geo(?::|%3A)/i.test(url) ? `${url}${url.includes('?') ? '&' : '?'}form=${COMPACT_FORM}` : url

/** The whole layer that an Einsatz's cut-out (`?bbox=`) is taken from. */
const wholeLayer = (url: string): string => url.replace(/[?&]bbox=[^&]*/, '')

/** Every address this device may hold the layer under, the best one first. The whole layer in columns
 *  comes before a cut-out: a device that has it asks for it again at every Einsatz and for no cut-out
 *  any more (`layerWarmUrl`), so its cut-outs are older. The plain ones are what a build
 *  without the columns kept. */
const layerAddresses = (url: string): string[] =>
  [...new Set([layerFileUrl(wholeLayer(url)), layerFileUrl(url), url, wholeLayer(url)])]

/** This device's copy of a map layer, whichever it has. A link's guest has none: the copies are the
 *  signed-in account's, and the server may refuse them to the link (public/sw-media-cache.js). */
export async function heldLayerFile(url: string, options?: MultiCacheQueryOptions): Promise<Response | undefined> {
  if (onLinkPage()) return undefined
  for (const address of layerAddresses(url)) {
    const held = await caches.match(address, options)
    if (held) return held
  }
}

/** A map layer's file. Without a network it is the copy this device has, which may be another one than
 *  the one asked for. Read from the store, never asked for again: a network that comes back in that
 *  moment would send the larger plain form as well. */
export async function fetchLayerFile(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(layerFileUrl(url), init)
  } catch (error) {
    // no store at all (a page without https) is no copy either
    const held = init?.signal?.aborted ? undefined : await heldLayerFile(url).catch(() => undefined)
    if (held) return held
    throw error
  }
}

/** What an Einsatz downloads so that this layer opens offline: the whole layer where this device
 *  holds it already – the server says «unchanged», or sends the new one – else its cut-out. Every new
 *  Einsatzort used to fetch the cut-outs beside the whole layers (1.6 MB for a station's nine). */
export async function layerWarmUrl(whole: string, cut: string): Promise<string> {
  const held = await Promise.resolve(globalThis.caches?.match(layerFileUrl(whole))).catch(() => undefined)
  return layerFileUrl(held ? whole : cut)
}
