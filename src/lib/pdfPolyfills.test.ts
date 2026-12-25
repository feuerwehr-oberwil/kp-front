import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// A plan on a browser that lacks what pdf.js takes for granted (25.12.2026: an iPad on iOS 16 and an
// Android WebView 111 said «zu alt», a WebView 128 «r.toHex is not a function»). The real pdf.js and
// its real worker run here; the worker entry registers itself, so pdf.js uses it on this thread.

type Host = Record<string, unknown>
const MISSING: [Host, string[]][] = [
  [Promise as unknown as Host, ['withResolvers', 'try']],
  [ArrayBuffer.prototype as unknown as Host, ['transferToFixedLength']],
  [Map.prototype as unknown as Host, ['getOrInsert', 'getOrInsertComputed']],
  [Uint8Array as unknown as Host, ['fromBase64']],
  [Uint8Array.prototype as unknown as Host, ['toHex', 'toBase64']],
  [Math as unknown as Host, ['sumPrecise']],
  [globalThis as unknown as Host, ['Iterator']],
]

describe('a plan PDF on a browser without the newest functions', () => {
  const warnings: string[] = []

  beforeAll(() => {
    for (const [host, names] of MISSING) for (const name of names) delete host[name]
    vi.spyOn(console, 'log').mockImplementation((...a) => { warnings.push(a.join(' ')) })
    vi.spyOn(console, 'warn').mockImplementation((...a) => { warnings.push(a.join(' ')) })
    vi.stubGlobal('fetch', async () => new Response(readFileSync('docs/plan-markers/sample-modul6.pdf')))
  })
  afterAll(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('opens, and its page is read to the end', async () => {
    // asked before anything is supplied: this browser is not «zu alt» (Node itself has no Worker)
    const { missingPdfCapability } = await import('./pdfDiagnosis')
    expect(missingPdfCapability()).toBe('no-worker')

    await import('./pdfWorkerEntry')
    const { loadDoc } = await import('./pdfRaster')

    const doc = await loadDoc('/api/reference/sample?v=1')
    const ops = await (await doc.getPage(1)).getOperatorList()

    expect(doc.numPages).toBeGreaterThan(0)
    expect(ops.fnArray.length).toBeGreaterThan(50)
    expect(warnings.filter((w) => w.includes('is not a function'))).toEqual([])
  }, 30_000) // the real pdf.js, 2 MB of it: seconds on a busy machine
})
