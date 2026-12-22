import { describe, expect, it, vi } from 'vitest'
import type { Opening } from './einsatzOpening'

const text = { title: 'Kellerbrand', address: 'Schulstrasse 4', type: null, started_at: '2026-12-12T00:16:00.000Z', is_exercise: false }
const body = { ...text, lat: 47.5, lng: 7.6 }
const load = async () => await import('./einsatzOpening')

describe('a retry of «Einsatz eröffnen»', () => {
  it('is for the same Einsatz in the open sheet and in one closed and opened again', async () => {
    const { nextTry, openingFromDraft, openingToDraft } = await load()
    const first = nextTry(undefined, body)
    expect(nextTry(first, { ...body, started_at: '2026-12-12T00:16:00Z' }).id).toBe(first.id)
    expect(nextTry(openingFromDraft(openingToDraft(first)), body).id).toBe(first.id)
  })

  it('…and after a reload, which leaves neither the draft nor the form a pin', async () => {
    const before = await load()
    const first = before.nextTry(undefined, body)
    const stored = JSON.stringify(before.openingToDraft(first))
    expect(stored).not.toContain('47.5')
    vi.resetModules()
    const { nextTry, openingFromDraft } = await load()
    const kept = openingFromDraft(JSON.parse(stored) as Opening)
    expect(nextTry(kept, text).id).toBe(first.id)
    expect(nextTry(kept, body).id).not.toBe(first.id) // a pin set since
  })

  it.each([{ title: 'Ölspur' }, { address: 'Hauptstrasse 12' }, { lat: 47.51 }, { lat: undefined, lng: undefined }, { started_at: undefined }, { is_exercise: true }])(
    'is another Einsatz once the form was changed: %o', async (change) => {
      const { nextTry } = await load()
      const first = nextTry(undefined, body)
      expect(nextTry(first, { ...body, ...change }).id).not.toBe(first.id)
    })
})
