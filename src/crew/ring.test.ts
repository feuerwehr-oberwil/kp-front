import { describe, expect, it } from 'vitest'
import { alarmOf, outcomeKey, phoneWord, reach, type Member, type StationAlarm } from './ring'

const member = (id: string, groups: string[], rings: boolean, ...platforms: ('android' | 'ios' | 'web')[]): Member => ({
  person_id: id, name: id, groups, rings, muted: false, has_email: false, phone_ready: platforms.length > 0, available: true,
  invite_open_until: null, last_contact_at: null,
  devices: platforms.map((platform, i) => ({
    id: `${id}${i}`, platform, app_version: '1', registered: true, rings: true, muted: false, last_seen_at: '2030-01-01T00:00:00Z',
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

describe('phones the member or Apple keeps quiet', () => {
  const phones = (m: Member, ...more: object[]): Member => ({ ...m, devices: m.devices.map((d, i) => ({ ...d, ...more[i] })) })
  const quiet = { rings: false, checks: { notifications: true, loud: false, battery: true, location: true } }

  it('names a person whose phones are all switched off by themselves, and rings none of them', () => {
    const both = { ...phones(member('m', ['g1'], true, 'android', 'ios'), { muted: true }, { muted: true }), muted: true }
    expect(phoneWord(both)).toBe('muted')
    expect(reach([both], { groups: ['g1'], people: [] })).toEqual({ phones: 0, withoutPhone: 0, off: 1 })
    const one = { ...phones(both, {}, { muted: false }), muted: false }
    expect(phoneWord(one)).toBe('ready')
    expect(reach([one], { groups: ['g1'], people: [] })).toEqual({ phones: 1, withoutPhone: 0, off: 0 })
  })

  it('takes an iPhone without loud alarms as one that rings with its sound on, an Android phone as silent', () => {
    const silent = (platform: 'ios' | 'android') => phoneWord({ ...phones(member('m', [], true, platform), quiet), phone_ready: false })
    expect(silent('ios')).toBe('withSound')
    expect(silent('android')).toBe('silent')
  })

  it('calls an iPhone without a push token silent, unless another phone of the person rings with its sound on', () => {
    const lost = { ...quiet, registered: false }
    expect(phoneWord({ ...phones(member('m', [], true, 'ios'), lost), phone_ready: false })).toBe('silent')
    expect(phoneWord({ ...phones(member('m', [], true, 'ios', 'ios'), lost, quiet), phone_ready: false })).toBe('withSound')
  })
})
