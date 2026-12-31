// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const io = vi.hoisted(() => ({ page: vi.fn(), share: vi.fn() }))
const doc = {
  numPages: 1,
  getPage: async () => ({
    getViewport: () => ({ width: 100, height: 140 }), cleanup: () => {},
    render: () => ({ promise: io.page() as Promise<void>, cancel: () => {} }),
  }),
}
vi.mock('../lib/pdfRaster', async (orig) => ({ ...(await orig<typeof import('../lib/pdfRaster')>()), loadDoc: async () => doc, loadDocTimed: async () => doc, evictPlan: () => {} }))
vi.mock('../lib/pdfJumps', async (orig) => ({ ...(await orig<typeof import('../lib/pdfJumps')>()), pdfJumps: async () => [] }))
vi.mock('../lib/pdfDiagnosis', () => ({ diagnosePdfFailure: () => new Promise(() => {}) }))
vi.mock('../lib/pdfPageCache', async (orig) => ({ ...(await orig<typeof import('../lib/pdfPageCache')>()), cachedPdfPage: () => null, snapshotPdfPage: () => {} }))
vi.mock('../lib/pdfShare', () => ({ sharePdf: io.share }))

import { appConfig } from '../config/appConfig'
import { PdfScroller } from './PdfScroller'

const P = appConfig.copy.pdf
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { constructor(private cb: (e: unknown[]) => void) {} observe() { this.cb([{ contentRect: { width: 800, height: 600 } }]) } unobserve() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as never)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('a page that could not be drawn is an error with a retry, no blank page', async () => {
  io.page.mockRejectedValueOnce(new Error('out of memory')).mockResolvedValue(undefined)
  const { container } = render(<PdfScroller url="/plans/pv.pdf" bare onShareFailed={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: P.retry }))
  await waitFor(() => expect(container.querySelector('canvas')).toBeTruthy())
  expect(screen.queryByRole('button', { name: P.retry })).toBeNull()
})

it('says so when the plan could not be handed to another app', async () => {
  io.page.mockResolvedValue(undefined)
  io.share.mockRejectedValue(new Error('offline'))
  const failed = vi.fn()
  render(<PdfScroller url="/plans/pv.pdf" bare onShareFailed={failed} />)
  fireEvent.click(await screen.findByRole('button', { name: P.openIn }))
  await waitFor(() => expect(failed).toHaveBeenCalled())
})
