import { readFileSync } from 'node:fs'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyWorkspaceSteps, checkOf, diffWorkspace, MAX_STEPS, storedText, type Step } from './workspaceChanges'

/** The blob as a download gives it: the server's text, parsed. */
const download = (ws: unknown) => JSON.parse(storedText(ws)) as unknown

describe('the difference between two blobs ↔ the server (backend/tests/fixtures/workspace_changes.json)', () => {
  const { cases, max_steps } = JSON.parse(readFileSync(new URL('../../../backend/tests/fixtures/workspace_changes.json', import.meta.url), 'utf-8')) as {
    max_steps: number
    cases: { name: string; before: unknown; after: unknown; steps: Step[]; check: string }[]
  }
  it.each(cases)('$name', ({ before, after, steps, check }) => {
    expect(diffWorkspace(before, after)).toEqual(steps)
    const text = storedText(applyWorkspaceSteps(download(before), steps))
    expect(text).toBe(storedText(after))
    expect(checkOf(text)).toBe(check)
    expect(JSON.parse(text)).toEqual(after)
  })

  it('both sides allow the same number of steps', () => { expect(MAX_STEPS).toBe(max_steps) })

  it('two texts that differ by «.0» are two texts to the check', () => {
    expect(checkOf(storedText({ t: '1.0, Einheit' }))).not.toBe(checkOf(storedText({ t: '1, Einheit' })))
  })
})

describe('any edit of any blob', () => {
  const plain = fc.oneof(fc.string({ unit: 'grapheme' }), fc.boolean(), fc.constant(null), fc.integer(), fc.double({ noNaN: true, noDefaultInfinity: true }), fc.constant(undefined))
  const fields = fc.dictionary(fc.constantFrom('a', 'bb', 'ä', '10', 'planId', '__proto__', 'long-key'), fc.oneof(plain, fc.array(plain, { maxLength: 3 }), fc.dictionary(fc.string({ maxLength: 3 }), plain, { maxKeys: 3 })), { maxKeys: 4 })
  const rows = fc.uniqueArray(fc.record({ id: fc.constantFrom('r1', 'r2', 'r3', 'r4', 'r5'), f: fields, sub: fc.uniqueArray(fc.record({ id: fc.constantFrom('s1', 's2', 's3'), n: plain }), { selector: (r) => r.id, maxLength: 3 }) }), { selector: (r) => r.id, maxLength: 5 })
  const blob = fc.record({ objects: rows, trupps: rows, board: fc.dictionary(fc.constantFrom('eg', '1.OG', 'Tafel'), rows, { maxKeys: 3 }), rest: fields })

  it('leads to exactly the blob a download gives, key order included, over any number of revisions', async () => {
    await fc.assert(fc.property(blob, fc.array(blob, { minLength: 1, maxLength: 4 }), (first, edits) => {
      const states = [first, ...edits]
      // as on the wire: JSON text both ways
      const changes = edits.map((state, i) => JSON.parse(JSON.stringify(diffWorkspace(states[i], state))) as Step[])
      const text = storedText(changes.reduce(applyWorkspaceSteps, download(first)))
      expect(text).toBe(storedText(states[edits.length]))
    }), { numRuns: 400 })
  })

  it('leaves the copy it started from as it was', async () => {
    await fc.assert(fc.property(blob, blob, (before, after) => {
      const held = download(before)
      applyWorkspaceSteps(held, diffWorkspace(held, download(after)))
      expect(storedText(held)).toBe(storedText(before))
    }), { numRuns: 200 })
  })

  it('says so when the steps are for another blob: they do not fit, or the check is another one', async () => {
    await fc.assert(fc.property(blob, blob, blob, (before, after, other) => {
      fc.pre(storedText(before) !== storedText(other))
      const steps = diffWorkspace(before, after)
      let text: string
      try { text = storedText(applyWorkspaceSteps(other, steps)) } catch { return }
      expect(checkOf(text) === checkOf(storedText(after))).toBe(text === storedText(after))
    }), { numRuns: 400 })
  })
})

it('costs an untouched part nothing: one new field is one step, however large the blob is', () => {
  const objects = Array.from({ length: 500 }, (_, i) => ({ id: `o${i}`, label: `Objekt ${i}`, coord: [7.55, 47.5] }))
  const after = { objects: objects.map((o) => (o.id === 'o250' ? { ...o, label: 'TLF' } : o)) }
  expect(diffWorkspace({ objects }, after)).toEqual([['=', ['objects', 'o250', 'label'], 'TLF']])
})
