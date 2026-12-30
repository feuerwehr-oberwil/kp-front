// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { ApiError } from '../lib/api'
import { sha256Hex, type ReportSignature } from '../lib/reportSignature'
import type { HandoverSignature } from '../lib/handover'
import { handoverSignatureToPrint, printedSignatures, signaturesToPrint, useHandoverSignatureState, useSignatureLock } from './useReportSignatures'

const { apiPost } = vi.hoisted(() => ({ apiPost: vi.fn() }))
vi.mock('../lib/api', async (orig) => ({ ...(await orig<typeof import('../lib/api')>()), apiPost }))

const sig = (over: Partial<ReportSignature>): ReportSignature => ({
  id: 's1', role: 'el', name: 'Muster Hans', place: 'Oberwil', at: '2026-10-24T22:10:00.000Z',
  scope: 'a'.repeat(64), strokes: { w: 100, h: 40, d: [] }, ...over,
})

describe('printedSignatures', () => {
  const live = { el: sig({}), kdt: sig({ id: 'k', role: 'kdt', name: 'Kdt' }) }
  it('prints the valid ones with «Ort, Datum» and a short checksum', () => {
    const out = printedSignatures(live, () => true)
    expect(out.map((p) => p.role)).toEqual(['el', 'kdt'])
    expect(out[0].name).toBe('Muster Hans')
    expect(out[0].placeDate).toMatch(/^Oberwil, \d{2}\.\d{2}\.\d{4}$/)
    expect(out[0].checksum.length).toBeLessThan(64)
  })
  it('leaves a signature that no longer holds off the paper — its line prints empty', () => {
    expect(printedSignatures(live, (r) => r === 'kdt').map((p) => p.role)).toEqual(['kdt'])
  })
})

describe('useSignatureLock', () => {
  // SHA-256 is WebCrypto: it resolves on a later task, not a microtask – so each check waits for its state
  it('checks the signed part as it stands: an edit is never «valid» on an earlier hash', async () => {
    // the scope `sig` carries is the hash of this part
    const part = 'signed part'
    const live = { el: sig({ scope: await sha256Hex(part) }) }
    const { result, rerender } = renderHook(({ p }) => useSignatureLock(live, p, true), { initialProps: { p: part } })
    expect(result.current.sigState('el')).toBe('pending')
    await waitFor(() => expect(result.current).toMatchObject({ anyValid: true, signedLock: true }))
    // same length, different content: pending at once, then «ungültig» – and nothing locked
    rerender({ p: 'signed Part' })
    expect(result.current.sigState('el')).toBe('pending')
    expect(result.current.signedLock).toBe(false)
    await waitFor(() => expect(result.current.sigState('el')).toBe('stale'))
  })
  // owner, 14.11.2026: a signature is the current state, independent of open / closed
  it('a signature made while open holds through the close and a reopen – only the hash decides', async () => {
    const scoped = { el: sig({ scope: await sha256Hex('x') }) }
    const { result, rerender } = renderHook(({ closed }) => useSignatureLock(scoped, 'x', closed), { initialProps: { closed: false } })
    await waitFor(() => expect(result.current).toMatchObject({ anyValid: true, signedLock: false }))
    rerender({ closed: true })
    expect(result.current).toMatchObject({ anyValid: true, signedLock: true })
    rerender({ closed: false })
    expect(result.current.sigState('el')).toBe('valid')
  })
  it('prints only what the content still matches, hashed at the moment of printing', async () => {
    const scoped = { el: sig({ scope: await sha256Hex('x') }) }
    expect((await signaturesToPrint(scoped, 'x')).map((p) => p.role)).toEqual(['el'])
    expect(await signaturesToPrint(scoped, 'y')).toEqual([])
    expect(await signaturesToPrint({}, 'x')).toEqual([])
  })
})

// A Rapport link's page holds only the people with a record, so its own hash never matches.
describe('useSignatureLock on a page whose crew list is cut', () => {
  const live = { el: sig({}) }
  const open = () => renderHook(({ p }) => useSignatureLock(live, p, true, 'inc-1'), { initialProps: { p: 'cut part' } })
  beforeEach(() => { apiPost.mockReset() })

  it('a signature holds when the server says so', async () => {
    apiPost.mockResolvedValue({ scope: live.el.scope })
    const { result } = open()
    expect(result.current.sigState('el')).toBe('pending')
    await waitFor(() => expect(result.current.sigState('el')).toBe('valid'))
    expect(apiPost).toHaveBeenCalledWith('/api/incidents/inc-1/signature-check', { signed_part: 'cut part' })
  })
  it('null: the Rapport changed after the signature, so it reads «ungültig»', async () => {
    apiPost.mockResolvedValue({ scope: null })
    const { result } = open()
    await waitFor(() => expect(result.current.sigState('el')).toBe('stale'))
  })
  it('a new signature on the same content is checked again', async () => {
    apiPost.mockResolvedValueOnce({ scope: null }).mockResolvedValue({ scope: 'b'.repeat(64) })
    const { result, rerender } = renderHook(({ s }) => useSignatureLock({ el: s }, 'cut part', true, 'inc-1'), { initialProps: { s: sig({}) } })
    await waitFor(() => expect(result.current.sigState('el')).toBe('stale'))
    rerender({ s: sig({ id: 's2', scope: 'b'.repeat(64) }) })
    await waitFor(() => expect(result.current.sigState('el')).toBe('valid'))
  })
  it('asks again by itself: people this page does not have can change', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      apiPost.mockResolvedValueOnce({ scope: live.el.scope }).mockResolvedValue({ scope: null })
      const { result } = open()
      await waitFor(() => expect(result.current.sigState('el')).toBe('valid'))
      await vi.advanceTimersByTimeAsync(61_000)
      await waitFor(() => expect(result.current.sigState('el')).toBe('stale'))
    } finally { vi.useRealTimers() }
  })
  it('no answer is not «ungültig»: it stays open and asks again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      apiPost.mockRejectedValueOnce(new ApiError(409, 'behind')).mockResolvedValue({ scope: live.el.scope })
      const refresh = vi.fn()
      const { result } = renderHook(() => useSignatureLock(live, 'cut part', true, 'inc-1', refresh))
      await vi.advanceTimersByTimeAsync(9_000)
      expect(result.current.sigState('el')).toBe('pending')
      expect(refresh).toHaveBeenCalledOnce() // the crew list was older than the record
      await vi.advanceTimersByTimeAsync(1_500)
      await waitFor(() => expect(result.current.sigState('el')).toBe('valid'))
    } finally { vi.useRealTimers() }
  })
})

describe('the receiver\'s signature of the handover', () => {
  const receiver = (scope: string): HandoverSignature =>
    ({ id: 'h1', name: 'Muster Sabine', place: 'Musterdorf', at: '2026-12-24T01:40:00.000Z', scope, strokes: { w: 100, h: 40, d: [] } })

  it('holds for the handover it was made for and is «ungültig» after a change – never valid on an earlier hash', async () => {
    const part = '{"uebergabeAn":"Frau Muster"}'
    const live = receiver(await sha256Hex(part))
    const { result, rerender } = renderHook(({ p }) => useHandoverSignatureState(live, p), { initialProps: { p: part } })
    expect(result.current).toBe('pending')
    await waitFor(() => expect(result.current).toBe('valid'))
    rerender({ p: '{"uebergabeAn":"Herr Muster"}' })
    expect(result.current).toBe('pending')
    await waitFor(() => expect(result.current).toBe('stale'))
  })

  it('no signature, no state', () => {
    expect(renderHook(() => useHandoverSignatureState(undefined, '')).result.current).toBeUndefined()
  })

  it('prints with «Ort, Datum» and a short checksum while it holds, else not at all', async () => {
    const part = '{"uebergabeAn":"Frau Muster"}'
    const live = receiver(await sha256Hex(part))
    const printed = await handoverSignatureToPrint(live, part)
    expect(printed).toMatchObject({ name: 'Muster Sabine', strokes: live.strokes })
    expect(printed?.placeDate).toMatch(/^Musterdorf, \d{2}\.\d{2}\.\d{4}$/)
    expect(printed?.checksum.length).toBeLessThan(64)
    expect(await handoverSignatureToPrint(live, '{"uebergabeAn":"Herr Muster"}')).toBeUndefined()
    expect(await handoverSignatureToPrint(undefined, part)).toBeUndefined()
  })
})
