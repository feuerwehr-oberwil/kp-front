// The difference between two states of the workspace blob – the client half of
// backend/app/workspace_changes.py. Used by ./workspace alone, which carries saves and the live
// follow: the engine above it (./workspaceSync) hands over and receives whole blobs, as always.
//
// ⚠️ A difference is only another spelling of the same blob, and it is never trusted: it travels
// with the check (`checkOf`) of the WHOLE blob it must lead to. The side that rebuilds the blob
// compares, and on any doubt the whole copy travels, as before (docs/sync-and-offline.md · «The
// difference instead of the blob»). Both halves are tested against the same file,
// backend/tests/fixtures/workspace_changes.json.
import { jsonEqual } from '../jsonEqual'

type Json = Record<string, unknown>
/** One step; `path` = object keys, or the `id` of a row in a list of rows:
 *  this key or row is now `value` · is gone · a new row at this place of the list. */
export type Step =
  | ['=', string[], unknown]
  | ['-', string[]]
  | ['+', string[], number, unknown]

/** The most steps one save may carry; the server refuses more (backend workspace_changes · MAX_STEPS).
 *  A save with more goes as the whole blob. */
export const MAX_STEPS = 300

const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const has = (o: Json, key: string) => Object.prototype.hasOwnProperty.call(o, key) && o[key] !== undefined

/** The rows of a list by their `id`; null when it is not a list of rows with ids of their own. */
function rowsById(list: readonly unknown[]): Map<string, unknown> | null {
  const rows = new Map<string, unknown>()
  for (const row of list) {
    const id = isObj(row) ? row.id : undefined
    if (typeof id !== 'string' || rows.has(id)) return null
    rows.set(id, row)
  }
  return rows
}

/** The steps that turn `before` into `after`. An untouched part (the same object on both sides)
 *  costs nothing. */
export function diffWorkspace(before: unknown, after: unknown): Step[] {
  const steps: Step[] = []
  const walk = (a: unknown, b: unknown, path: string[]): void => {
    if (a === b) return
    if (isObj(a) && isObj(b)) {
      for (const key of Object.keys(a)) if (has(a, key) && !has(b, key)) steps.push(['-', [...path, key]])
      for (const key of Object.keys(b)) {
        if (!has(b, key)) continue
        if (has(a, key)) walk(a[key], b[key], [...path, key])
        else steps.push(['=', [...path, key], b[key]])
      }
      return
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      const old = rowsById(a)
      const now = rowsById(b)
      // a list whose rows only came, went or changed. Rows that changed places: the whole list.
      if (old && now && jsonEqual([...old.keys()].filter((id) => now.has(id)), [...now.keys()].filter((id) => old.has(id)))) {
        for (const id of old.keys()) if (!now.has(id)) steps.push(['-', [...path, id]])
        b.forEach((row: Json, index) => {
          const id = row.id as string
          if (old.has(id)) walk(old.get(id), row, [...path, id])
          else steps.push(['+', path, index, row])
        })
        return
      }
    }
    if (!jsonEqual(a, b)) steps.push(['=', path, b])
  }
  walk(before, after, [])
  return steps
}

/** `before` with the steps applied: a new value that shares the unchanged parts. Throws on a step
 *  that does not fit. */
export function applyWorkspaceSteps(before: unknown, steps: readonly Step[]): unknown {
  const at = (node: unknown, path: string[], step: Step): unknown => {
    const [head, ...rest] = path
    const last = rest.length === 0
    if (head === undefined) {
      if (step[0] === '=') return step[2]
      if (step[0] === '+' && Array.isArray(node) && step[2] >= 0 && step[2] <= node.length) return [...node.slice(0, step[2]), step[3], ...node.slice(step[2])]
    } else if (isObj(node)) {
      if (last && step[0] === '-' && has(node, head)) return Object.fromEntries(Object.entries(node).filter(([key]) => key !== head))
      if (last && step[0] === '=') return { ...node, [head]: step[2] }
      if (has(node, head)) return { ...node, [head]: at(node[head], rest, step) }
    } else if (Array.isArray(node)) {
      const index = node.findIndex((row) => isObj(row) && row.id === head)
      if (index >= 0) return [...node.slice(0, index), ...(last && step[0] === '-' ? [] : [at(node[index], rest, step)]), ...node.slice(index + 1)]
    }
    throw new Error('the changes do not fit this copy')
  }
  return steps.reduce((node, step) => at(node, step[1], step), before)
}

const encoder = new TextEncoder()

/** A number as the server writes it: Python has an exponent from 1e-5 down, and two digits in it. */
function numberText(n: number): string {
  if (!Number.isFinite(n)) return 'null'
  if (n === 0 || Math.abs(n) >= 1e-4) return String(n === 0 ? 0 : n)
  return n.toExponential().replace(/e-(\d)$/, 'e-0$1')
}

/**
 * The blob as the text the SERVER has of it: the keys of every object in the order JSONB keeps
 * them (shorter first, then bytewise), and what `JSON.stringify` leaves out left out. So
 * `JSON.parse` of it is, key order included, what a download of the same blob gives.
 */
export function storedText(value: unknown): string {
  const sizes = new Map<string, number>()
  const size = (key: string) => {
    let n = sizes.get(key)
    if (n === undefined) sizes.set(key, n = encoder.encode(key).length)
    return n
  }
  const before = (a: string, b: string) => size(a) - size(b) || (a < b ? -1 : 1)
  /** Does `JSON.stringify` write it the same way? Then it does: three times as fast, and most of an
   *  Einsatz came from the server and is in order. */
  const plain = (v: unknown): boolean => {
    if (typeof v === 'number') return v === 0 || Math.abs(v) >= 1e-4 || Number.isNaN(v)
    if (Array.isArray(v)) return v.every(plain)
    if (!isObj(v) || typeof v.toJSON === 'function') return true
    const keys = Object.keys(v)
    return keys.every((key, i) => (i === 0 || before(keys[i - 1], key) < 0) && plain(v[key]))
  }
  const write = (v: unknown): string | undefined => {
    if (plain(v)) return JSON.stringify(v)
    if (typeof v === 'number') return numberText(v)
    if (Array.isArray(v)) return `[${v.map((x) => write(x) ?? 'null').join(',')}]`
    if (!isObj(v) || typeof v.toJSON === 'function') return JSON.stringify(v)
    const keys = Object.keys(v)
    // most objects came from the server and are in order already
    if (keys.some((key, i) => i > 0 && before(keys[i - 1], key) > 0)) keys.sort(before)
    let out = ''
    for (const key of keys) {
      const text = write(v[key])
      if (text !== undefined) out += `${out ? ',' : ''}${JSON.stringify(key)}:${text}`
    }
    return `{${out}}`
  }
  return write(value) ?? 'null'
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})

/** What both sides compare: CRC-32 and length of the whole blob's text (`storedText`). */
export function checkOf(text: string): string {
  const bytes = encoder.encode(text)
  let crc = 0xffffffff
  // by index: `for…of` over the bytes takes six times as long, and this runs with every save
  for (let i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  return `${((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')}-${bytes.length}`
}
