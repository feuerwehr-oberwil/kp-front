// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { appConfig } from '../config/appConfig'
import { fillTemplate } from '../lib/format'
import { NotSaved } from '../lib/download'
import { confirmDialog, toast } from '../lib/ui'
import { enqueuePrint, fetchJobStatus, fetchPrintStatus, PrintUnclear } from '../lib/printRelay'
import { trackPrintJob } from '../lib/printJobToast'
import { downloadDirectReportPdf, downloadHandoverSheetPdf, type DirectReportArgs } from '../lib/reportPdfDirect'
import { serverRoundTrip } from '../lib/jsonb.test-utils'
import { noteAnswered, noteUnreached } from '../lib/connectivity'
import { noteServerTime, resetServerClock, serverNow } from '../lib/serverClock'
import type { ReportMeta, SaveReportMeta } from '../lib/workspace'
import { useReportOutput } from './useReportOutput'

vi.mock('../lib/ui', async (orig) => ({
  ...(await orig<typeof import('../lib/ui')>()),
  confirmDialog: vi.fn(async () => true),
  toast: vi.fn(),
}))
vi.mock('../lib/printRelay', async (orig) => ({
  ...(await orig<typeof import('../lib/printRelay')>()),
  fetchPrintStatus: vi.fn(async () => ({ available: true, online: true })),
  fetchJobStatus: vi.fn(async () => ({ status: 'queued' })),
  enqueuePrint: vi.fn(async () => ({ jobId: 'j1', leftOff: [] as string[] })),
}))
vi.mock('../lib/printJobToast', async (orig) => ({ ...(await orig<typeof import('../lib/printJobToast')>()), trackPrintJob: vi.fn() }))
vi.mock('../lib/reportPdfDirect', async (orig) => ({
  ...(await orig<typeof import('../lib/reportPdfDirect')>()),
  readyDirectReportPayload: vi.fn(async () => ({})),
  downloadDirectReportPdf: vi.fn(async () => [] as string[]),
  downloadHandoverSheetPdf: vi.fn(async () => [] as string[]),
}))

const R = appConfig.copy.printRelay
// what the paper carries is the form's business: the output only hands it on
const PAPER = {} as DirectReportArgs

/** The hook as ReportPreflight drives it: `rerender({ meta })` is the form's next render, with
 *  its `metaRef` caught up. `blob` is the record itself (IncidentWorkspace · saveReportMeta): a
 *  write lands on it at once, and it goes on changing after the Rapport is left. `onSaveMeta`
 *  sees each blob written, not the updaters that found nothing to write. */
function setup(meta: ReportMeta = {}, paper: () => Promise<DirectReportArgs> = async () => PAPER, saveNow?: () => Promise<void>) {
  const metaRef = { current: meta }
  const blob = { current: meta }
  const onSaveMeta = vi.fn<(next: ReportMeta) => void>()
  const save: SaveReportMeta = (write) => {
    const next = typeof write === 'function' ? write(blob.current) : write
    if (next === blob.current) return
    blob.current = next
    onSaveMeta(next)
  }
  const view = renderHook(({ meta }: { meta: ReportMeta }) => useReportOutput({
    incidentId: 'inc', meta, metaRef, canRecord: true, onSaveMeta: save,
    paper, said: () => meta, completeOffer: () => undefined, saveNow,
  }), { initialProps: { meta } })
  const next = (m: ReportMeta) => { blob.current = m; metaRef.current = m; view.rerender({ meta: m }) }
  return { ...view, onSaveMeta, next, blob }
}
// let the mocked relay answer (its promises resolve on microtasks)
const flush = () => act(async () => {})

beforeEach(() => vi.clearAllMocks())
// a hook left mounted asks for the printer after its first frame – in the middle of the next test
afterEach(cleanup)
afterEach(() => vi.useRealTimers())
afterEach(() => { window.dispatchEvent(new Event('online')) })

describe('useReportOutput · the PDF', () => {
  it.each(['saved', 'cancelled', 'failed'] as const)('records native PDF outcome %s correctly', async (outcome) => {
    if (outcome !== 'saved') vi.mocked(downloadDirectReportPdf).mockRejectedValueOnce(new NotSaved(outcome))
    const { result, onSaveMeta } = setup()
    await act(() => result.current.downloadPdf())
    if (outcome === 'saved') {
      expect(onSaveMeta).toHaveBeenCalledWith(expect.objectContaining({ reportMadeAt: expect.any(String) }))
    } else {
      expect(onSaveMeta).not.toHaveBeenCalled()
      expect(toast).toHaveBeenCalledWith(appConfig.copy.report.pdfNotSaved, expect.anything())
    }
  })

  it('starts no PDF without a connection, and only one at a time – every door to it', async () => {
    const { result } = setup()
    const { downloadPdf, downloadHandover } = result.current // a door keeps the render it was drawn in
    window.dispatchEvent(new Event('offline'))
    await act(async () => { await downloadPdf(); await downloadHandover() })
    expect(downloadDirectReportPdf).not.toHaveBeenCalled()
    expect(downloadHandoverSheetPdf).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith(appConfig.copy.preflight.pdfOffline, expect.anything())

    window.dispatchEvent(new Event('online'))
    let done = (_leftOff: string[]) => {}
    vi.mocked(downloadDirectReportPdf).mockReturnValueOnce(new Promise((r) => { done = r }))
    let first = Promise.resolve()
    await act(async () => { first = downloadPdf(); await downloadPdf(); await downloadHandover() })
    expect(downloadDirectReportPdf).toHaveBeenCalledTimes(1)
    expect(downloadHandoverSheetPdf).not.toHaveBeenCalled()
    await act(async () => { done([]); await first })
    await act(() => downloadPdf())
    expect(downloadDirectReportPdf).toHaveBeenCalledTimes(2)
  })

  it('says a draft that cannot be built and frees «PDF» for the next press', async () => {
    // ReportPreflight · paperOf builds the draft at the press, so its throw is synchronous
    const paper = vi.fn<() => Promise<DirectReportArgs>>()
      .mockImplementationOnce(() => { throw new Error('buildDraft') })
      .mockResolvedValue(PAPER)
    const { result, onSaveMeta } = setup({}, paper)
    await flush()
    await act(() => result.current.downloadPdf())
    expect(toast).toHaveBeenCalledWith(appConfig.copy.report.pdfFailed, expect.objectContaining({ tone: 'fail' }))
    expect(result.current.pdfBusy).toBe(false)
    expect(onSaveMeta).not.toHaveBeenCalled()
    // the second press makes the PDF and stamps it
    await act(() => result.current.downloadPdf())
    expect(downloadDirectReportPdf).toHaveBeenCalledWith(PAPER)
    expect(onSaveMeta.mock.calls[0][0].reportMadeAt).toBeDefined()
  })

  it.each([['corrected', 'neu', undefined], ['corrected and taken back', 'alt', expect.any(String)]])(
    'a text %s while the PDF is made', async (_, summary, reportMadeAt) => {
      let made: (leftOff: string[]) => void = () => {}
      vi.mocked(downloadDirectReportPdf).mockImplementationOnce(() => new Promise((done) => { made = done }))
      const { result, next, blob } = setup({ summary: 'alt' })
      await flush()
      let pdf = Promise.resolve()
      act(() => { pdf = result.current.downloadPdf() })
      await flush()
      next({ summary: 'neu' })
      next({ summary })
      await act(async () => { made([]); await pdf })
      expect(blob.current.reportMadeAt).toEqual(reportMadeAt)
    })
})

// the server prints only a signature it has stored (backend · report/signed_part)
describe('useReportOutput · a signed paper', () => {
  const signed = { signatures: [{ role: 'el' }] } as DirectReportArgs
  const S = appConfig.copy.signature

  it('is saved before it goes out, and goes out when the save fails too', async () => {
    const steps: string[] = []
    const saveNow = vi.fn(async () => { steps.push('save'); throw new Error('offline') })
    vi.mocked(downloadDirectReportPdf).mockImplementationOnce(async () => { steps.push('pdf'); return [] })
    const { result } = setup({}, async () => signed, saveNow)
    await flush()
    await act(() => result.current.downloadPdf())
    expect(steps).toEqual(['save', 'pdf'])
    expect(toast).not.toHaveBeenCalled()
  })

  it('says which signature is not on the paper – PDF and printer', async () => {
    vi.mocked(downloadDirectReportPdf).mockResolvedValueOnce(['kdt'])
    vi.mocked(enqueuePrint).mockResolvedValueOnce({ jobId: 'j1', leftOff: ['el', 'kdt'] })
    const { result } = setup({}, async () => signed)
    await flush()
    await act(() => result.current.downloadPdf())
    await act(() => result.current.sendToPrinter())
    expect(vi.mocked(toast).mock.calls.map(([text]) => text)).toEqual(
      [S.roleKdt, `${S.roleEl}, ${S.roleKdt}`].map((roles) => fillTemplate(S.leftOff, { roles })))
    // the job's pill first: past the cap it sends out the oldest timed one (lib/ui · MAX_TOASTS)
    expect(vi.mocked(trackPrintJob).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(toast).mock.invocationCallOrder[1])
  })

  it('does not wait for a save that hangs', async () => {
    vi.useFakeTimers()
    const { result } = setup({}, async () => signed, () => new Promise(() => {}))
    await act(async () => { const pdf = result.current.downloadPdf(); await vi.advanceTimersByTimeAsync(5_000); await pdf })
    vi.useRealTimers()
    expect(downloadDirectReportPdf).toHaveBeenCalledTimes(1)
  })

  it('an unsigned paper does not wait for a save', async () => {
    const saveNow = vi.fn(async () => {})
    const { result } = setup({}, undefined, saveNow)
    await flush()
    await act(() => result.current.downloadPdf())
    expect(saveNow).not.toHaveBeenCalled()
  })
})

describe('useReportOutput · the station printer', () => {
  it('records a queued job as outstanding – never as a rapport made', async () => {
    const { result, onSaveMeta, next } = setup()
    await flush()
    await act(() => result.current.sendToPrinter())
    expect(enqueuePrint).toHaveBeenCalledWith(expect.anything(), 'inc', {})
    const held = onSaveMeta.mock.calls[0][0]
    expect(held.printJob?.id).toBe('j1')
    expect(held.reportMadeAt).toBeUndefined()
    // the relay still says «queued» on the surface's own read: nothing is stamped
    next(held)
    await flush()
    expect(fetchJobStatus).toHaveBeenCalledWith(expect.anything(), 'j1')
    expect(onSaveMeta).toHaveBeenCalledTimes(1)
    expect(result.current.pendingJob?.id).toBe('j1')
  })

  it('settles a job once when the toast and the surface poll both answer «done»', async () => {
    const { result, onSaveMeta, next } = setup()
    await flush()
    await act(() => result.current.sendToPrinter())
    vi.mocked(fetchJobStatus).mockResolvedValueOnce({ status: 'done' })
    next(onSaveMeta.mock.calls[0][0])
    await flush()
    // the surface's own read settled it: the job leaves, the rapport is stamped
    expect(onSaveMeta).toHaveBeenCalledTimes(2)
    const settled = onSaveMeta.mock.calls[1][0]
    expect(settled.printJob).toBeUndefined()
    expect(settled.reportMadeAt).toBeDefined()
    // …and the toast's poll reports the same job before the form has rendered the settle
    const onSettled = vi.mocked(trackPrintJob).mock.calls[0][3]?.onSettled
    expect(onSettled).toBeTypeOf('function')
    act(() => onSettled?.('done'))
    expect(onSaveMeta).toHaveBeenCalledTimes(2)
  })

  it('says a failed job, clears it without a stamp and frees «Prüfen»', async () => {
    const { result, onSaveMeta } = setup({ printJob: { id: 'jam', at: '2026-11-26T08:00:00.000Z' } })
    await flush()
    onSaveMeta.mockClear()
    vi.mocked(fetchJobStatus).mockResolvedValueOnce({ status: 'failed', error: 'paper jam' })
    await act(() => result.current.checkPrintJob())
    expect(toast).toHaveBeenCalledWith(R.printFailed, expect.objectContaining({ tone: 'fail' }))
    expect(onSaveMeta).toHaveBeenCalledTimes(1)
    expect(onSaveMeta.mock.calls[0][0]).toEqual({ printJob: undefined })
    expect(result.current.jobBusy).toBe(false)
  })

  it('says a job that failed long after its toast is gone, once', async () => {
    const { onSaveMeta, next } = setup()
    await flush()
    vi.mocked(fetchJobStatus).mockResolvedValueOnce({ status: 'failed', error: 'agent gone' })
    next({ printJob: { id: 'dead', at: new Date().toISOString() } })
    await flush()
    expect(toast).toHaveBeenCalledExactlyOnceWith(R.printFailed, expect.objectContaining({ tone: 'fail' }))
    expect(onSaveMeta).toHaveBeenCalledExactlyOnceWith({ printJob: undefined })
  })

  it('frees «Ausdrucken» and says so when the job cannot be queued', async () => {
    vi.mocked(enqueuePrint).mockRejectedValueOnce(new Error('503'))
    const { result, onSaveMeta } = setup()
    await flush()
    await act(() => result.current.sendToPrinter())
    expect(confirmDialog).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith(R.failed, expect.objectContaining({ tone: 'fail' }))
    expect(onSaveMeta).not.toHaveBeenCalled()
    expect(result.current.printBusy).toBe(false)
  })

  it('an answer after the Rapport was left keeps what was entered since – and its old paper earns no stamp', async () => {
    const { result, onSaveMeta, next, unmount, blob } = setup({ summary: 'alt' })
    await flush()
    await act(() => result.current.sendToPrinter())
    next(blob.current)
    await flush()
    unmount()
    blob.current = { ...blob.current, summary: 'neu', endedAt: '2026-12-22T20:00:00Z' }
    vi.mocked(trackPrintJob).mock.calls[0][3]?.onSettled?.('done')
    expect(blob.current).toEqual({ summary: 'neu', endedAt: '2026-12-22T20:00:00Z', printJob: undefined })
    expect(onSaveMeta).toHaveBeenCalledTimes(2)
  })

  it.each<[string, (held: ReportMeta) => ReportMeta]>([
    ['the server sent the record back with its keys re-sorted', (held) => serverRoundTrip(held)],
    ['only the picture framing was written since', (held) => ({ ...held, krokiPrint: { landscape: true } })],
    ['the job was queued by an older version', ({ printJob, ...held }) => ({ ...held, printJob: printJob && { id: printJob.id, at: printJob.at } })],
  ])('a finished print is stamped although %s', async (_, since) => {
    const { result, next, blob } = setup({ summary: 'Brand', gerettete: { tiere: 1, personen: 2 }, endedAt: '2026-12-22T20:00:00Z' })
    await flush()
    await act(() => result.current.sendToPrinter())
    next(since(blob.current))
    act(() => vi.mocked(trackPrintJob).mock.calls[0][3]?.onSettled?.('done'))
    expect(blob.current.reportMadeAt).toEqual(expect.any(String))
    expect(blob.current.printJob).toBeUndefined()
  })

  it('the stamp keeps the Einsatzdaten of the press, for a PDF and for a print', async () => {
    const { result, blob } = setup({ reportEinsatz: 'press' })
    await flush()
    await act(() => result.current.downloadPdf())
    expect(blob.current).toEqual({ reportEinsatz: 'press', reportMadeAt: expect.any(String) })
    await act(() => result.current.sendToPrinter())
    blob.current = { ...blob.current, reportEinsatz: 'older paper' }
    act(() => vi.mocked(trackPrintJob).mock.calls[0][3]?.onSettled?.('done'))
    expect(blob.current).toEqual({ reportEinsatz: 'press', reportMadeAt: expect.any(String), printJob: undefined })
  })

  it('a PDF or a print of the old Einsatzdaten that ends after the correction leaves the mark of the new paper', async () => {
    let made: (leftOff: string[]) => void = () => {}
    vi.mocked(downloadDirectReportPdf).mockImplementationOnce(() => new Promise((done) => { made = done }))
    const { result, next, blob } = setup({ reportEinsatz: 'press' })
    await flush()
    await act(() => result.current.sendToPrinter())
    let pdf = Promise.resolve()
    act(() => { pdf = result.current.downloadPdf() })
    await flush()
    const paper = { reportEinsatz: 'corrected', reportMadeAt: '2026-12-23T12:00:00Z' }
    next({ ...blob.current, ...paper })
    await act(async () => { made([]); await pdf })
    act(() => vi.mocked(trackPrintJob).mock.calls[0][3]?.onSettled?.('done'))
    expect(blob.current).toEqual({ ...paper, printJob: undefined })
  })

  it('a text corrected while the print is confirmed and queued is not on that paper', async () => {
    let queued: (job: { jobId: string; leftOff: string[] }) => void = () => {}
    vi.mocked(enqueuePrint).mockImplementationOnce(() => new Promise((done) => { queued = done }))
    const { result, next, blob } = setup({ summary: 'alt' })
    await flush()
    let sent = Promise.resolve()
    act(() => { sent = result.current.sendToPrinter() })
    await flush()
    next({ summary: 'neu' })
    await act(async () => { queued({ jobId: 'j1', leftOff: [] }); await sent })
    act(() => vi.mocked(trackPrintJob).mock.calls[0][3]?.onSettled?.('done'))
    expect(blob.current).toEqual({ summary: 'neu', printJob: undefined })
  })

  it('a job queued after the Rapport was left is settled too', async () => {
    let queued: (job: { jobId: string; leftOff: string[] }) => void = () => {}
    vi.mocked(enqueuePrint).mockImplementationOnce(() => new Promise((done) => { queued = done }))
    const { result, unmount, blob } = setup()
    await flush()
    let sent = Promise.resolve()
    act(() => { sent = result.current.sendToPrinter() })
    await flush()
    unmount()
    queued({ jobId: 'late', leftOff: [] })
    await sent
    expect(blob.current.printJob?.id).toBe('late')
    vi.mocked(trackPrintJob).mock.calls[0][3]?.onSettled?.('done')
    expect(blob.current).toEqual({ printJob: undefined, reportMadeAt: expect.any(String) })
  })

  it('an answer after the Rapport was left does not touch a newer job', async () => {
    const { result, next, unmount, blob } = setup()
    await flush()
    await act(() => result.current.sendToPrinter())
    next(blob.current)
    await flush()
    unmount()
    const newer = { printJob: { id: 'j2', at: '2026-12-22T20:00:00Z' } }
    blob.current = newer
    vi.mocked(trackPrintJob).mock.calls[0][3]?.onSettled?.('done')
    expect(blob.current).toBe(newer)
  })

  it('counts the wait of an open job on the station clock, also on a device two hours fast', async () => {
    vi.useFakeTimers()
    const now = Date.now()
    noteServerTime(new Date(now - 2 * 3_600_000).toISOString(), now, now)
    try {
      const at = serverNow()
      const { result } = setup({ printJob: { id: 'j1', at: new Date(at).toISOString() } })
      const waited = () => Math.round((result.current.jobNowMs - at) / 60_000)
      expect(waited()).toBe(0)
      await act(() => vi.advanceTimersByTimeAsync(60_000))
      expect(waited()).toBe(1)
    } finally { resetServerClock() }
  })

  it('stops reading the open job once the surface is gone', async () => {
    vi.useFakeTimers()
    const { unmount } = setup({ printJob: { id: 'j1', at: '2026-11-26T08:00:00.000Z' } })
    await flush()
    await act(() => vi.advanceTimersByTimeAsync(15_000))
    expect(fetchJobStatus).toHaveBeenCalledTimes(2)
    unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchJobStatus).toHaveBeenCalledTimes(2)
  })
})

describe('useReportOutput · the printer on a weak link', () => {
  it('asks for the printer again when the server answers again', async () => {
    vi.mocked(fetchPrintStatus).mockResolvedValueOnce(null)
    const { result } = setup()
    await vi.waitFor(() => expect(fetchPrintStatus).toHaveBeenCalledTimes(1))
    await flush()
    expect(result.current.printStatus).toBeNull()
    act(() => { noteUnreached(); noteAnswered() })
    await vi.waitFor(() => expect(result.current.printStatus).toMatchObject({ available: true }))
  })

  it('a print without an answer is unclear, never failed', async () => {
    vi.mocked(enqueuePrint).mockRejectedValueOnce(new PrintUnclear())
    const { result } = setup()
    await act(() => result.current.sendToPrinter())
    expect(toast).toHaveBeenCalledWith(R.unclear, expect.anything())
    expect(toast).not.toHaveBeenCalledWith(R.failed, expect.anything())
  })
})
