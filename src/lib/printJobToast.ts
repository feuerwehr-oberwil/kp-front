// Live «An Stationsdrucker» toast lifecycle, shared by the editor (ReportPreflight) and the
// capture poster (CaptureApp): a sticky toast that follows the queued job through the relay —
// «in der Warteschlange» → «wird gedruckt …» → «gedruckt» (or a failure) — so a sleep-deprived
// operator watches it actually happen instead of getting one optimistic toast and then silence.
//
// ⚠️ THE TOAST IS NOT THE RECORD. It gives up when the poll does (90 s) and it is gone from the
// screen long before that. Whoever queued the job owns the outstanding state and gets told about
// it through `onSettled` — the editor keeps it on the Rapport head until the relay answers.
// What goes on after the toast is only the ear for a FAILURE (`sayPrintFailed`), on every surface:
// the Rapport reads its job only while it is open, the Zeitplan and the capture poster never do.

import { appConfig } from '../config/appConfig'
import { toast, updateToast, dismissToast, type ToastAction, type ToastStep } from './ui'
import { cancelPrint, fetchJobStatus, pollJobUntilDone, type PrintJobStatus, type PrintTransport } from './printRelay'

const TERMINAL = ['done', 'failed', 'cancelled']

/** After the toast: a read every 15 s, for 45 min. The server gives a job its agent never reported up
 *  after 35 min, in a sweep every 5 (backend · print_relay). A job still in the queue then waits for
 *  the agent to come back, which the toast has said. */
const FOLLOW_EVERY_MS = 15_000
const FOLLOW_READS = 180

/** the jobs whose failure this page has said */
const failedSaid = new Set<string>()
/** «Druck fehlgeschlagen», once per job: the job's pill, the follow after it and the Rapport's own
 *  reads can each be first. In a background tab it waits for the reader, a pill there runs out unseen. */
export function sayPrintFailed(jobId: string, kind?: string): void {
  if (failedSaid.has(jobId)) return
  failedSaid.add(jobId)
  const say = () => { toast(appConfig.copy.printRelay.printFailed, { icon: 'warn', tone: 'fail', duration: 6000, kind }) }
  if (document.hidden) document.addEventListener('visibilitychange', say, { once: true })
  else say()
}

/** Say a failure that comes after the toast, and nothing else. ⚠️ No `onSettled` from here: the caller
 *  may be long gone, and what it would write is the Rapport as it stood when it left. Counted in
 *  reads, not by the clock, so a tablet that slept goes on where it was. */
async function followFailure(t: PrintTransport, jobId: string): Promise<void> {
  for (let read = 0; read < FOLLOW_READS; read++) {
    const s = await fetchJobStatus(t, jobId)
    if (s === 'gone') return
    if (s?.status === 'failed') sayPrintFailed(jobId)
    if (s && TERMINAL.includes(s.status)) return
    await new Promise((r) => setTimeout(r, FOLLOW_EVERY_MS))
  }
}

/** The three stages as a chain, so «wird gedruckt» shows WHERE the job is instead of only that
 * something is happening: reached stages keep their tick, the running one gets the printer with
 * the sheet feeding out, the unreached ones stay as pips. */
function steps(stage: 'queued' | 'printing' | 'done'): ToastStep[] {
  const R = appConfig.copy.printRelay
  // ⚠️ The first stage is «In der Warteschlange», not «Gesendet». What the app knows is that the
  // job is in a queue; «gesendet» reads as an accomplishment and was the first half of the story
  // that ended in an offer to close an Einsatz whose rapport had never been printed.
  const sent: ToastStep = { label: R.stepQueued, state: stage === 'queued' ? 'now' : 'done', icon: 'check' }
  const printing: ToastStep =
    stage === 'printing' ? { label: R.stepPrinting, state: 'now', icon: 'printer' }
    : stage === 'done' ? { label: R.stepPrinting, state: 'done', icon: 'check' }
    : { label: R.stepPrinting, state: 'future' }
  const printed: ToastStep = stage === 'done'
    ? { label: R.stepPrinted, state: 'now', icon: 'check' }
    : { label: R.stepPrinted, state: 'future' }
  return [sent, printing, printed]
}

/**
 * Follow a queued print job to its end on one sticky toast.
 *
 * `done` is what to offer once the paper is actually out — the editor passes «Einsatz
 * abschliessen» there (the Rapport is printed, only the bookkeeping is left). Omitted by the
 * capture poster, which prints the same sheet but has no business closing an Einsatz.
 *
 * `opts.onSettled` fires once, with the status that ended the job, for the caller that recorded
 * it as outstanding. It does NOT fire when the poll times out: an unresolved job is still
 * outstanding, and pretending otherwise is exactly the lie this whole path exists to stop.
 */
export function trackPrintJob(t: PrintTransport, jobId: string, done?: ToastAction, opts?: {
  /** the relay was already reporting itself offline when the job went in — say so on the toast,
   *  because «in der Warteschlange» with no reason reads as a slow printer, not a dead one */
  relayOffline?: boolean
  onSettled?: (status: PrintJobStatus) => void
}): void {
  const R = appConfig.copy.printRelay
  let settled = false
  const settle = (status: PrintJobStatus) => {
    if (settled) return
    settled = true
    opts?.onSettled?.(status)
  }
  // Undo cancels iff still queued; once printing the backend says «zu spät». Kept on the
  // toast through queued AND printing so the button is always honest about the outcome.
  const undo = {
    label: R.undo,
    onClick: () => {
      void cancelPrint(t, jobId).then((res) => {
        // cancelled: the pill simply leaves (settle) – only a refusal is said
        if (res === 'cancelled') { settle('cancelled'); return }
        // «zu spät» is a statement about the JOB, so it is only made when the relay answered.
        // A network failure says nothing about the job — say that instead.
        if (res === 'unreachable') { toast(R.jobUnreachable, { icon: 'warn', tone: 'fail' }); return }
        toast(res === 'gone' ? R.jobGone : R.undoTooLate, { icon: 'warn', tone: 'warn' })
      })
    },
  }
  // ⚠️ NEUTRAL while under way (duck sweep FEEDBACK.11, 17.11.2026): a job sitting in a queue is
  // not a finished print, but it is not a failure either, and this pill stays up for as long as
  // the print takes. It led with a RED printer glyph (the failure tone) for a minute and a half while
  // the Epson warmed up – «Druck fehlgeschlagen», read the operator, and pressed print again. The
  // default tone keeps the glyph in ink; red is the failure step's alone, green the «gedruckt».
  const queuedText = opts?.relayOffline ? `${R.queued} – ${R.offline}` : R.queued
  const id = toast(queuedText, { sticky: true, steps: steps('queued'), action: undo })
  void pollJobUntilDone(t, jobId, (s) => {
    if (s.status === 'printing') updateToast(id, R.printing, { steps: steps('printing'), action: undo })
    // …and the offer rides the last step, so «gedruckt» stands a little longer than it used to:
    // 4 s is enough to read a word, not to notice a button and decide to press it.
    else if (s.status === 'done') { settle('done'); updateToast(id, R.printed, { tone: 'success', steps: steps('done'), duration: done ? 8000 : 4000, action: done ?? null }) }
    // a failure drops the chain and keeps the sentence: «wo es hängt» is obvious, «Drucker
    // prüfen» is the part the Erfasser has to read, and it does not fit next to three stages.
    // A pill of its own: this one may have been closed by hand, or «Prüfen» has said it already.
    else if (s.status === 'failed') { settle('failed'); dismissToast(id); sayPrintFailed(jobId) }
    else if (s.status === 'cancelled') { settle('cancelled'); dismissToast(id) }
  }).then((final) => {
    // Never reached a terminal state within the window (agent offline, printer very slow):
    // stop being sticky and let the last known state fade rather than hang forever. The job
    // stays OUTSTANDING — no `settle` here — so whoever recorded it keeps showing it.
    if (!final || !TERMINAL.includes(final.status)) {
      const stage = final?.status === 'printing' ? 'printing' : 'queued'
      updateToast(id, stage === 'printing' ? R.printing : queuedText, { steps: steps(stage), duration: 6000 })
      void followFailure(t, jobId)
    }
  })
}
