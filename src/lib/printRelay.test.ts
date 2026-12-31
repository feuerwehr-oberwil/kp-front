import { afterEach, describe, expect, it, vi } from 'vitest'
import { cancelPrint, capturePrintTransport, editorPrintTransport, enqueuePrint, fetchJobStatus, fetchPrintStatus, pollJobUntilDone, prewarmPrint, PrintUnclear } from './printRelay'
import { captureApi } from './captureClient'
import { onReachable } from './connectivity'
import { buildZeitplanPayload, printZeitplan } from './zeitplanPrint'

const jsonResponse = (body: unknown, ok = true, status = 200) =>
  ({ ok, status, json: async () => body }) as Response

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('print transports', () => {
  it('editor transport uses the kiosk-cookie routes', () => {
    const t = editorPrintTransport('')
    expect(t.statusUrl).toBe('/api/print/status')
    expect(t.enqueueUrl('inc-1')).toBe('/api/incidents/inc-1/report/print')
    expect(t.prewarmUrl('inc-1')).toBe('/api/incidents/inc-1/report/print/prewarm')
    expect(t.jobUrl('job-1')).toBe('/api/print-jobs/job-1')
    expect(t.cancelUrl('job-1')).toBe('/api/print-jobs/job-1')
    expect(t.headers).toBeUndefined()
  })

  it('capture transport uses the poster-token routes + header', () => {
    const t = capturePrintTransport('tok-123')
    expect(t.statusUrl).toBe('/api/capture/print/status')
    expect(t.enqueueUrl('inc-1')).toBe('/api/capture/incidents/inc-1/report/print')
    expect(t.prewarmUrl('inc-1')).toBe('/api/capture/incidents/inc-1/report/print/prewarm')
    expect(t.jobUrl('job-1')).toBe('/api/capture/print-jobs/job-1')
    expect(t.cancelUrl('job-1')).toBe('/api/capture/print-jobs/job-1')
    expect(t.headers).toEqual({ 'X-Capture-Token': 'tok-123' })
  })

  it('escapes ids in urls', () => {
    const t = editorPrintTransport('')
    expect(t.enqueueUrl('a/b')).toBe('/api/incidents/a%2Fb/report/print')
  })
})

describe('fetchPrintStatus', () => {
  it('maps the backend shape', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ available: true, online: false })))
    expect(await fetchPrintStatus(editorPrintTransport(''))).toEqual({ available: true, online: false })
  })

  it('returns null on http error or network failure (button stays hidden)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, false, 403)))
    expect(await fetchPrintStatus(editorPrintTransport(''))).toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    expect(await fetchPrintStatus(editorPrintTransport(''))).toBeNull()
  })
})

describe('enqueuePrint / cancelPrint', () => {
  it('posts the payload as a form field and resolves the job id', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ job_id: 'j1', status: 'queued' }))
    vi.stubGlobal('fetch', fetchMock)
    const job = await enqueuePrint(editorPrintTransport(''), 'inc-1', { a: 1 })
    expect(job).toEqual({ jobId: 'j1', leftOff: [] })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/incidents/inc-1/report/print')
    expect(init.method).toBe('POST')
    expect((init.body as FormData).get('payload')).toBe('{"a":1}')
  })

  it('throws on non-2xx enqueue (fail-closed backend)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, false, 403)))
    await expect(enqueuePrint(editorPrintTransport(''), 'inc-1', {})).rejects.toThrow('403')
  })

  it('the same paper sent again after no answer goes out under the same id, and the next print under a new one', async () => {
    const sent: string[] = []
    const answers = [() => { throw new TypeError('Failed to fetch') }, () => jsonResponse({}, false, 504), () => jsonResponse({ job_id: 'j1' }), () => jsonResponse({ job_id: 'j2' })]
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(String((init.body as FormData).get('job_id')))
      return answers.shift()!()
    }))
    const press = (at: string) => enqueuePrint(editorPrintTransport(''), 'inc-1', { generatedAt: at, text: 'x', plans: [{ caption: `Stand ${at}` }] })
    await expect(press('08:00')).rejects.toBeInstanceOf(PrintUnclear)
    await expect(press('08:01')).rejects.toBeInstanceOf(PrintUnclear)
    expect((await press('08:02')).jobId).toBe('j1')
    await press('08:03')
    expect(sent[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(sent.slice(1, 3)).toEqual([sent[0], sent[0]])
    expect(sent[3]).not.toBe(sent[0])
  })

  it('a Zeitplan whose answer broke off keeps its id for the next press', async () => {
    const sent: string[] = []
    const answers = [{ ok: true, status: 200, json: () => Promise.reject(new TypeError('network error')) }, jsonResponse({ job_id: 'j1' })]
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(String((init.body as FormData).get('job_id')))
      return answers.shift()
    }))
    const press = (now: string) => printZeitplan('inc-1', buildZeitplanPayload([], {}, [], { title: 'Brand' }, now))
    await expect(press('2026-12-31T08:00:00Z')).rejects.toBeInstanceOf(PrintUnclear)
    expect(await press('2026-12-31T08:01:00Z')).toBe('j1')
    expect(sent[1]).toBe(sent[0])
  })

  it('an Einsatzende in the minute of the first press, or a login that ran out in between, makes no second paper', async () => {
    const sent: string[] = []
    const answers = [jsonResponse({}, false, 504), jsonResponse({}, false, 401), jsonResponse({ job_id: 'j1' })]
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(String((init.body as FormData).get('job_id')))
      return answers.shift()
    }))
    const press = (at: string) => enqueuePrint(editorPrintTransport(''), 'inc-1', { generatedAt: at, endedAt: '08:00', plans: [{ caption: `Stand ${at}` }] })
    await expect(press('08:00')).rejects.toBeInstanceOf(PrintUnclear)
    await expect(press('08:01')).rejects.toThrow('401')
    expect((await press('08:02')).jobId).toBe('j1')
    expect(new Set(sent).size).toBe(1)
  })

  it.each([['no answer', () => { throw new TypeError('Failed to fetch') }], ['a proxy’s 503', () => jsonResponse({}, false, 503)]])('the poster hears of its next answer after %s to the printer question', async (_, answer) => {
    const heard = vi.fn()
    const off = onReachable(heard)
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/print/status')) return answer()
      return { ...jsonResponse([]), headers: new Headers() }
    }))
    expect(await fetchPrintStatus(capturePrintTransport('t'))).toBeNull()
    await captureApi.roster('t')
    expect(heard).toHaveBeenCalledTimes(1)
    off()
  })

  // Four outcomes, because they get four different sentences: «zu spät» is only true when the
  // relay SAID so (409); a 404 means the job stopped existing; a network failure knows nothing
  // about the job and used to be dressed up as «zu spät» anyway.
  it('cancel distinguishes cancelled / late / gone / unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ status: 'cancelled' })))
    expect(await cancelPrint(editorPrintTransport(''), 'j1')).toBe('cancelled')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, false, 409)))
    expect(await cancelPrint(editorPrintTransport(''), 'j1')).toBe('late')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, false, 404)))
    expect(await cancelPrint(editorPrintTransport(''), 'j1')).toBe('gone')
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    expect(await cancelPrint(editorPrintTransport(''), 'j1')).toBe('unreachable')
  })
})

describe('fetchJobStatus', () => {
  it('maps the lifecycle shape', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ status: 'printing', error: null })))
    expect(await fetchJobStatus(editorPrintTransport(''), 'j1')).toEqual({ status: 'printing', error: null })
  })
  // «gone» and «unreachable» are different answers: a 404 says the job stopped existing (the
  // backend sweeps jobs after 7 days — waiting longer can never resolve it), any other failure
  // says nothing about the job. Folding the 404 into null kept a swept job «offen» for ever.
  it('returns gone on 404 (the job no longer exists)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, false, 404)))
    expect(await fetchJobStatus(editorPrintTransport(''), 'j1')).toBe('gone')
  })
  it('returns null on other errors (caller keeps last known state)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, false, 502)))
    expect(await fetchJobStatus(editorPrintTransport(''), 'j1')).toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    expect(await fetchJobStatus(editorPrintTransport(''), 'j1')).toBeNull()
  })
})

describe('pollJobUntilDone', () => {
  it('reports each status change and stops at a terminal state', async () => {
    const seq = ['queued', 'printing', 'done']
    let i = 0
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ status: seq[Math.min(i++, seq.length - 1)] })))
    const seen: string[] = []
    const final = await pollJobUntilDone(editorPrintTransport(''), 'j1', (s) => seen.push(s.status), { intervalMs: 0 })
    expect(seen).toEqual(['queued', 'printing', 'done'])
    expect(final?.status).toBe('done')
  })

  it('gives up at the timeout without a terminal state', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ status: 'queued' })))
    const final = await pollJobUntilDone(editorPrintTransport(''), 'j1', () => {}, { intervalMs: 0, timeoutMs: 5 })
    expect(final?.status).toBe('queued')
  })
})

describe('prewarmPrint', () => {
  it('posts the payload and swallows failures (best-effort)', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('offline') })
    vi.stubGlobal('fetch', fetchMock)
    await expect(prewarmPrint(editorPrintTransport(''), 'inc-1', { a: 1 })).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith('/api/incidents/inc-1/report/print/prewarm', expect.objectContaining({ method: 'POST' }))
  })
})
