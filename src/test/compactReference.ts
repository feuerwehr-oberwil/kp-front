/**
 * The two halves of the column form (src/lib/compactReference.ts): plain answers and the columns the
 * backend makes of them, for the tests. The backend's fixture, read at run time: the image's frontend
 * build type-checks the tests too, and has no `backend/` to import from.
 */
import { readFileSync } from 'node:fs'
import type { FeatureCollection, Geometry } from 'geojson'

type Halves<T> = { plain: T; compact: Record<string, unknown> }

export const COMPACT_REFERENCE = JSON.parse(
  readFileSync(new URL('../../backend/tests/fixtures/compact_reference.json', import.meta.url), 'utf8'),
) as {
  geo: Halves<FeatureCollection>
  geometry: Halves<Geometry>
  addresses: Halves<object>
  buildings: Halves<object>
}
