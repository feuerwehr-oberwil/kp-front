// «Üben» player: which clips this device has seen. A clip counts as seen once it was watched to
// SEEN_SHARE of its length (owner pick 25.11.2026: ≥ 90 %, the last seconds are often silence).
// Per device in localStorage – no account, no sync; a storage that throws (private mode, a full
// quota, the site in a locked-down browser) only means nothing is remembered.
//
// Pure apart from the Storage it is handed, so it bundles for the site too (src/ueben-site).

export const SEEN_SHARE = 0.9
const KEY = 'kp.ueben.seen'

/** Has a clip of `dur` seconds been seen once playback reached `t`? */
export const reachedSeen = (t: number, dur: number) => dur > 0 && t >= dur * SEEN_SHARE

/** localStorage when the browser lets us touch it; reading the property itself can throw. */
function defaultStorage(): Storage | undefined {
  try { return globalThis.localStorage } catch { return undefined }
}

/** The seen clip ids; an empty set when nothing is stored or the storage fails. */
export function readSeen(storage = defaultStorage()): ReadonlySet<string> {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(KEY) ?? '[]')
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

/** Adds `id` to the seen set and stores it; returns the new set (the old one when `id` was in). */
export function markSeen(seen: ReadonlySet<string>, id: string, storage = defaultStorage()): ReadonlySet<string> {
  if (seen.has(id)) return seen
  const next = new Set(seen).add(id)
  try { storage?.setItem(KEY, JSON.stringify([...next])) } catch { /* not remembered – see header */ }
  return next
}
