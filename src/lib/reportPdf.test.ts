import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadHandoverSheet, reportFilenameHint } from './reportPdf'
import { downloadPdf } from './download'

vi.mock('./download', async (orig) => ({ ...(await orig<typeof import('./download')>()), downloadPdf: vi.fn() }))
afterEach(() => { vi.mocked(downloadPdf).mockReset() })

describe('downloadHandoverSheet – the sheet «Übergabeprotokoll»', () => {
  it('posts the payload to the Einsatz\'s handover route and names the file after the Einsatz', async () => {
    vi.mocked(downloadPdf).mockResolvedValue(new Headers({ 'X-Signatures-Left-Off': 'handover' }))
    const leftOff = await downloadHandoverSheet('inc 1', { meta: { uebergabeAn: 'Frau Muster' } }, '20261224_0014_Zimmerbrand')
    const [path, form, filename] = vi.mocked(downloadPdf).mock.calls[0]
    expect(path).toBe('/api/incidents/inc%201/handover/pdf')
    expect(JSON.parse(form.get('payload') as string)).toEqual({ meta: { uebergabeAn: 'Frau Muster' } })
    expect(filename).toBe('Übergabeprotokoll_20261224_0014_Zimmerbrand.pdf')
    expect(leftOff).toEqual(['handover']) // the receiver's signature did not hold: the line is empty
  })

  it('a paper with its signature, or without one asked for, names nothing', async () => {
    vi.mocked(downloadPdf).mockResolvedValue(new Headers())
    expect(await downloadHandoverSheet('i', {}, '')).toEqual([])
    expect(vi.mocked(downloadPdf).mock.calls[0][2]).toBe('Übergabeprotokoll_Einsatz.pdf')
  })
})

describe('reportFilenameHint', () => {
  it('names the rapport by start (local HHMM), Stichwort and address', () => {
    expect(reportFilenameHint({ title: 'Zimmerbrand', address: 'Schlossgasse 9, 9999 Musterdorf', startedAt: '2026-11-09T11:26:00' }))
      .toBe('20261109_1126_Zimmerbrand_Schlossgasse_9_9999_Musterdorf')
  })

  it('keeps umlauts, drops what a filesystem chokes on, and skips what is missing', () => {
    expect(reportFilenameHint({ title: 'Brand: Küche / 2. OG', address: null, startedAt: 'kaputt' })).toBe('Brand_Küche_2_OG')
  })
})
