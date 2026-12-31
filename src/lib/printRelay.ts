// Station print relay client — «An Stationsdrucker».
//
// The backend composes the same Einsatzrapport-PDF as the download endpoints and queues it
// for the on-site print agent; nothing renders here. Fail-closed: `fetchPrintStatus`
// reports `available: false` (or null on error) → the button never renders. `online`
// reflects the agent heartbeat so the button can be honest about the relay's state.

import { appConfig } from '../config/appConfig'
import { createFirst, timeoutSignal } from './api'
import { noteUnreached } from './connectivity'
import { newId } from './ids'
import { linkSessionHeaders } from './linkMode'

// Mirror api.ts's base so a cross-origin deployment still resolves (Vite proxies /api in dev).
const BASE = import.meta.env.VITE_KP_RUECK_URL ?? ''

// Every relay request is bounded like an api.ts request (api · DEFAULT_TIMEOUT_MS): these are
// bare `fetch`es because of the FormData bodies and the poster's token header, and on a
// half-open link an unbounded status poll held the «Wird gedruckt …» toast open for ever.
const FETCH_TIMEOUT_MS = 20_000
const bounded = () => ({ signal: timeoutSignal(FETCH_TIMEOUT_MS) })

// …and every relay request says WHICH session it is asking with, exactly as an api.ts request
// does (api · rawFetch — the invariant is «every /api call», not «every call through the
// client»). These endpoints are ours and same-origin; the transport's own headers, when there
// are any, carry the capture poster token and never this one, so they merge after it.
const relayHeaders = (t: PrintTransport): Record<string, string> => ({ ...linkSessionHeaders(), ...t.headers })

export interface PrintRelayStatus {
  available: boolean
  online: boolean
}

/** Endpoint set + auth of one surface (editor kiosk cookie vs. capture poster token). */
export interface PrintTransport {
  statusUrl: string
  enqueueUrl: (incidentId: string) => string
  prewarmUrl: (incidentId: string) => string
  jobUrl: (jobId: string) => string
  cancelUrl: (jobId: string) => string
  headers?: Record<string, string>
}

/** An Einsatz that only this device knows sends no Rapport (api · createFirst). */
const onServer = (incidentId: string) => createFirst(`/api/incidents/${encodeURIComponent(incidentId)}/report/print`, { method: 'POST' })

export function editorPrintTransport(base: string = BASE): PrintTransport {
  return {
    statusUrl: `${base}/api/print/status`,
    enqueueUrl: (incidentId) => `${base}/api/incidents/${encodeURIComponent(incidentId)}/report/print`,
    prewarmUrl: (incidentId) => `${base}/api/incidents/${encodeURIComponent(incidentId)}/report/print/prewarm`,
    jobUrl: (jobId) => `${base}/api/print-jobs/${encodeURIComponent(jobId)}`,
    cancelUrl: (jobId) => `${base}/api/print-jobs/${encodeURIComponent(jobId)}`,
  }
}

export function capturePrintTransport(token: string): PrintTransport {
  return {
    statusUrl: '/api/capture/print/status',
    enqueueUrl: (incidentId) => `/api/capture/incidents/${encodeURIComponent(incidentId)}/report/print`,
    prewarmUrl: (incidentId) => `/api/capture/incidents/${encodeURIComponent(incidentId)}/report/print/prewarm`,
    jobUrl: (jobId) => `/api/capture/print-jobs/${encodeURIComponent(jobId)}`,
    cancelUrl: (jobId) => `/api/capture/print-jobs/${encodeURIComponent(jobId)}`,
    headers: { 'X-Capture-Token': token },
  }
}

/** null = unknown (offline / error) — treat like unavailable and hide the button. */
export async function fetchPrintStatus(t: PrintTransport): Promise<PrintRelayStatus | null> {
  try {
    const res = await fetch(t.statusUrl, { credentials: 'include', headers: relayHeaders(t), ...bounded() })
    if ([502, 503, 504].includes(res.status)) noteUnreached()
    if (!res.ok) return null
    const body = await res.json()
    return { available: !!body.available, online: !!body.online }
  } catch {
    noteUnreached() // …so that the next answer of the server has it asked for again
    return null
  }
}

/** The print was sent and nobody answered: it may be in the queue. */
export class PrintUnclear extends Error {}

/** The jobs nobody answered, by where they went and what is on the paper. The same paper sent again
 *  goes out under the same id, and the server answers with the job it has. */
const unanswered = new Map<string, string>()
/** The paper without the moment of the press, which differs each time and also stands inside its
 *  captions. A field that IS that time stays: it is a recorded one, e.g. the Einsatzende. */
const paperKey = (url: string, payload: unknown) => {
  const { generatedAt, printedAt } = payload as { generatedAt?: unknown; printedAt?: unknown }
  const moment = generatedAt ?? printedAt
  const text = JSON.stringify(payload, (k, v: unknown) => {
    if (k === 'generatedAt' || k === 'printedAt' || k === 'checkedAt') return undefined
    return typeof v === 'string' && typeof moment === 'string' && v !== moment ? v.replaceAll(moment, '') : v
  })
  return `${url}|${text}`
}

/** Queue the rapport on the station printer; resolves to the job id (for Rückgängig). Throws
 *  `PrintUnclear` when no answer came. */
export async function enqueuePrint(t: PrintTransport, incidentId: string, payload: unknown): Promise<{ jobId: string; leftOff: string[] }> {
  await onServer(incidentId)
  const key = paperKey(t.enqueueUrl(incidentId), payload)
  const id = unanswered.get(key) ?? newId('print')
  unanswered.set(key, id)
  const form = new FormData()
  form.append('payload', JSON.stringify(payload))
  form.append('job_id', id)
  const res = await fetch(t.enqueueUrl(incidentId), {
    method: 'POST',
    credentials: 'include',
    headers: relayHeaders(t),
    body: form,
    ...bounded(),
  }).catch(() => null)
  // …nor is a proxy's own answer one: the server behind it may be printing
  if (!res || [502, 503, 504].includes(res.status)) throw new PrintUnclear(appConfig.copy.printRelay.unclear)
  // localized message (read at call time, not module load) — callers surface it in a toast
  // (the id stays: a refusal of this press says nothing about an earlier one without an answer)
  if (!res.ok) throw new Error(`${appConfig.copy.printRelay.failed} (${res.status})`)
  // the link can also drop inside the answer
  const body = await (res.json() as Promise<{ job_id?: string; signatures_left_off?: string[] }>).catch(() => null)
  if (!body) throw new PrintUnclear(appConfig.copy.printRelay.unclear)
  unanswered.delete(key)
  if (!body.job_id) throw new Error(appConfig.copy.printRelay.failed)
  return { jobId: body.job_id, leftOff: body.signatures_left_off ?? [] }
}

/** Job lifecycle the client polls after enqueue to drive the live status toast. */
export type PrintJobStatus = 'queued' | 'printing' | 'done' | 'failed' | 'cancelled'
export interface PrintJobState {
  status: PrintJobStatus
  error?: string | null
}

/** One status read. Three answers, and they mean different things:
 *  - a state: the relay knows the job;
 *  - `'gone'`: the relay answered 404 — the job no longer EXISTS (the backend sweeps old jobs
 *    after 7 days, exactly the relay-was-down-a-week case), so its outcome is unknowable and
 *    waiting longer can never resolve it;
 *  - `null`: unreachable (offline / error) — says nothing about the job, the caller keeps its
 *    last known state. Folding 404 into null used to keep a swept job «offen» for ever. */
export async function fetchJobStatus(t: PrintTransport, jobId: string): Promise<PrintJobState | 'gone' | null> {
  try {
    const res = await fetch(t.jobUrl(jobId), { credentials: 'include', headers: relayHeaders(t), ...bounded() })
    if (res.status === 404) return 'gone'
    if (!res.ok) return null
    const body = await res.json()
    return { status: body.status, error: body.error }
  } catch {
    return null
  }
}

const TERMINAL: PrintJobStatus[] = ['done', 'failed', 'cancelled']

/** Poll a job until it reaches a terminal state (or the timeout), invoking `onState` on each
 * status change. Returns the last observed state (null if never reachable). Drives the live
 * «An Stationsdrucker gesendet → Wird gedruckt … → Gedruckt» toast. */
export async function pollJobUntilDone(
  t: PrintTransport,
  jobId: string,
  onState: (s: PrintJobState) => void,
  opts?: { intervalMs?: number; timeoutMs?: number },
): Promise<PrintJobState | null> {
  const interval = opts?.intervalMs ?? 1500
  const deadline = Date.now() + (opts?.timeoutMs ?? 90_000)
  let last: PrintJobState | null = null
  while (Date.now() < deadline) {
    const s = await fetchJobStatus(t, jobId)
    // the job stopped existing — nothing further can ever be observed about it
    if (s === 'gone') return last
    if (s) {
      if (!last || s.status !== last.status) onState(s)
      last = s
      if (TERMINAL.includes(s.status)) return s
    }
    await new Promise((r) => setTimeout(r, interval))
  }
  return last
}

/** Speculative tile-cache warm on modal open — fire-and-forget, never surfaced to the user. */
export async function prewarmPrint(t: PrintTransport, incidentId: string, payload: unknown): Promise<void> {
  try {
    await onServer(incidentId)
    const form = new FormData()
    form.append('payload', JSON.stringify(payload))
    await fetch(t.prewarmUrl(incidentId), {
      method: 'POST',
      credentials: 'include',
      headers: relayHeaders(t),
      body: form,
      ...bounded(),
    })
  } catch {
    /* best-effort — a warm miss just means the real print pays the render cost */
  }
}

/** What a cancel attempt actually achieved — four different sentences for the operator:
 *  cancelled (removed from the queue) · late (the agent already claimed it, paper may be
 *  moving) · gone (404 — the job no longer exists, see fetchJobStatus) · unreachable
 *  (network failure, which says NOTHING about the job — it used to toast «zu spät»). */
export type CancelOutcome = 'cancelled' | 'late' | 'gone' | 'unreachable'

/** Cancel while still queued (the undo toast + the Rapport head's «Abbrechen»). */
export async function cancelPrint(t: PrintTransport, jobId: string): Promise<CancelOutcome> {
  try {
    const res = await fetch(t.cancelUrl(jobId), {
      method: 'DELETE',
      credentials: 'include',
      headers: relayHeaders(t),
      ...bounded(),
    })
    if (res.ok) return 'cancelled'
    return res.status === 404 ? 'gone' : 'late'
  } catch {
    return 'unreachable'
  }
}
