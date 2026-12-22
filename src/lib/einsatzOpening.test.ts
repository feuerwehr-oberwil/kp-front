import { describe, expect, it } from 'vitest'
import type { IncidentFull } from './api/incidents'
import { corrections, nextTry, openingFromDraft, openingToDraft, type Opening } from './einsatzOpening'

const text = { title: 'Kellerbrand', address: 'Schulstrasse 4', type: null, started_at: '2026-12-12T00:16:00.000Z', is_exercise: false }
const body = { ...text, lat: 47.5, lng: 7.6 }
/** the Einsatz as the server answers it */
const found = (over: object = {}) =>
  ({ id: 'x', ...body, started_at: '2026-12-12T00:16:00Z', created_at: '2026-12-12T00:16:03Z', ...over }) as IncidentFull
const reopened = (o: Opening) => openingFromDraft(openingToDraft(o))
/** only the browser's stored copy is left, without the pin */
const reloaded = (o: Opening): Opening => ({ ...JSON.parse(JSON.stringify(openingToDraft(o))) as Opening })

describe('a retry of «Einsatz eröffnen»', () => {
  it('is for the same Einsatz, in the open sheet, opened again and after a reload', () => {
    const first = nextTry(undefined, body, false)
    expect(nextTry(first, body, true).id).toBe(first.id)
    expect(nextTry(reopened(first), body, false).id).toBe(first.id)
    expect(openingToDraft(first).sent).not.toHaveProperty('lat')
    expect(nextTry(reloaded(first), text, false).id).toBe(first.id)
  })

  it('leaves what somebody else corrected meanwhile, the pin too', () => {
    const moved = found({ lat: 47.6, lng: 7.7, title: 'Kellerbrand Schulhaus' })
    const first = nextTry(undefined, body, false)
    expect(corrections(nextTry(reopened(first), body, false), moved)).toEqual({})
    expect(corrections(nextTry(reloaded(first), text, false), moved)).toEqual({})
  })

  it('corrects only what the officer changed between the tries', () => {
    const first = nextTry(undefined, body, true)
    const second = nextTry(first, { ...body, title: 'Kellerbrand Schulhaus' }, true)
    expect(corrections(second, found({ address: 'Schulstrasse 4a' }))).toEqual({ title: 'Kellerbrand Schulhaus' })
    // a third try, because the second lost its answer too, still brings the correction
    expect(corrections(nextTry(reopened(second), second.sent, false), found())).toEqual({ title: 'Kellerbrand Schulhaus' })
  })

  it('moves the pin as a pair, and takes the old address’s pin away with the address', () => {
    const first = nextTry(undefined, body, true)
    expect(corrections(nextTry(first, { ...body, lng: 7.61 }, true), found({ lat: 47.6 }))).toEqual({ lat: 47.5, lng: 7.61 })
    const elsewhere = nextTry(first, { ...text, address: 'Hauptstrasse 12' }, true)
    expect(corrections(elsewhere, found())).toEqual({ address: 'Hauptstrasse 12', lat: null, lng: null })
  })

  it('files a cleared Alarmierungszeit as the moment the Einsatz was opened', () => {
    const { started_at: _, ...cleared } = body
    expect(corrections(nextTry(nextTry(undefined, body, true), cleared, true), found())).toEqual({ started_at: '2026-12-12T00:16:03Z' })
  })

  it.each([{ title: 'Ölspur' }, { address: 'Hauptstrasse 12' }, { lat: 47.51 }])(
    'is another Einsatz when the form was closed and then changed: %o', (change) => {
      const first = nextTry(undefined, body, true)
      expect(nextTry(reopened(first), { ...body, ...change }, false).id).not.toBe(first.id)
    })
})
