import { describe, expect, it } from 'vitest'
import type { CrewPhoneAlarm } from '../lib/native/crewPhone'
import { asking, isOpen, mergeAlarms } from './alarms'
import type { ServerAlarm } from './api'

const T = Date.parse('2026-01-10T02:00:00Z')
const iso = (min: number) => new Date(T + min * 60_000).toISOString()
const server = (more: Partial<ServerAlarm> = {}): ServerAlarm => ({
  id: 'a', rev: 5, kind: 'alarm', title: 'Brand', address: 'Lindenweg 14', text: '', lat: 47, lng: 8, groups: ['Gruppe 1'], dispatched_at: iso(0), closed_at: null,
  my_answer: null, counts: { coming: 1, not_coming: 0, open: 3 }, coming: null, alarm_groups: null, next_group: null, ...more,
})
const phone = (more: Partial<CrewPhoneAlarm> = {}): CrewPhoneAlarm => ({
  id: 'a', rev: 5, kind: 'alarm', title: 'Brand', address: 'Lindenweg 14', text: '', group: 'Gruppe 1', lat: null, lng: null, received_at: iso(1), rang: true, ...more,
})

describe('an alarm out of phone and station', () => {
  it('stands from the phone alone, without the station', () => {
    expect(mergeAlarms([], [phone()], [], false)).toMatchObject([{ id: 'a', title: 'Brand', groups: ['Gruppe 1'], place: null, counts: null, answer: null }])
  })

  it('takes the texts from the higher rev, whichever side has it', () => {
    expect(mergeAlarms([server({ rev: 6, address: 'neu' })], [phone()], [], false)[0].address).toBe('neu')
    expect(mergeAlarms([server()], [phone({ rev: 7, address: 'neuer' })], [], false)[0].address).toBe('neuer')
  })

  it('is over when the newest word says so, and stays open against an older stand-down', () => {
    expect(mergeAlarms([server()], [phone({ rev: 6, kind: 'standdown' })], [], false)[0].closed).toBe(true)
    expect(mergeAlarms([server({ rev: 7 })], [phone({ rev: 6, kind: 'standdown' })], [], false)[0].closed).toBe(false)
  })

  it('shows an answer the station does not have yet, and says that it is unsent', () => {
    expect(mergeAlarms([server()], [], [{ alarmId: 'a', answer: 'coming', at: iso(2) }], false)[0]).toMatchObject({ answer: 'coming', unsent: true })
    expect(mergeAlarms([server({ my_answer: 'coming' })], [phone({ answer: 'not_coming' })], [], true)[0]).toMatchObject({ answer: 'not_coming', unsent: true })
  })

  it('never shows an answer the station refused as given, and keeps what the station has', () => {
    const no = phone({ answer: 'coming', refused: true })
    expect(mergeAlarms([server()], [no], [], false)[0]).toMatchObject({ answer: null, refused: true })
    expect(mergeAlarms([server({ my_answer: 'not_coming' })], [no], [], true)[0]).toMatchObject({ answer: 'not_coming', unsent: false, refused: true })
    expect(mergeAlarms([server()], [no], [{ alarmId: 'a', answer: 'coming', at: iso(3) }], false)[0]).toMatchObject({ answer: 'coming', unsent: true, refused: false })
  })

  it('follows the station when nothing waits: another phone of this member may have answered later', () => {
    expect(mergeAlarms([server({ my_answer: 'not_coming' })], [phone({ answer: 'coming' })], [], false)[0]).toMatchObject({ answer: 'not_coming', unsent: false })
  })
})

it('asks for an answer for six hours, a test for ten minutes, never after the end', () => {
  const [alarm] = mergeAlarms([server()], [], [], false)
  const [test] = mergeAlarms([server({ kind: 'test' })], [], [], false)
  expect([isOpen(alarm, T + 359 * 60_000), isOpen(alarm, T + 361 * 60_000)]).toEqual([true, false])
  expect([isOpen(test, T + 9 * 60_000), isOpen(test, T + 11 * 60_000)]).toEqual([true, false])
  expect(asking([{ ...alarm, closed: true }, { ...alarm, answer: 'coming' }], T)).toEqual([])
})
