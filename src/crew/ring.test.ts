import { describe, expect, it } from 'vitest'
import { alarmOf, outcomeKey, reach, type Member, type StationAlarm } from './ring'

const member = (id: string, groups: string[], rings: boolean, ...platforms: ('android' | 'ios' | 'web')[]): Member => ({
  person_id: id, name: id, groups, rings, has_email: false, phone_ready: platforms.length > 0, available: true,
  invite_open_until: null, last_contact_at: null,
  devices: platforms.map((platform, i) => ({
    id: `${id}${i}`, platform, app_version: '1', rings: true, last_seen_at: '2030-01-01T00:00:00Z',
    checks: { notifications: true, loud: true, battery: true, location: true },
  })),
})
const crew = [
  member('a', ['g1', 'g2'], true, 'android', 'ios'),
  member('b', ['g2'], true, 'web'),
  member('c', ['g1'], false, 'android'),
  member('d', [], true, 'ios'),
]

describe('whom an alarm by hand rings', () => {
  it('counts a person of two groups once and their phones all', () => {
    expect(reach(crew, { groups: ['g1', 'g2'], people: ['a'] })).toEqual({ phones: 2, withoutPhone: 1, off: 1 })
  })
  it('takes single people beside the groups', () => {
    expect(reach(crew, { groups: [], people: ['d'] })).toEqual({ phones: 1, withoutPhone: 0, off: 0 })
  })
})

describe('how it went', () => {
  it('says first that the sender is not live', () => {
    expect(outcomeKey({ mode: 'shadow', outcome: 'none', again: true })).toBe('notLive')
  })
  it('does not call a repeated order a failure', () => {
    expect(outcomeKey({ mode: 'live', outcome: 'none', again: true })).toBe('again')
    expect(outcomeKey({ mode: 'live', outcome: 'none', again: false })).toBe('none')
    expect(outcomeKey({ mode: 'live', outcome: 'partial', again: false })).toBe('partial')
  })
})

it('finds the alarm of an Einsatz by its id alone, and never a trial', () => {
  const alarm = (id: string, mode: StationAlarm['mode']): StationAlarm => ({
    id, mode, kind: 'alarm', title: 'Brand', address: 'Lindenweg 14', dispatched_at: '2030-01-01T00:00:00Z', closed_at: null, counts: { coming: 0, not_coming: 0, open: 0 },
  })
  const alarms = [alarm('a-2', 'live'), alarm('a-1', 'live'), alarm('a-3', 'shadow')]
  expect(alarmOf('a-1', alarms)?.id).toBe('a-1')
  expect(alarmOf('a-9', alarms)).toBeUndefined()
  expect(alarmOf('a-3', alarms)).toBeUndefined()
})
