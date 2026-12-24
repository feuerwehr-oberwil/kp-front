import { describe, expect, it } from 'vitest'
import { NO_HISTORY_FILTER, applyHistoryFilter, filterIncidents, historyGroupKey, historyGroups, historyTypes, historyWhen, monthLabel } from './historyGroups'

const NOW = new Date('2026-07-12T18:00:00')
const inc = (over: { is_archived?: boolean; started_at?: string; title?: string; address?: string | null }) => ({
  is_archived: true, started_at: '2026-07-01T10:00:00', title: 'Brand', address: null, ...over,
})

describe('filterIncidents', () => {
  const items = [
    inc({ title: 'Chemieunfall', address: 'Löchlimattstrasse 1' }),
    inc({ title: 'Gebäudebrand', address: 'Im Wasen 3a' }),
    inc({ title: 'Ölspur', address: null }),
  ]
  it('passes everything through on an empty/whitespace query', () => {
    expect(filterIncidents(items, '')).toHaveLength(3)
    expect(filterIncidents(items, '   ')).toHaveLength(3)
  })
  it('finds a hand-over by the sender\'s Einsatz number (Astra hunt kp-front-X5)', () => {
    const handed = { ...inc({ title: 'Wasser im Keller', address: null }), source_number: 'Einsatz 14' }
    expect(filterIncidents([...items, handed], 'Einsatz 14')).toEqual([handed])
  })
  it('finds every joined card even when Divera opened the Einsatz first', () => {
    const held = { ...inc({}), source: 'divera', kp_rueck_numbers: ['142', 'E-143'] }
    for (const query of ['142', 'Einsatz 142', 'E-143']) {
      expect(filterIncidents([...items, held], query)).toEqual([held])
    }
  })
  it('matches the title case-insensitively', () => {
    expect(filterIncidents(items, 'chemie')).toEqual([items[0]])
  })
  it('matches the address', () => {
    expect(filterIncidents(items, 'wasen')).toEqual([items[1]])
  })
  it('tolerates a null address', () => {
    expect(filterIncidents(items, 'ölspur')).toEqual([items[2]])
  })
  it('returns empty on no match', () => {
    expect(filterIncidents(items, 'zzz')).toEqual([])
  })
  it('folds umlauts both ways and forgives one typo (lib/search)', () => {
    expect(filterIncidents(items, 'Oelspur')).toEqual([items[2]])
    expect(filterIncidents(items, 'Loechli')).toEqual([items[0]])
    expect(filterIncidents(items, 'Chmie')).toEqual([items[0]])
  })
})

describe('historyGroupKey', () => {
  it('open incidents group as open regardless of age', () =>
    expect(historyGroupKey(inc({ is_archived: false, started_at: '2026-01-01T00:00:00' }), NOW)).toBe('open'))
  it('same calendar day → today', () =>
    expect(historyGroupKey(inc({ started_at: '2026-07-12T06:30:00' }), NOW)).toBe('today'))
  it('within the last 7 days → week', () =>
    expect(historyGroupKey(inc({ started_at: '2026-07-08T12:00:00' }), NOW)).toBe('week'))
  it('older → month bucket', () =>
    expect(historyGroupKey(inc({ started_at: '2026-06-27T18:25:00' }), NOW)).toBe('m:2026-6'))
  it('a different year keeps its own bucket', () =>
    expect(historyGroupKey(inc({ started_at: '2025-12-31T23:00:00' }), NOW)).toBe('m:2025-12'))
  it('a malformed date lands in the fallback bucket instead of throwing', () =>
    expect(historyGroupKey(inc({ started_at: 'not-a-date' }), NOW)).toBe('m:0-0'))
})

describe('monthLabel', () => {
  it('formats a month key in the given locale', () =>
    expect(monthLabel('m:2026-6', 'de-CH')).toBe('Juni 2026'))
  it('falls back to — for the malformed-date bucket', () =>
    expect(monthLabel('m:0-0', 'de-CH')).toBe('—'))
  it('passes non-month keys through', () => expect(monthLabel('today', 'de-CH')).toBe('today'))
})

describe('historyWhen — when an Einsatz ran, for its row', () => {
  it('a closed one: day, start–end and how long', () => {
    const w = historyWhen({ is_archived: true, started_at: '2026-07-12T12:24:00', closed_at: '2026-07-12T13:00:00', last_closed_at: '2026-07-12T13:47:00' }, NOW, 'de-CH')!
    expect(w.start).toBe('12:24')
    expect(w.end).toBe('13:47') // the LAST close, as the clock and the Rapport read it
    expect(w.endDay).toBeNull()
    expect(w.durationMs).toBe(83 * 60_000)
    expect(w.day).toMatch(/12\.07/)
    expect(w.day).not.toMatch(/2026/) // this year's needs no year
  })
  // UX pick B3·20 (25.11.2026): the Rapport's Einsatzende, not the re-close of the Nachtrag
  it('a closed one with a Rapport end shows that end, not the last close', () => {
    const w = historyWhen({ is_archived: true, started_at: '2026-07-12T12:58:00', closed_at: '2026-07-12T14:33:00', last_closed_at: '2026-07-13T08:10:00', report_ended_at: '2026-07-12T14:27:00' }, NOW, 'de-CH')!
    expect(w.end).toBe('14:27')
    expect(w.endDay).toBeNull()
    expect(w.durationMs).toBe(89 * 60_000)
  })
  it('a running one: no end, the duration runs to now', () => {
    const w = historyWhen({ is_archived: false, started_at: '2026-07-12T17:30:00', closed_at: null }, NOW, 'de-CH')!
    expect(w.end).toBeNull()
    expect(w.durationMs).toBe(30 * 60_000)
  })
  it('names the end day when the Einsatz ran past midnight', () => {
    const w = historyWhen({ is_archived: true, started_at: '2026-07-10T23:10:00', closed_at: '2026-07-11T01:05:00' }, NOW, 'de-CH')!
    expect(w.end).toBe('01:05')
    expect(w.endDay).toMatch(/11\.07/)
  })
  it('a closed one without a close time says no duration rather than inventing one', () => {
    const w = historyWhen({ is_archived: true, started_at: '2026-07-10T23:10:00', closed_at: null }, NOW, 'de-CH')!
    expect(w.end).toBeNull()
    expect(w.durationMs).toBeNull()
  })
  it('carries the year for an Einsatz from another year', () => {
    expect(historyWhen({ is_archived: true, started_at: '2025-09-12T10:00:00' }, NOW, 'de-CH')!.day).toMatch(/2025/)
  })
  it('gives up on an unreadable start', () => {
    expect(historyWhen({ is_archived: true, started_at: 'nope' }, NOW, 'de-CH')).toBeNull()
  })
})

describe('applyHistoryFilter', () => {
  const row = (id: string, over: { is_archived?: boolean; is_exercise?: boolean; type?: string | null; report_done_at?: string | null }) =>
    ({ id, is_archived: true, is_exercise: false, type: 'Brand', report_done_at: '2026-07-01T12:00:00Z', ...over })
  const items = [
    row('brand', {}),
    row('drill', { is_exercise: true, type: 'Technische Hilfe' }),
    row('unfinished', { report_done_at: null }),
    row('running', { is_archived: false, report_done_at: null }),
  ]
  const ids = (f: Partial<typeof NO_HISTORY_FILTER>) => applyHistoryFilter(items, { ...NO_HISTORY_FILTER, ...f }).map((i) => i.id)

  it('splits Ernstfall from Übung', () => {
    expect(ids({ kind: 'exercise' })).toEqual(['drill'])
    expect(ids({ kind: 'real' })).toEqual(['brand', 'unfinished', 'running'])
  })
  it('«Rapport offen» is a closed Einsatz without a done Rapport, never a running one', () => {
    expect(ids({ rapportOpen: true })).toEqual(['unfinished'])
  })
  it('combines with AND', () => {
    expect(ids({ kind: 'real', type: 'Technische Hilfe' })).toEqual([])
    expect(ids({ type: 'Brand', rapportOpen: true })).toEqual(['unfinished'])
  })
  it('lists each Einsatzart once, sorted, without the empty ones', () => {
    expect(historyTypes([...items, row('x', { type: null })])).toEqual(['Brand', 'Technische Hilfe'])
  })
  // Astra hunt kp-front-X4: a KP Rück hand-over spells the BMA category with a capital U
  it('one Einsatzart however it is spelled: one chip in the station spelling, both rows', () => {
    const bma = [row('ours', { type: 'BMA / unechte Alarme' }), row('rueck', { type: 'BMA / Unechte Alarme' })]
    expect(historyTypes(bma, ['Brandbekämpfung', 'BMA / unechte Alarme'])).toEqual(['BMA / unechte Alarme'])
    expect(applyHistoryFilter(bma, { ...NO_HISTORY_FILTER, type: 'BMA / unechte Alarme' }).map((i) => i.id)).toEqual(['ours', 'rueck'])
  })
})

// UX pick B3·26 (25.11.2026): the Einsatz closed (or closed again) last stands on top, out of its
// time group; the open ones stay above it, the rest by alarm time
describe('historyGroups — «Zuletzt abgeschlossen» on top', () => {
  const row = (id: string, started_at: string, over: Partial<{ is_archived: boolean; closed_at: string; last_closed_at: string }> = {}) =>
    ({ id, started_at, is_archived: true, ...over })
  it('lifts the newest close out of its group, below the open ones', () => {
    const items = [
      row('run', '2026-07-12T17:00:00', { is_archived: false }),
      row('b', '2026-07-12T15:00:00', { closed_at: '2026-07-12T16:00:00' }),
      row('a', '2026-07-12T12:00:00', { closed_at: '2026-07-12T13:00:00', last_closed_at: '2026-07-12T17:30:00' }),
      row('c', '2026-07-01T10:00:00', { closed_at: '2026-07-01T11:00:00' }),
    ]
    expect(historyGroups(items, NOW).map((g) => [g.key, g.rows.map((r) => r.id)])).toEqual([
      ['open', ['run']], ['last', ['a']], ['today', ['b']], ['m:2026-7', ['c']],
    ])
  })
  it('without a closed one there is no such group', () => {
    expect(historyGroups([row('run', '2026-07-12T17:00:00', { is_archived: false })], NOW).map((g) => g.key)).toEqual(['open'])
  })
})
