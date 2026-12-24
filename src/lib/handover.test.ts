import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { addHandoverSignature, HANDOVER_SIGNED, handoverPrinted, handoverScope, liveHandoverSignature, type HandoverSignature } from './handover'
import { sha256Hex } from './reportSignature'

const sig = (id: string, at: string, over: Partial<HandoverSignature> = {}): HandoverSignature =>
  ({ id, name: 'Muster Sabine', at, scope: 'a'.repeat(64), strokes: { w: 100, h: 40, d: [[1, 1, 50, 30]] }, ...over })

describe('the receiver\'s signature ↔ the server (backend/app/data/report_signed_part.json)', () => {
  const shared = JSON.parse(readFileSync(new URL('../../backend/app/data/report_signed_part.json', import.meta.url), 'utf-8')) as {
    handoverSigned: string[]; handoverExamples: { name: string; payload: string; sha256: string }[]
  }

  it('covers the same keys of `meta`', () => {
    expect([...HANDOVER_SIGNED]).toEqual(shared.handoverSigned)
  })

  // the server hashes the request as it arrived (report/signed_part.py · handover_hash); these
  // are the payloads its own test hashes
  it.each(shared.handoverExamples)('$name: the same SHA-256', async ({ payload, sha256 }) => {
    const { meta } = JSON.parse(payload) as { meta: Record<string, unknown> }
    expect(await sha256Hex(handoverScope(meta))).toBe(sha256)
  })
})

describe('handoverScope – what the receiver signs', () => {
  const meta = { uebergabeAn: 'Frau Muster', uebergabeTelefon: '061 555 01 42', uebergabeAt: '2026-12-24T01:40:00.000Z', uebergabeZustand: 'Brand gelöscht.' }

  it('is the handover alone: the rest of the Rapport may still be written after the receiver left', () => {
    const printed = handoverPrinted(meta)
    expect(handoverScope({ ...printed, summary: 'Nachtrag', einsatzleiter: 'Beispiel Céline' })).toBe(handoverScope(printed))
  })

  it('changes with each of the four values', () => {
    const scopes = new Set([handoverScope(handoverPrinted(meta)), ...HANDOVER_SIGNED.map((k) =>
      handoverScope(handoverPrinted({ ...meta, [k]: k === 'uebergabeAt' ? '2026-12-24T01:45:00.000Z' : 'anders' })))])
    expect(scopes.size).toBe(5)
  })

  it('a value that is not recorded is absent, not empty', () => {
    expect(handoverScope(handoverPrinted({ uebergabeAn: 'Frau Muster' }))).toBe('{"uebergabeAn":"Frau Muster"}')
  })
})

describe('the record: appended, only ever voided', () => {
  const first = sig('h1', '2026-12-24T01:40:00.000Z')
  const second = sig('h2', '2026-12-24T01:50:00.000Z', { name: 'Muster S.' })

  it('a new signature takes the place of the live one, which stays as history', () => {
    const list = addHandoverSignature([first], second)
    expect(list).toEqual([{ ...first, voidedAt: second.at, voidReason: 'replaced' }, second])
    expect(liveHandoverSignature(list)).toBe(second)
  })

  it('the live one is the newest that was not voided – two devices that each signed agree on it', () => {
    expect(liveHandoverSignature([second, first])?.id).toBe('h2')
    expect(liveHandoverSignature([first, second])?.id).toBe('h2')
    expect(liveHandoverSignature([{ ...first, voidedAt: second.at }])).toBeUndefined()
    expect(liveHandoverSignature(undefined)).toBeUndefined()
  })
})
