// JSON comparison that does not read KEY ORDER as a difference.
//
// ⚠️ Why this exists (staging r3 F11, 25.09.2026). The server keeps the workspace blob as
// Postgres JSONB, and JSONB hands every object back with its keys re-sorted (shorter keys
// first, then bytewise) — while the objects this device builds keep the order the code wrote
// them in. `JSON.stringify(a) === JSON.stringify(b)` therefore called two identical entries
// different. In the three-way merge that is data loss, not noise: an entry this device never
// touched read as «changed here» against its server-sorted ancestor, so when another device
// really changed it, «both changed» went last-writer-wins to THIS device's stale copy and the
// other device's edit was dropped (Zeitplan shifts, every whole-object collection). In the
// Anwesenheit it raised «abweichende Angaben zusammengeführt – bitte prüfen» with two
// identical sides.
//
// Every comparison that can meet a value the server sent back goes through here.

/*
 * ⚠️ **Key order is never a change** (25.09.2026). The server stores the blob as JSONB, which
 * hands every object back with its keys RE-SORTED, while this device's own objects keep the
 * order the code built them in. Anything that decides «changed / unchanged / same divergence»
 * on synced data compares with `jsonEqual` or `canonicalJson` (`lib/jsonEqual`), never
 * `JSON.stringify(a) === JSON.stringify(b)`: in `mergeById` an untouched entry read as «mine
 * changed» against its re-sorted ancestor, and the other device's real edit lost the
 * «both changed» LWW. Round-trip tests re-sort the server copy (`jsonb.test-utils ·
 * serverRoundTrip`).
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** What JSON.stringify leaves out of an object (and writes as `null` in an array). */
const dropped = (v: unknown) => v === undefined || typeof v === 'function' || typeof v === 'symbol'

/** A value as JSON writes it: a non-finite number is `null`, a `toJSON` (a Date) is applied. */
const asJson = (v: unknown): unknown =>
  typeof v === 'number' ? (Number.isFinite(v) ? v : null)
    : isObj(v) && typeof v.toJSON === 'function' ? (v.toJSON as () => unknown)()
      : v

/**
 * `JSON.stringify(a) === JSON.stringify(b)`, except that the order of an object's keys does not
 * count. Arrays compare in order; an `undefined` object value is the same as an absent key and an
 * `undefined` array slot the same as `null` (JSON writes them so).
 *
 * Identity first, so an untouched slice (the same object on both sides) costs nothing.
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  a = asJson(a)
  b = asJson(b)
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!jsonEqual(dropped(a[i]) ? null : a[i], dropped(b[i]) ? null : b[i])) return false
    }
    return true
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a).filter((k) => !dropped(a[k]))
    const kb = Object.keys(b).filter((k) => !dropped(b[k]))
    if (ka.length !== kb.length) return false
    return ka.every((k) => !dropped(b[k]) && Object.prototype.hasOwnProperty.call(b, k) && jsonEqual(a[k], b[k]))
  }
  return false
}

/** A list of records by `id`. `null` for any other value, and for a list that holds an id twice:
 *  that one is read as a whole. */
function rowsById(list: unknown): Map<unknown, Record<string, unknown>> | null {
  if (!Array.isArray(list) || !list.every((row): row is Record<string, unknown> => isObj(row) && !dropped(row.id))) return null
  const rows = new Map(list.map((row) => [row.id, row]))
  return rows.size === list.length ? rows : null
}

/**
 * Does `holder` carry each change that leads from `base` to `changed`? Every value that `changed`
 * wrote is in it, and every record or key that `changed` dropped is gone from it. What else
 * `holder` changed does not count against it. A list of records is read by `id` and a record key
 * by key, at each depth. Every other value is one fact, and so is a list that `changed` put into
 * another order: `holder` must have it as `changed` has it.
 *
 * ⚠️ That a record or a key is there is a fact of its own. Only a missing `base` reads as an empty
 * one (`changed` added it). A key that `changed` dropped must be gone from `holder`, whatever
 * `holder` holds under it; a key that `changed` wrote must be there, also with an empty value.
 *
 * ⚠️ Read on the JSON, never through a merge. A merge rule that lets the holder's value win a
 * clash (a Tafel cell with the later stamp) says «merging it in changes nothing» for a change
 * that the holder does not have (workspaceSync · ancestorOf).
 */
export function carriesChanges(base: unknown, changed: unknown, holder: unknown): boolean {
  if (jsonEqual(base, changed) || jsonEqual(changed, holder)) return true
  // `holder` differs from `changed` here: what `changed` dropped is still there, or what it
  // wrote is not
  if (changed == null || holder == null) return false
  const b = base == null ? new Map<unknown, undefined>() : rowsById(base)
  const [c, h] = [rowsById(changed), rowsById(holder)]
  if (b && c && h) {
    const shared = (rows: Map<unknown, unknown>, other: Map<unknown, unknown>) => [...rows.keys()].filter((id) => other.has(id))
    if (!jsonEqual(shared(b, c), shared(c, b))) return false
    return [...new Set([...b.keys(), ...c.keys()])].every((id) => carriesChanges(b.get(id), c.get(id), h.get(id)))
  }
  const from = base ?? {}
  if (!isObj(from) || !isObj(changed) || !isObj(holder)) return false
  return Object.keys({ ...from, ...changed }).every((k) => carriesChanges(from[k], changed[k], holder[k]))
}

/**
 * JSON.stringify with every object's keys SORTED — one string per value, whatever order its keys
 * were built or stored in. For identities derived from a value (a divergence's signature, which
 * two devices must compute alike from one side built locally and one read off the server).
 */
export function canonicalJson(v: unknown): string | undefined {
  return JSON.stringify(v, (_k, x: unknown) =>
    isObj(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x)
}
