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

const isCompact = (v: unknown): v is Compact => !!v && typeof v === 'object' && 'compact' in v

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

/** A map layer's file. Without a network the worker answers from what it holds – and that may still be
 *  the plain copy a build before 25.12.2026 kept, so the plain address is the second try. */
export async function fetchLayerFile(url: string, init?: RequestInit): Promise<Response> {
  const compact = layerFileUrl(url)
  try {
    return await fetch(compact, init)
  } catch (error) {
    if (compact === url || init?.signal?.aborted) throw error
    return fetch(url, init)
  }
}

/** This device's copy of a map layer, in either form. */
export const heldLayerFile = async (url: string, options?: MultiCacheQueryOptions): Promise<Response | undefined> =>
  await caches.match(layerFileUrl(url), options) ?? (layerFileUrl(url) === url ? undefined : caches.match(url, options))
