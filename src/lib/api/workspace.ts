// Per-incident workspace blob: get/put + the live-follow poll. The blob is opaque here — the
// App owns its `Saved` structure; we only move it to/from the server. Offline caching + the
// debounced merge-on-save engine live alongside in ./workspaceSync.
import { parsePresentationHeader, presentationMarker, setPresentationMarker } from '../presentationMarker'
import { ApiError, apiBeacon, apiGet, apiGetRaw, apiPut, LONG_POLL_TIMEOUT_MS } from '../api'
import { deviceName } from '../deviceName'
import type { Trupp } from '../../types'
import type { CachedWithout, Out } from './wire'
import { reportIncidentClosed, reportIncidentReopened } from '../incidentClosed'
import { applyWorkspaceSteps, checkOf, diffWorkspace, MAX_STEPS, storedText, type Step } from './workspaceChanges'

/** The blob on the wire. The app's typed view is `Saved` (lib/workspace): a `Saved` is a
 *  Workspace as it stands, and the way back in is sanitizeWorkspace, never a cast. */
export type Workspace = Record<string, unknown>
/** What every workspace route answers: the blob (null on a `slim` save) and its revision. */
type WorkspaceOut = Out<'WorkspaceOut'>
/** What the plain read answers. `next_save` is there only when `after` was sent, and an older
 *  backend never sends it. */
type WorkspaceRead = Omit<CachedWithout<Out<'WorkspaceRead'>, 'next_save' | 'devices'>, 'changes' | 'check'>

// --- the difference instead of the blob ------------------------------------------------------
// One edit changes a few hundred bytes of a blob of ~38 KB gzipped, and every follower would
// download all of it. So this module keeps the last copy the server is known to have, tells the
// server which revision that is (`have`), and gets only what changed since. Callers see none of
// it: they get the whole blob, the one a download gives (docs/sync-and-offline.md · «The
// difference instead of the blob»).
/** A copy the server had at `rev`. */
export interface ServerCopy { rev: number; workspace: Workspace }
/** The last one this page saw, of the one Einsatz it follows. ⚠️ A hint and nothing more: whatever
 *  is rebuilt from it is compared with the server's check, and thrown away when it is not equal. */
let lastCopy: (ServerCopy & { id: string }) | null = null
const copyOf = (id: string) => (lastCopy?.id === id ? lastCopy : null)
/** Whether the server takes a save as changes: it said so when it answered `have`. */
let takesChanges = false

/** What a read answers when it was asked with `have`: the whole blob, or the steps of each
 *  revision since and the check of the blob they lead to. An older backend has neither field. */
type ReadAnswer = WorkspaceRead & { changes?: Step[][] | null; check?: string | null }

function keep(id: string, read: WorkspaceRead): WorkspaceRead {
  lastCopy = read.workspace ? { id, rev: read.workspace_rev, workspace: read.workspace } : null
  return read
}

/** The whole blob of an answer; null when it was sent as changes that do not lead to the server's
 *  blob from the copy held here – the caller then asks again for all of it. */
function wholeOf(id: string, answer: ReadAnswer, held: ServerCopy | null): WorkspaceRead | null {
  const { changes, check, ...read } = answer
  takesChanges = changes !== undefined
  if (changes) {
    let text: string | null = null
    try { text = held && storedText(changes.reduce(applyWorkspaceSteps, held.workspace as unknown)) } catch { /* they do not fit */ }
    if (text === null || checkOf(text) !== check) { lastCopy = null; takesChanges = false; return null }
    // parsed anew, as a download is: no object is shared with the copy (or with what is on screen)
    read.workspace = JSON.parse(text) as Workspace
  }
  return keep(id, read)
}

/** Which sync engine saved (backend api/incidents · X-Workspace-Writer): the follower read asks
 *  with the same id, and a range of revisions that is nothing but this engine's own saves comes
 *  back as a bodyless 304 instead of the blob it just sent (see pollWorkspaceSince). Only the
 *  engine whose state holds the save may send it — never a save made around it. */
const writerHeader = (writer?: string): Record<string, string> | undefined =>
  writer ? { 'X-Workspace-Writer': writer } : undefined

/** The blob and its revision. `after`: a revision this device built a save on that got no answer –
 *  the answer then names the save that made the next revision (`next_save`, the `save` id of the
 *  puts below; null = one without an id). See workspaceSync · ancestorOf.
 *  `cached`: the server's copy the caller has from an earlier page – after a reload it is the only
 *  one, and the read then costs what changed since. */
export async function getWorkspace(id: string, after?: number, cached?: ServerCopy): Promise<WorkspaceRead> {
  const held = copyOf(id) ?? cached ?? null
  const read = (...query: string[]) => apiGet<ReadAnswer>(`/api/incidents/${id}/workspace${query.length ? `?${query.join('&')}` : ''}`)
  const named = after != null ? [`after=${after}`] : []
  const whole = wholeOf(id, await read(...named, `have=${held?.rev ?? -1}`), held) ?? keep(id, await read(...named))
  // `devices` counts from the copy held here. The caller may stand further back (a follow it did
  // not take in, with edits of its own): then who did the rest is not known.
  return held?.rev === cached?.rev ? whole : { ...whole, devices: undefined }
}
// `slim=1`: only the revision comes back (workspace null). The engine reads nothing but the
// rev off a push (workspaceSync · pushCurrent), and the full echo doubled the wire cost of
// every save at field blob sizes. An older backend ignores the flag and keeps echoing — the
// type already allows both answers.
// `edited_at` (review of #235): when the newest edit in this save was made — a closed Einsatz
// takes a save made before its close (backend · happened_after_close). Omitted when unknown.
// `save` (also on the slices and their beacons): the id of this save, see getWorkspace.
// `device`: this device's name, for the devices that follow the save (`savedBy`). Never stored.
export async function putWorkspace(id: string, workspace: Workspace, base_rev: number, edited_at?: string, writer?: string, save?: string, mayAskAgain: () => boolean = () => true): Promise<WorkspaceOut> {
  const path = `/api/incidents/${id}/workspace`
  const device = deviceName()
  const stamps = { base_rev, ...(edited_at ? { edited_at } : {}), ...(save ? { save } : {}), ...(device ? { device } : {}) }
  const difference = changesSince(id, base_rev, workspace)
  let answer: WorkspaceOut | null = null
  if (difference) {
    try {
      answer = await apiPut<WorkspaceOut>(`${path}/changes`, { ...difference, ...stamps }, writerHeader(writer))
    } catch (e) {
      // ⚠️ Only what says «not in this form» is answered with the other form. A conflict, a refusal, a
      // lost line or a server that is down is the answer to the SAVE, and the engine's to handle:
      // sent again at once, it would be a second save that nobody asked for.
      if (!(e instanceof ApiError) || !NOT_IN_THIS_FORM.has(e.status)) throw e
      takesChanges = false
      // ⚠️ The second request goes out with the login of NOW. The engine that asked may have ended
      // while the first was under way (sign-out, another person, another tab holds the lock): its
      // work is parked with its owner and must not go out in the next person's name.
      if (!mayAskAgain()) throw e
    }
  }
  answer ??= await apiPut<WorkspaceOut>(`${path}?slim=1`, { workspace, ...stamps }, writerHeader(writer))
  lastCopy = { id, rev: answer.workspace_rev, workspace }
  return answer
}
/** The route is not there (an older server after a rollback), the changes do not lead to the check,
 *  or the server tripped over them. Nothing was stored. */
const NOT_IN_THIS_FORM = new Set([400, 404, 405, 422, 500])

/** `workspace` as changes to the server's copy at `rev`, with the check of the whole. Null when it
 *  has to travel whole: the server does not take changes, its copy is not known here, or they
 *  are too many steps or no smaller than half of it. */
function changesSince(id: string, rev: number, workspace: Workspace): { changes: Step[]; check: string } | null {
  const from = copyOf(id)
  if (!takesChanges || from?.rev !== rev) return null
  const changes = diffWorkspace(from.workspace, workspace)
  const text = storedText(workspace)
  return changes.length > MAX_STEPS || JSON.stringify(changes).length * 2 > text.length ? null : { changes, check: checkOf(text) }
}

// --- the trupp slice on its own ------------------------------------------------------------
// An Atemschutz-Link session (auth · AuthUser.link_kind) may write the Überwachungstafel and
// nothing else, so the full workspace PUT 403s for it. Same route shape, same request/response
// contract (`base_rev` in, `{workspace, workspace_rev}` out, 409 on a race) — the server folds
// the trupps into the current blob and merges the rest itself. WorkspaceSync's `slice: 'trupps'`
// option routes its push and its teardown beacon here; everything else about the engine is
// unchanged.
// ⚠️ Each slice carries the `schemaVersion` of the blob it was cut from (since 30.10.2026): the
// server refuses a slice older than its stored blob, which a build that could not read everything
// would otherwise overwrite wholesale (backend workspace_kinds · refuse_older_build).
export async function putWorkspaceTrupps(id: string, trupps: readonly Trupp[], base_rev: number, edited_at?: string, writer?: string, schemaVersion?: number, save?: string): Promise<WorkspaceOut> {
  const answer = await apiPut<WorkspaceOut>(`/api/incidents/${id}/workspace/trupps`, {
    trupps,
    base_rev,
    ...(edited_at ? { edited_at } : {}),
    ...(schemaVersion != null ? { schemaVersion } : {}),
    ...(save ? { save } : {}),
  }, writerHeader(writer))
  // what the route stored: its blob at that revision with these Trupps
  const from = copyOf(id)
  if (from?.rev === base_rev) lastCopy = { id, rev: answer.workspace_rev, workspace: { ...from.workspace, trupps } }
  return answer
}
/** Fire-and-forget twin of putWorkspaceTrupps for page teardown (api · apiBeacon, keepalive):
 *  survives the document unloading, the response is never read. */
export const putWorkspaceTruppsBeacon = (id: string, trupps: readonly Trupp[], base_rev: number, edited_at?: string, schemaVersion?: number, save?: string) =>
  apiBeacon(`/api/incidents/${id}/workspace/trupps`, { trupps, base_rev, ...(edited_at ? { edited_at } : {}), ...(schemaVersion != null ? { schemaVersion } : {}), ...(save ? { save } : {}) }, 'PUT')

// --- the record slice on its own -----------------------------------------------------------
// The `el` role (Einsatzleiter function, 07.09.2026) may write the operational RECORD —
// Anwesenheit/Zeitplan, Mittel, Checklisten, Rapport + Beilagen — and nothing else; the full
// workspace PUT 403s for it. The body is a whole `workspace` object like the editor PUT, but
// the server applies ONLY its RECORD_WORKSPACE_KEYS over its own stored blob (api/incidents ·
// put_workspace_record, capture.py's proven merge), so the tactical picture is bounded
// server-side whatever this client sends. Same contract otherwise — `base_rev` in, rev out,
// 409 on a race. WorkspaceSync's `slice: 'record'` routes here.
// The record route reads the version off its `workspace` (the server keeps only record keys of it).
const stamped = (workspace: Workspace, schemaVersion?: number): Workspace =>
  schemaVersion != null ? { ...workspace, schemaVersion } : workspace
export const putWorkspaceRecord = (id: string, workspace: Workspace, base_rev: number, writer?: string, schemaVersion?: number, save?: string) =>
  apiPut<WorkspaceOut>(`/api/incidents/${id}/workspace/record`, {
    workspace: stamped(workspace, schemaVersion),
    base_rev,
    ...(save ? { save } : {}),
  }, writerHeader(writer))
/** Teardown twin of putWorkspaceRecord — see putWorkspaceTruppsBeacon. */
export const putWorkspaceRecordBeacon = (id: string, workspace: Workspace, base_rev: number, schemaVersion?: number, save?: string) =>
  apiBeacon(`/api/incidents/${id}/workspace/record`, { workspace: stamped(workspace, schemaVersion), base_rev, ...(save ? { save } : {}) }, 'PUT')

// clock-skew watch (mirrors captureClient · onServerTime): workspace responses carry
// X-Server-Time (backend · api_server_time middleware), and the live-follow poll is the one
// request every device — editor and viewer alike — repeats for the whole session, so it is the
// sampling point. Header absent (older backend) → silent. useIncidentSync registers, computes
// the skew and surfaces it; only one listener is ever needed (one workspace per app).
let serverTimeListener: ((iso: string) => void) | null = null
export function onWorkspaceServerTime(fn: ((iso: string) => void) | null): void { serverTimeListener = fn }

/** What one round of the live follow brought: the blob (another device saved), only this
 *  engine's own saves (`ownRev` — the revision the server is at, held here already), or null
 *  (unchanged). */
export type WorkspaceFollow = { workspace: Workspace | null; workspace_rev: number; devices?: string[] | null } | { ownRev: number } | null

/** The ONE other device that saved what a read brought, by its name. Undefined when there were
 *  several, when it has no name, when the server cannot say, or when this device's own name is
 *  among them – it may be another device's too: a name is never guessed. */
export function savedBy(devices: readonly string[] | null | undefined): string | undefined {
  return devices?.length === 1 && devices[0] !== deviceName() ? devices[0] : undefined
}

/**
 * Live-follow poll: 304 → null (unchanged); 200 → the current workspace + rev.
 *
 * `wait` turns it into a LONG POLL: the server holds the request open (~20 s) until another
 * device's save bumps the revision, so a cross-device edit arrives in the time the write takes
 * to commit instead of on the next beat. The answer is the same 304/200 either way — a caller
 * that can't hold a connection open (backgrounded tab) simply passes `wait: false`.
 *
 * `signal` aborts a held request. Mandatory in practice for the waiting form: without it a
 * torn-down loop would stay pinned to a request for up to 20 s.
 *
 * `writer` is the asking engine's id (`WorkspaceSync · writerId`, the one its saves carry). Every
 * save wakes every follower, the saving device's own too, which then downloaded the whole blob it
 * had just sent (~38 KB gzipped on the busiest Einsatz on record) — on every edit (18.10.2026).
 * With the id, a range of revisions that is nothing but this engine's saves is the 304 with
 * `X-Workspace-Rev` → `{ ownRev }`. The server decides, and only from what it has on record:
 * any revision it cannot vouch for as this engine's is the blob, as before.
 */
export async function pollWorkspaceSince(id: string, sinceRev: number, opts?: FollowOptions): Promise<WorkspaceFollow> {
  // `have` is what this page holds, which is not always `sinceRev`: a viewer's copy, or the one a
  // round brought that an edit then kept from the screen. Any revision the server knows will do.
  const held = copyOf(id)
  const res = await follow(id, sinceRev, opts, `&have=${held?.rev ?? -1}`)
  if (!res || 'ownRev' in res) return res
  const whole = wholeOf(id, res, held)
  if (whole) return whole
  // they did not lead to the server's blob: all of it, now (nothing to wait for – it IS newer)
  const again = await follow(id, sinceRev, { ...opts, wait: false }, '')
  return !again || 'ownRev' in again ? again : keep(id, again)
}

interface FollowOptions {
  wait?: boolean
  signal?: AbortSignal
  /** whether the caller shows the Einsatz as running — the server answers at once, rather
   *  than parking, when that is no longer true (a close or reopen it would otherwise sit out) */
  open?: boolean
  onLifecycle?: (open: boolean) => void
  writer?: string
}

/** One request of the follow, with everything its headers say: the answer as it came, or what a
 *  304 means. */
async function follow(id: string, sinceRev: number, opts: FollowOptions | undefined, have: string): Promise<ReadAnswer | { ownRev: number } | null> {
  const wait = opts?.wait ?? false
  const believed = opts?.open === undefined ? '' : `&open=${opts.open ? 1 : 0}`
  const writer = opts?.writer ? `&writer=${encodeURIComponent(opts.writer)}` : ''
  // the Präsentationsmodus marker this device holds (lib/presentationMarker) – a wrong one is
  // answered at once, so a presentation that runs is heard within the round
  const presenting = `&presentation=${encodeURIComponent(presentationMarker(id) ?? 'none')}`
  const res = await apiGetRaw(`/api/incidents/${id}/workspace?since=${sinceRev}${wait ? '&wait=1' : ''}${believed}${writer}${presenting}${have}`, {
    signal: opts?.signal,
    timeoutMs: wait ? LONG_POLL_TIMEOUT_MS : undefined,
  })
  // before the status branches: the 304 "nothing new" answer carries the clock too, and on a
  // quiet incident it is the ONLY answer — the skew watch must not depend on edits happening
  const serverTime = res.headers.get('X-Server-Time')
  if (serverTime) serverTimeListener?.(serverTime)
  // …and whether the Einsatz is still running, on the 304 too (backend · _lifecycle_headers).
  // A close never moves the revision, so this header is the only way a follower hears of it
  // (N3, 25.09.2026). Absent (an older backend) → silent, as before.
  const marker = parsePresentationHeader(res.headers.get('X-Presentation'))
  if (marker !== undefined) setPresentationMarker(id, marker)
  const open = res.headers.get('X-Incident-Open')
  if (open === '0' || open === '1') opts?.onLifecycle?.(open === '1')
  if (open === '0') {
    reportIncidentClosed({ incidentId: id, closedAt: res.headers.get('X-Incident-Closed-At'), source: 'poll' })
  } else if (open === '1') {
    // …and «Wieder öffnen» elsewhere comes back the same way (App acts only on a closed view)
    reportIncidentReopened({ incidentId: id, source: 'poll' })
  }
  if (res.status === 304) {
    // only this engine's own saves since `sinceRev` (backend · only_own_writes): nothing to fetch,
    // but the follow must park at the server's revision next, not ask about these again
    const own = Number(res.headers.get('X-Workspace-Rev'))
    return Number.isInteger(own) && own > sinceRev ? { ownRev: own } : null
  }
  if (!res.ok) throw new ApiError(res.status, 'Workspace-Poll fehlgeschlagen')
  return res.json()
}
