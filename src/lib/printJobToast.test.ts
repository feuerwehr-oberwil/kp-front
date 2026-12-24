// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import { sayPrintFailed, trackPrintJob } from './printJobToast'
import { editorPrintTransport, type PrintJobStatus } from './printRelay'
import { dismissToast, toast, updateToast } from './ui'

vi.mock('./ui', () => ({ toast: vi.fn(() => 'pill'), updateToast: vi.fn(), dismissToast: vi.fn() }))

const FAILED = appConfig.copy.printRelay.printFailed
/** how often a failure was said, on whichever pill */
const saidFailed = () => [
  ...vi.mocked(toast).mock.calls.map(([text]) => text),
  ...vi.mocked(updateToast).mock.calls.map(([, text]) => text),
].filter((text) => text === FAILED).length

/** the relay's answer, as the test sets it */
let status: PrintJobStatus
let reads: number

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  status = 'printing'; reads = 0
  vi.stubGlobal('fetch', vi.fn(async () => { reads++; return { ok: true, status: 200, json: async () => ({ status }) } as Response }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000)

describe('trackPrintJob after its toast gave up (90 s)', () => {
  it('a job the server gives up later is said once, whoever hears it first', async () => {
    trackPrintJob(editorPrintTransport(''), 'late')
    await minutes(30)
    expect(saidFailed()).toBe(0)
    status = 'failed'
    await minutes(10)
    expect(saidFailed()).toBe(1)
    sayPrintFailed('late') // the Rapport's own read
    expect(saidFailed()).toBe(1)
  })

  it('a tablet that slept goes on asking when it wakes', async () => {
    trackPrintJob(editorPrintTransport(''), 'asleep')
    await minutes(5)
    vi.setSystemTime(Date.now() + 60 * 60_000) // no timer runs while the device sleeps
    await minutes(1)
    status = 'failed'
    await minutes(1)
    expect(saidFailed()).toBe(1)
  })

  it('never writes the caller’s record any more, and does not announce a late print', async () => {
    const onSettled = vi.fn()
    trackPrintJob(editorPrintTransport(''), 'slow', undefined, { onSettled })
    await minutes(3)
    const pills = vi.mocked(toast).mock.calls.length
    status = 'done'
    await minutes(1)
    expect(vi.mocked(toast).mock.calls).toHaveLength(pills)
    expect(onSettled).not.toHaveBeenCalled()
  })

  it('asks four times a minute, until the server’s own limit has passed', async () => {
    trackPrintJob(editorPrintTransport(''), 'stuck')
    await minutes(2)
    const start = reads
    await minutes(10)
    expect(reads - start).toBe(40)
    await minutes(35)
    const end = reads
    await minutes(60)
    expect(reads).toBe(end)
  })
})

describe('a failure while the toast still stands', () => {
  it('is said once, on a pill of its own (the live one may be closed)', async () => {
    status = 'failed'
    trackPrintJob(editorPrintTransport(''), 'jam')
    await minutes(1)
    expect(dismissToast).toHaveBeenCalledWith('pill')
    expect(saidFailed()).toBe(1)
    sayPrintFailed('jam')
    expect(saidFailed()).toBe(1)
  })

  it('«Prüfen» said it first: the live pill only leaves', async () => {
    trackPrintJob(editorPrintTransport(''), 'checked')
    await vi.advanceTimersByTimeAsync(100)
    sayPrintFailed('checked')
    status = 'failed'
    await minutes(1)
    expect(dismissToast).toHaveBeenCalledWith('pill')
    expect(saidFailed()).toBe(1)
  })
})

it('in a background tab it waits until the page is looked at again', () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  sayPrintFailed('away')
  expect(saidFailed()).toBe(0)
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  document.dispatchEvent(new Event('visibilitychange'))
  expect(saidFailed()).toBe(1)
  hidden.mockRestore()
})
