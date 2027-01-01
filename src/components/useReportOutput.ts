// The Rapport's output: the PDF download and the station printer, with the print job that has not
// come out yet (docs/rapport.md › «the close in the head»). Used by ReportPreflight, which builds
// the paper and renders the head tiles and the open-job band from what this returns.
//
// ⚠️ EINGEREIHT IST NICHT GEDRUCKT: a PDF in hand stamps `reportMadeAt` at once, a queued job
// only holds `printJob` – the stamp waits for the relay to say `done` (settlePrintJob).

import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { isOnline } from '../lib/connectivity'
import { fillTemplate } from '../lib/format'
import { withTimeout } from '../lib/withTimeout'
import { NotSaved } from '../lib/download'
import { afterPaint } from '../lib/idle'
import { confirmDialog, toast, type ToastAction } from '../lib/ui'
import { downloadDirectReportPdf, downloadHandoverSheetPdf, readyDirectReportPayload, type DirectReportArgs } from '../lib/reportPdfDirect'
import { useAttempt } from '../lib/useAttempt'
import { cancelPrint, editorPrintTransport, enqueuePrint, fetchJobStatus, fetchPrintStatus, PrintUnclear, type PrintJobStatus, type PrintRelayStatus } from '../lib/printRelay'
import { sayPrintFailed, trackPrintJob } from '../lib/printJobToast'
import { reportKey } from '../lib/reportUndo'
import { useLatest } from '../lib/useLatest'
import type { ReportMeta, SaveReportMeta } from '../lib/workspace'
import { serverNow, serverNowIso } from '../lib/serverClock'

/** The `kind` (lib/ui · toast) of every answer to the print job's «Prüfen»: a second press replaces the first. */
const PRINT_CHECK = 'print-check'
/** how long a signed paper waits for the save before it */
const SAVE_WAIT_MS = 5_000

/** What one paper says, as it is remembered from the press to the answer (workspace · printJob). */
type PaperText = Pick<NonNullable<ReportMeta['printJob']>, 'of' | 'einsatz'>
const textOf = (said: ReportMeta): PaperText => ({ of: reportKey(said), einsatz: said.reportEinsatz })

/**
 * `meta` is the Rapport blob of this render, `metaRef` the freshest one the form has seen
 * (ReportPreflight · metaRef) – read only; every write is an updater (workspace · SaveReportMeta).
 * `paper(also)` is the paper of one press – the draft with `also` merged in, signatures included –
 * the SAME arguments for the PDF and the printer – and `said()` the Rapport as that paper says it,
 * asked at the press, and at the answer for the Einsatzdaten of then. `completeOffer` is read when a job is queued:
 * the «Einsatz abschliessen» at the end of the job's toast, or nothing. `saveNow` sends what this
 * device has not saved yet: the server prints only a signature it knows.
 */
export function useReportOutput({ incidentId, meta, metaRef, canRecord, onSaveMeta, paper, said, completeOffer, saveNow }: {
  incidentId: string
  meta: ReportMeta
  metaRef: { readonly current: ReportMeta }
  /** this session may write the record (ReportPreflight · canRecord) */
  canRecord: boolean
  onSaveMeta: SaveReportMeta
  paper: (also: Partial<ReportMeta>) => Promise<DirectReportArgs>
  said: () => ReportMeta
  completeOffer: () => ToastAction | undefined
  saveNow?: () => Promise<void>
}) {
  const R = appConfig.copy.printRelay
  const saidNow = useLatest(said)
  const [pdfBusy, setPdfBusy] = useState(false)
  // The three writes below land SECONDS after the press that started them, the print job's answer
  // up to 90 s later – and the Rapport may be left by then. So each is an updater over the blob as
  // it stands THEN (22.12.2026): `persist` merges the form of the render it was created in, and
  // `metaRef` stops with the surface; both wrote old text over what was entered since. Every field
  // and the Kroki framing persist themselves at the press, so there is nothing to carry along.
  // `of` is what the paper of that press says (lib/reportUndo · reportKey), `einsatz` the Einsatzdaten
  // on it, kept with the stamp for lib/reportPaper · paperMadeAt. An operator's edit after
  // the paper drops the stamp (ReportPreflight · persist); one BETWEEN the press and the answer
  // must not get it at all.
  /** A PDF is in hand. The blob remembers WHEN, so the Rapport can tell whoever opens it next that
   *  the paper already exists — on this device or on any other. */
  const stampReportMade = ({ of, einsatz }: PaperText) => {
    if (!canRecord) return
    const reportMadeAt = serverNowIso()
    const now = saidNow.current().reportEinsatz
    onSaveMeta((cur) => reportKey(cur) === of && einsatz === now ? { ...cur, reportMadeAt, reportEinsatz: einsatz } : cur)
  }
  /** A job has been handed to the station relay and is not printed yet. Recorded on the blob,
   *  not just in the toast: «in der Warteschlange» is a STATE and a toast is an event, and the
   *  poll behind the toast gives up after 90 s. Whoever opens the Rapport next — after a reload,
   *  on another device — has to see that a print is still outstanding. */
  const holdPrintJob = (id: string, text: PaperText) => {
    if (!canRecord) return
    const at = serverNowIso()
    onSaveMeta((cur) => ({ ...cur, printJob: { id, at, ...text } }))
  }
  /** The job left the queue. `done` is the ONLY status that earns the «Rapport erstellt» stamp, and
   *  only while the Rapport and the Einsatz still say what was printed (`printJob.of`, `.einsatz`) —
   *  a failed or a cancelled job simply stops being outstanding, and `gone` (the relay no longer
   *  knows the job — swept after 7 days) clears WITHOUT stamping: the outcome is unknown, and a
   *  stamp would claim paper that may never have existed.
   *  ⚠️ Settles the NAMED job only, asked on the blob being written: the toast's poll and this
   *  surface's own 15 s poll can both answer for one job, and a late answer must not clear a newer
   *  job – whoever comes second finds another job or none and writes nothing. */
  const settlePrintJob = (jobId: string, status: PrintJobStatus | 'gone') => {
    if (!canRecord) return
    const reportMadeAt = serverNowIso()
    onSaveMeta((cur) => {
      const job = cur.printJob
      if (job?.id !== jobId) return cur
      const made = status === 'done' && (job.of === undefined || job.of === reportKey(cur)) && (job.einsatz === undefined || job.einsatz === saidNow.current().reportEinsatz)
      return { ...cur, ...(made && { reportMadeAt, reportEinsatz: job.einsatz }), printJob: undefined }
    })
  }
  /** The paper of a press, with its signatures on the server. A save that fails or hangs holds
   *  nothing up: the server prints the signatures it has, and says which it has not. */
  const savedPaper = async (also: Partial<ReportMeta>) => {
    const args = await paper(also)
    if ((args.signatures?.length || args.handoverSignature) && saveNow) await withTimeout(saveNow(), SAVE_WAIT_MS).catch(() => {})
    return args
  }
  /** A signature this device calls valid is not on the paper: the line is empty, and whoever
   *  printed hears it (docs/rapport.md · Unterschriften). */
  const sayLeftOff = (roles: string[]) => {
    if (!roles.length) return
    const S = appConfig.copy.signature
    // the server's names: the Rapport's two roles, and `handover` for the receiver of the site
    const label = (r: string) => (r === 'kdt' ? S.roleKdt : r === 'handover' ? S.roleReceiver : S.roleEl)
    toast(fillTemplate(S.leftOff, { roles: roles.map(label).join(', ') }), { icon: 'warn', tone: 'warn' })
  }
  const pdfRunning = useRef(false)
  /** The one door to a PDF, for every button that makes one: asked when the PDF would start, because a
   *  question or a sheet can stand open since the connection went or the last PDF began. */
  const runPdf = async (make: () => Promise<void>) => {
    if (pdfRunning.current) return
    if (!isOnline()) {
      toast(appConfig.copy.preflight.pdfOffline, { icon: 'warn', tone: 'warn' })
      return
    }
    pdfRunning.current = true
    setPdfBusy(true)
    try {
      await make()
    } finally {
      pdfRunning.current = false
      setPdfBusy(false)
    }
  }
  // ONE button (decided 2026-07-18): the server composes the complete rapport — map
  // render included (app/kroki.py) — from pure data. No Druckansicht detour anymore.
  // `also`: the Kroki framing of the same click (startOutput), for the paper alone
  // A paper that cannot be built (`paper` throws at the press) is a failed PDF like any other.
  const downloadPdf = (also: Partial<ReportMeta> = {}) => runPdf(async () => {
    const text = textOf(said())
    try {
      sayLeftOff(await downloadDirectReportPdf(await savedPaper(also)))
      // The PDF is the proof; the next step («Einsatz abschliessen») is the green head tile, which
      // `reportMadeAt` turns on once nothing is open. No toast beside it (owner #31, 30.10.2026).
      stampReportMade(text)
    } catch (e) {
      if (e instanceof NotSaved) {
        toast(appConfig.copy.report.pdfNotSaved, { icon: 'warn', tone: e.why === 'failed' ? 'fail' : 'warn' })
        return
      }
      toast(appConfig.copy.report.pdfFailed, { icon: 'warn', tone: 'fail' })
    }
  })
  /** The sheet «Übergabeprotokoll», the receiver's copy of the handover: a download and nothing
   *  else – it is not the Rapport, so no «Rapport erstellt» stamp, no print job, no Ablage. */
  const downloadHandover = () => runPdf(async () => {
    try {
      sayLeftOff(await downloadHandoverSheetPdf(await savedPaper({})))
    } catch {
      toast(appConfig.copy.report.pdfFailed, { icon: 'warn', tone: 'fail' })
    }
  })
  // Station print relay: hidden unless the deployment runs one (fail-closed backend);
  // the dot mirrors the agent heartbeat, undo cancels while the job is still queued.
  const [printStatus, setPrintStatus] = useState<PrintRelayStatus | null>(null)
  const [printBusy, setPrintBusy] = useState(false)
  const { attempt } = useAttempt(!printStatus)
  useEffect(() => {
    let alive = true
    // after the Rapport's first frame (lib/idle · afterPaint): the relay's row only appears with it
    const cancel = afterPaint(() => { void fetchPrintStatus(editorPrintTransport()).then((s) => { if (alive) setPrintStatus(s) }) })
    return () => { alive = false; cancel() }
  }, [attempt])
  const sendToPrinter = async (also: Partial<ReportMeta> = {}) => {
    const text = textOf(said())
    // ALWAYS confirm — «Ausdrucken» must never produce accidental paper; when the relay is
    // offline the modal doubles as the store-and-forward warning. That one is now the TITLE and
    // nothing else: «Stationsdrucker offline» is the whole statement, and the paragraph under it
    // explaining that the job would be printed later was the sentence that made queuing sound
    // like printing.
    const ok = printStatus?.online
      ? await confirmDialog({ title: R.confirmTitle, message: R.confirmMsg, confirmLabel: R.confirmBtn })
      : await confirmDialog({ title: R.offlineConfirmTitle, message: '', confirmLabel: R.offlineConfirmBtn })
    if (!ok) return
    setPrintBusy(true)
    try {
      const t = editorPrintTransport()
      // the SAME arguments the PDF download sends, signatures included — paper and PDF are one document
      const payload = await readyDirectReportPayload(await savedPaper(also))
      const { jobId, leftOff } = await enqueuePrint(t, incidentId, payload)
      // ⚠️ NOT `stampReportMade`. EINGEREIHT IST NICHT GEDRUCKT: the stamp is the sole condition
      // for the head's green «Einsatz abschliessen» (`closeReady`), and until
      // 22.08. it was set the instant the job left this device — including straight after the
      // dialog that had just said the printer was offline. So the app offered to close an Einsatz
      // whose rapport existed on no sheet of paper anywhere. What is recorded here is the OPEN
      // JOB; the stamp waits for the relay to say `done` (settlePrintJob).
      holdPrintJob(jobId, text)
      // …and the Abschluss offer rides the END of the job's own status chain, not a second toast
      // beside it: the Einsatz is worth closing once the paper is out of the printer.
      trackPrintJob(t, jobId, completeOffer(), {
        relayOffline: !printStatus?.online,
        onSettled: (status) => settlePrintJob(jobId, status),
      })
      // after the job's own pill: with two older jobs still open that one is past the cap and sends
      // out the oldest timed pill (lib/ui · MAX_TOASTS), which would be this warning
      sayLeftOff(leftOff)
    } catch (e) {
      toast(e instanceof PrintUnclear ? R.unclear : R.failed, { icon: 'warn', tone: 'fail' })
    } finally {
      setPrintBusy(false)
    }
  }

  // --- The print job that has NOT come out yet ------------------------------------------------
  //
  // `pollJobUntilDone` gives up after 90 s and its toast is gone from the screen long before
  // that, and nothing ever read the job again — so a Rapport could sit for an hour claiming to
  // have been printed while the relay had never come back. An unresolved job is a STATE: it
  // lives on the blob, it shows under the head, and it is re-read for as long as this surface is
  // open, across a reload and a change of device.
  const pendingJob = meta.printJob
  const [jobBusy, setJobBusy] = useState(false)
  // «Seit X min» must move, on the station clock that stamped the job. Computed from a bare read at render it froze at whatever
  // minute the band appeared in (and read the clock during render, which the purity lint
  // rightly flags) — a minute tick while a job is outstanding keeps the line honest. The
  // interval only exists while the band does; an Einsatz without an open job pays nothing.
  // No synchronous re-read when a job appears (the lint objects to setState in an effect
  // body, and it is not needed): a just-queued job's negative span is clamped to «Seit 0 min»
  // where the band renders it, which is the right sentence until the first tick.
  const [jobNowMs, setJobNowMs] = useState(serverNow)
  useEffect(() => {
    if (!pendingJob) return
    const iv = setInterval(() => setJobNowMs(serverNow()), 60_000)
    return () => clearInterval(iv)
  }, [pendingJob])
  // keyed on the JOB, not on the writer: `settlePrintJob` is re-created every render, so the
  // answer is handled in an effect event that always sees the current one
  const onJobRead = useEffectEvent((jobId: string, s: Awaited<ReturnType<typeof fetchJobStatus>>) => {
    // 'gone' = the relay no longer knows the job (swept after 7 days — the relay-was-down-a-
    // week case). Waiting longer can never resolve it, so stop showing it as open and say so
    // honestly: the outcome is unknown, no «Rapport erstellt» stamp.
    if (s === 'gone') { settlePrintJob(jobId, 'gone'); toast(R.jobGone, { icon: 'warn', tone: 'warn' }); return }
    // null = the relay is unreachable right now, which says nothing about the job — keep it.
    if (!s || s.status === 'queued' || s.status === 'printing') return
    // the open-job row leaves with the settle, so a failure is said here, if nothing has said it yet
    if (s.status === 'failed') sayPrintFailed(jobId)
    settlePrintJob(jobId, s.status)
  })
  const pendingJobId = pendingJob?.id
  useEffect(() => {
    if (!pendingJobId || !canRecord) return
    let alive = true
    const t = editorPrintTransport()
    const read = async () => {
      const s = await fetchJobStatus(t, pendingJobId)
      if (alive) onJobRead(pendingJobId, s)
    }
    void read()
    const iv = setInterval(() => void read(), 15_000)
    return () => { alive = false; clearInterval(iv) }
  }, [pendingJobId, canRecord])
  /** «Prüfen»: ask the relay once, now, and say what came back — including «nothing», which is
   *  its own answer and used to be indistinguishable from «still queued». */
  const checkPrintJob = async () => {
    const job = metaRef.current.printJob
    if (!job) return
    setJobBusy(true)
    const s = await fetchJobStatus(editorPrintTransport(), job.id)
    setJobBusy(false)
    // «nicht mehr auffindbar» and «nicht erreichbar» are different answers: the first is about
    // the JOB (it stopped existing — clear it, outcome unknown), the second about the network.
    // every answer to «Prüfen» is ONE pill: pressing it again replaces the last answer
    if (s === 'gone') { settlePrintJob(job.id, 'gone'); toast(R.jobGone, { icon: 'warn', tone: 'warn', kind: PRINT_CHECK }); return }
    if (!s) { toast(R.jobUnreachable, { icon: 'warn', tone: 'fail', kind: PRINT_CHECK }); return }
    if (s.status === 'done') { settlePrintJob(job.id, 'done'); toast(R.printed, { icon: 'check', tone: 'success', kind: PRINT_CHECK }); return }
    if (s.status === 'failed') { settlePrintJob(job.id, 'failed'); sayPrintFailed(job.id, PRINT_CHECK); return }
    if (s.status === 'cancelled') { settlePrintJob(job.id, 'cancelled'); toast(R.cancelled, { kind: PRINT_CHECK }); return }
    // still under way: the neutral printer glyph, red is a failure's (FEEDBACK.11)
    toast(s.status === 'printing' ? R.printing : R.queued, { icon: 'printer', kind: PRINT_CHECK })
  }
  /** Give up on a job that is still in the queue. Refused once the agent has claimed it — the
   *  paper may already be moving, and the button says so rather than pretending. */
  const dropPrintJob = async () => {
    const job = metaRef.current.printJob
    if (!job) return
    setJobBusy(true)
    const res = await cancelPrint(editorPrintTransport(), job.id)
    setJobBusy(false)
    // cancelled: the job row leaves – only a refusal is said
    if (res === 'cancelled') { settlePrintJob(job.id, 'cancelled'); return }
    // The three refusals mean three different things (see printRelay · CancelOutcome):
    // «zu spät» only when the relay actually SAID the job is past cancelling — a network
    // failure used to wear the same words, claiming knowledge nobody had.
    if (res === 'gone') { settlePrintJob(job.id, 'gone'); toast(R.jobGone, { icon: 'warn', tone: 'warn' }); return }
    if (res === 'unreachable') { toast(R.jobUnreachable, { icon: 'warn', tone: 'fail' }); return }
    toast(R.undoTooLate, { icon: 'warn', tone: 'warn' })
  }

  return { printStatus, pdfBusy, printBusy, pendingJob, jobNowMs, jobBusy, downloadPdf, downloadHandover, sendToPrinter, checkPrintJob, dropPrintJob }
}
