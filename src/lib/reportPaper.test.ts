import { describe, expect, it } from 'vitest'
import { einsatzKey, paperMadeAt } from './reportPaper'

// Owner pick, 23.12.2026: «Rapport erstellt» stood over a paper with the old address
describe('paperMadeAt – the paper against the Einsatzdaten of now', () => {
  const einsatz = { title: 'Zimmerbrand', type: 'Brand', address: 'Schlossgasse 9', started_at: '2026-12-23T10:00:00Z', is_exercise: false }
  const at = '2026-12-23T11:00:00Z'
  const meta = { reportMadeAt: at, reportEinsatz: einsatzKey(einsatz) }

  it.each([
    ['address', { address: 'Schlossgasse 19' }], ['Stichwort', { title: 'Dachstockbrand' }], ['Art', { type: null }],
    ['Alarmzeit', { started_at: '2026-12-23T10:04:00Z' }], ['Übung', { is_exercise: true }],
  ])('is no longer current with another %s, and is again when that is taken back', (_, corrected) => {
    expect(paperMadeAt(meta, { ...einsatz, ...corrected })).toBeUndefined()
    expect(paperMadeAt(meta, einsatz)).toBe(at)
  })

  it('stays current with the same Einsatzdaten spelled differently', () => {
    expect(paperMadeAt(meta, { ...einsatz, address: 'Schlossgasse 9 ', started_at: '2026-12-23T11:00:37.000+01:00' })).toBe(at)
  })

  it('a mark from before the key counts as it did', () => {
    expect(paperMadeAt({ reportMadeAt: at }, einsatz)).toBe(at)
  })
})
