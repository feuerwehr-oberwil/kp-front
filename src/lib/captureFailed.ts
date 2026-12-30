// The poster's taps that did not reach the server, kept per Einsatz until «Erneut versuchen» sent
// them. In sessionStorage like the text drafts (lib/captureDraft): a phone drops a page in the
// background, and the tap is then on no other device.

import type { AttendanceState } from '../types'
import type { Workspace } from './incidents'
import type { ReportMeta } from './workspace'
import { applyAction, type AttendanceUndo, type CaptureAction, type UnconfirmedSave } from './captureClient'
import { changedAnswers, rebasedPatch } from './captureRetry'
import { incidentPrefStore, type PrefStorage } from './incidentPrefStore'
import { jsonEqual } from './jsonEqual'
import { mittelKey } from './mittel'

export interface FailedSave {
  id: string
  action: CaptureAction
  reason: 'offline' | 'error'
  /** the record the page showed at the tap – what a retry is checked against */
  seen: Workspace | null
  /** when the tap was made */
  at: string
  /** the write whose reply never came */
  pending?: UnconfirmedSave['write']
  /** a newer tap answered the same: only ask what became of `pending`, never send it again */
  answered?: boolean
}

// JSON drops a key whose value is `undefined`, but in a patch that key means «cleared».
const CLEARED = '\u0000cleared'
const packed = (value: readonly FailedSave[]): object =>
  JSON.parse(JSON.stringify(value, (_key, v: unknown) => (v === undefined ? CLEARED : v))) as object
const unpacked = (value: unknown): unknown => {
  if (value === CLEARED) return undefined
  if (Array.isArray(value)) return value.map(unpacked)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unpacked(v)]))
}

const isFailed = (f: unknown): f is FailedSave => typeof f === 'object' && f !== null
  && 'id' in f && typeof f.id === 'string' && 'at' in f && typeof f.at === 'string' && 'seen' in f
  && 'reason' in f && (f.reason === 'offline' || f.reason === 'error')
  && 'action' in f && typeof f.action === 'object' && f.action !== null && 'kind' in f.action

const KEY = 'kp.capture.failed.'
const failed = (store: PrefStorage) => incidentPrefStore<object>({
  key: (incidentId) => KEY + incidentId,
  parse: (stored) => (Array.isArray(stored) ? stored.map(unpacked) : undefined),
  storage: () => store,
})

export function loadFailed(store: PrefStorage, incidentId: string): FailedSave[] {
  const kept = failed(store).read(incidentId)
  return Array.isArray(kept) ? kept.filter(isFailed) : []
}

export function saveFailed(store: PrefStorage, incidentId: string, failures: readonly FailedSave[]): void {
  if (failures.length) failed(store).write(incidentId, packed(failures))
  else failed(store).clear(incidentId)
}

/** The Einsätze this phone still holds a failed tap for. */
export function failedIncidents(store: Storage): string[] {
  try {
    return Array.from({ length: store.length }, (_, i) => store.key(i) ?? '').filter((k) => k.startsWith(KEY)).map((k) => k.slice(KEY.length))
  } catch { return [] }
}

/** What a tap answers. Two taps with the same targets are the same question answered twice. */
function targets(seen: Workspace | null, action: CaptureAction, at: string): string[] {
  switch (action.kind) {
    case 'setTimes':
      return (['from', 'to'] as const).filter((k) => action[k] !== undefined).map((k) => `times/${action.personId}/${action.index}/${k}`)
    case 'setAttendance': case 'restoreAttendance': case 'setAttendanceNote': return [`attendance/${action.personId}`]
    // a count that ends where it stood is an answer too
    case 'setMittel': return [`mittel/${mittelKey(action)}`]
    case 'addGuest': return [`attendance/${action.id}`]
    default: return changedAnswers(seen, applyAction(seen, action, at))
  }
}

const meta = (ws: Workspace | null): ReportMeta => (ws?.reportMeta as ReportMeta | undefined) ?? {}

/** The failed taps that still have to be sent once `action` – pressed on `seen` – is the newest
 *  answer. A write without a reply stays, to ask the server what became of it. */
export function stillOpen(failures: readonly FailedSave[], seen: Workspace | null, action: CaptureAction, at: string): FailedSave[] {
  const answered = new Set(targets(seen, action, at))
  return failures.flatMap((f) => {
    const its = targets(f.seen, f.action, f.at)
    if (its.length && its.every((t) => answered.has(t))) return f.pending ? [{ ...f, answered: true }] : []
    if (f.pending || f.action.kind !== 'setMeta' || action.kind !== 'setMeta' || !its.some((t) => answered.has(t))) return [f]
    // people and animals counted in one save, then the people again: the newer number moves in
    const patch = { ...f.action.patch, ...rebasedPatch(meta(seen), action.patch, f.action.patch) }
    return [{ ...f, action: { ...f.action, patch } }]
  })
}

/** `f` after this phone saved `action`, which was made on `on`: its own save is not somebody
 *  else's change, so the retry of `f` must not be refused for it. Only what that tap changed moves
 *  into `f.seen` – never what the tablet did meanwhile – and the patch of `f` moves with it: a row
 *  this phone added is not one that `f` removes. */
export function afterOwnSave(
  f: FailedSave, action: CaptureAction, on: Workspace | null, at: string, undo?: Pick<AttendanceUndo, 'personId' | 'entry' | 'expected'>,
): FailedSave {
  // «Rückgängig» changes the entry the other way round
  if (action.kind === 'restoreAttendance') undo = { personId: action.personId, entry: action.expected, expected: action.entry }
  let seen = f.seen
  if (action.kind === 'setMeta') {
    seen = applyAction(seen, { ...action, patch: rebasedPatch(meta(on), action.patch, meta(seen)) }, at)
  } else if (action.kind === 'setZeit' || action.kind === 'setMittel') seen = applyAction(seen, action, at)
  let own = f.action
  if (own.kind === 'setMeta') own = { ...own, patch: rebasedPatch(meta(f.seen), own.patch, meta(seen)) }
  if (!undo) return { ...f, seen, action: own }
  const attendance = (seen?.attendance as AttendanceState | undefined) ?? {}
  if (jsonEqual(attendance[undo.personId], undo.entry) && undo.expected) {
    seen = { ...seen, attendance: { ...attendance, [undo.personId]: undo.expected } }
  }
  if ((own.kind === 'setAttendance' || own.kind === 'setTimes') && own.personId === undo.personId && jsonEqual(own.expected, undo.entry)) {
    own = { ...own, expected: undo.expected }
  }
  return { ...f, seen, action: own }
}
