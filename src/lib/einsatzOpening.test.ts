import { describe, expect, it } from 'vitest'
import type { IncidentFull } from './api/incidents'
import { corrections, nextTry, storedOpening } from './einsatzOpening'

const body = { title: 'Kellerbrand', address: 'Schulstrasse 4', type: null, started_at: '2026-12-12T00:16:00.000Z', is_exercise: false }
const pin = { lat: 47.5, lng: 7.6 }
/** the Einsatz as the server answers it */
const found = (over: object = {}) => ({ id: 'x', ...body, ...pin, started_at: '2026-12-12T00:16:00Z', ...over }) as IncidentFull

describe('a retry of «Einsatz eröffnen»', () => {
  it('is for the same Einsatz, also after a reload with the location gone', () => {
    const first = nextTry(undefined, { ...body, ...pin }, false)
    expect(nextTry(first, { ...body, ...pin }, true).id).toBe(first.id)
    const reloaded = storedOpening(first)
    expect(reloaded.sent).not.toHaveProperty('lat')
    const again = nextTry(reloaded, body, false)
    expect(again.id).toBe(first.id)
    expect(corrections(again, found())).toEqual({})
  })

  it('corrects only what the officer changed between the tries', () => {
    const first = nextTry(undefined, body, true)
    const second = nextTry(first, { ...body, title: 'Kellerbrand Schulhaus' }, true)
    // somebody else corrected the time meanwhile
    expect(corrections(second, found({ started_at: '2026-12-12T00:10:00Z' }))).toEqual({ title: 'Kellerbrand Schulhaus' })
    // a third try whose second lost its answer too still brings the correction
    expect(corrections(nextTry(second, second.sent, true), found())).toEqual({ title: 'Kellerbrand Schulhaus' })
  })

  it('takes the pin of the old address away with the address', () => {
    const second = nextTry(nextTry(undefined, body, true), { ...body, address: 'Hauptstrasse 12' }, true)
    expect(corrections(second, found())).toEqual({ address: 'Hauptstrasse 12', lat: null, lng: null })
    const placed = nextTry(second, { ...body, address: 'Hauptstrasse 12', lat: 47.51, lng: 7.61 }, true)
    expect(corrections(placed, found())).toEqual({ address: 'Hauptstrasse 12', lat: 47.51, lng: 7.61 })
  })

  it('is another Einsatz when the form was closed and got another Stichwort or address', () => {
    const first = nextTry(undefined, body, true)
    expect(nextTry(first, { ...body, title: 'Ölspur' }, false).id).not.toBe(first.id)
    expect(nextTry(first, { ...body, address: 'Hauptstrasse 12' }, false).id).not.toBe(first.id)
    expect(nextTry(first, { ...body, is_exercise: true }, false).id).toBe(first.id)
  })
})
