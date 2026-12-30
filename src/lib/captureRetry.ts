// A tap on the poster that did not reach the server is sent later, onto a record that has moved on.
// This file says what such a tap changed – field by field, not «the whole list as the page showed
// it» – so a retry adds its own change and leaves everybody else's. Pure; lib/captureClient ·
// saveAction applies it, lib/captureFailed keeps the taps.

import type { MittelEntry } from '../types'
import type { Workspace } from './incidents'
import type { ReportMeta } from './workspace'
import { jsonEqual } from './jsonEqual'
import { deriveCurrentMittel } from './mittel'
import { orgKey } from './partnerOrgs'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const rowKey = (row: Record<string, unknown>): string =>
  typeof row.org === 'string' ? orgKey(row.org) : String(row.id)

/** Every single answer of the Rapport, the material and the Beilagen under a path of its own
 *  (`rueckmeldungElz/at`, `partnerContacts/polizei/note`). Attendance is not here: its actions
 *  carry the entry they were pressed against (`expected`). */
function answers(ws: Workspace | null): Map<string, unknown> {
  const out = new Map<string, unknown>()
  const put = (path: string, value: unknown) => {
    // `id` and `manual` belong to the row, they are no answer of their own
    if (isObj(value)) for (const [k, v] of Object.entries(value)) { if (k !== 'id' && k !== 'manual') put(`${path}/${k}`, v) }
    else if (Array.isArray(value) && value.some(isObj)) for (const row of value.filter(isObj)) put(`${path}/${rowKey(row)}`, row)
    else if (value !== undefined && !(Array.isArray(value) && !value.length)) out.set(path, value)
  }
  put('meta', ws?.reportMeta)
  put('attachments', ws?.attachments)
  for (const [key, line] of deriveCurrentMittel((ws?.mittel as MittelEntry[] | undefined) ?? [])) {
    if (!line.deleted) out.set(`mittel/${key}`, line.menge) // a removed line keeps its last count
  }
  return out
}

/** The answers that differ between two states of the record. */
export function changedAnswers(before: Workspace | null, after: Workspace | null): string[] {
  const a = answers(before)
  const b = answers(after)
  return [...new Set([...a.keys(), ...b.keys()])].filter((path) => !jsonEqual(a.get(path), b.get(path)))
}

/** True when a retry must not write: somebody gave one of its answers differently since the page
 *  showed `seen`, or the retry (`next`) no longer brings the tap's own answer (`wanted`). */
export function answeredMeanwhile(seen: Workspace | null, wanted: Workspace, now: Workspace | null, next: Workspace): boolean {
  const [was, mine, is, then] = [seen, wanted, now, next].map(answers)
  const answered = (path: string) => !jsonEqual(is.get(path), was.get(path)) && !jsonEqual(is.get(path), mine.get(path))
  return changedAnswers(seen, wanted).some((path) => {
    if (!jsonEqual(then.get(path), mine.get(path)) || answered(path)) return true
    // an organisation goes with everything somebody wrote about it since
    return path.endsWith('/org') && !mine.has(path) && [...is.keys()].some((p) => p.startsWith(path.slice(0, -3)) && answered(p))
  })
}

/** `next` over `now`, but only the fields in which `next` differs from `seen`. */
function rebased<T extends object>(seen: T | undefined, next: T | undefined, now: T | undefined): T | undefined {
  const out: Partial<T> = { ...now }
  for (const k of Object.keys({ ...seen, ...next }) as (keyof T)[]) {
    if (jsonEqual(seen?.[k], next?.[k])) continue
    if (next?.[k] === undefined) delete out[k]
    else out[k] = next[k]
  }
  return Object.keys(out).length ? out as T : undefined
}

/** A `setMeta` patch made on `seen`, for the record as it is `now`. The values that hold several
 *  answers (Gerettete, Rückmeldung, Partnerorganisationen) keep what others filled in. */
export function rebasedPatch(seen: ReportMeta, patch: Partial<ReportMeta>, now: ReportMeta): Partial<ReportMeta> {
  const out = { ...patch }
  if ('gerettete' in patch) out.gerettete = rebased(seen.gerettete, patch.gerettete, now.gerettete)
  if ('rueckmeldungElz' in patch) out.rueckmeldungElz = rebased(seen.rueckmeldungElz, patch.rueckmeldungElz, now.rueckmeldungElz)
  if ('partnerContacts' in patch) {
    const byOrg = (rows: ReportMeta['partnerContacts']) => new Map((rows ?? []).map((p) => [orgKey(p.org), p]))
    const [was, mine, is] = [seen.partnerContacts, patch.partnerContacts, now.partnerContacts].map(byOrg)
    for (const org of new Set([...was.keys(), ...mine.keys()])) {
      if (jsonEqual(was.get(org), mine.get(org))) continue
      const row = rebased(was.get(org), mine.get(org), is.get(org))
      if (!mine.has(org)) is.delete(org)
      // an organisation somebody removed meanwhile stays removed
      else if (row && (is.has(org) || !was.has(org))) is.set(org, row)
    }
    out.partnerContacts = [...is.values()]
  }
  return out
}
