import { readFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { signedPartOf } from './reportPdfDirect'
import { sha256Hex } from './reportSignature'

// The server puts the crew back that a Rapport link does not get, and must come to the hash that
// was signed with all of them (backend/app/link_people.py · reader_scope). Both sides are tested
// against one example, a Rapport as the tablet signs it: backend/tests/test_link_people.py.
// the signed part prints the times of the station's own zone
const tz = process.env.TZ
process.env.TZ = 'Europe/Zurich'
afterAll(() => { process.env.TZ = tz })

const example = JSON.parse(readFileSync(new URL('../../backend/tests/data/reader_signature.json', import.meta.url), 'utf-8')) as {
  roster: { id: string; name: string }[]
  recorded: string[]
  attendance: object
  signedPart: string
  scope: string
}

const partWith = (roster: { id: string; name: string }[]) => signedPartOf({
  incident: { id: 'i1', title: 'Brand Küche', address: 'Musterweg 4', type: 'Brand', started_at: '2026-10-15T00:47:00.000Z' },
  draft: {
    meta: { summary: 'Küche gelöscht', einsatzleiter: 'Beispiel Céline', alarmiertAt: '2026-10-15T00:47:00.000Z', endedAt: '2026-10-15T02:05:00.000Z' },
    options: {}, proof: {}, generatedAt: '2026-10-15T02:12:00.000Z',
  },
  roster, attendance: example.attendance, trupps: [], events: [], plans: [], mittel: [], attachments: [],
} as unknown as Parameters<typeof signedPartOf>[0])

describe('a Rapport signed with the whole crew ↔ the reader of its link', () => {
  it('the tablet signs the whole crew; the reader builds the same part without the absent ones', async () => {
    const theirs = example.roster.filter((p) => example.recorded.includes(p.id))
    expect(partWith(theirs)).toBe(example.signedPart)
    expect(await sha256Hex(partWith(example.roster))).toBe(example.scope)
    expect(await sha256Hex(example.signedPart)).not.toBe(example.scope)
  })
})
