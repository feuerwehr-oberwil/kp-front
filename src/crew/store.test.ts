// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../lib/api'
import { __resetIdbForTests, idbDel } from '../lib/idb'
import type { CrewPhoneAlarm, CrewPhonePlugin, CrewPhoneState } from '../lib/native/crewPhone'
import { serverNowIso } from '../lib/serverClock'
import type { CrewApi, Me, ServerAlarm } from './api'
import { isMemberPhone, noteMemberPhone } from './start'
import { createCrewStore } from './store'

const alarm = (more: Partial<ServerAlarm> = {}): ServerAlarm => ({
  id: 'a', rev: 1, kind: 'alarm', title: 'Brand', address: '', text: '', lat: null, lng: null, groups: [], dispatched_at: serverNowIso(), closed_at: null, my_answer: null,
  counts: { coming: 0, not_coming: 0, open: 1 }, coming: null, alarm_groups: null, next_group: null, ...more,
})
const me = { person: { id: 'p', name: 'Muster Eva' } } as Me
const station = (more: Partial<CrewApi> = {}) => ({ me: async () => me, alarms: async () => [alarm()], signIn: async () => undefined, signOut: async () => undefined, ...more }) as unknown as CrewApi
const unreached = async () => { throw new ApiError(0, '') }
const PHONE: CrewPhoneState = { deviceId: 'd', registered: true, checks: { notifications: true, loud: true, battery: true, location: true }, sound: 'pager', area: { on: false, inside: null }, waiting: 0, muted: false }
const received: CrewPhoneAlarm = { id: 'a', rev: 1, kind: 'alarm', title: 'Brand', address: '', text: '', group: '', lat: null, lng: null, received_at: serverNowIso(), rang: true }

function phonePart(more: Partial<CrewPhonePlugin> = {}) {
  const heard: Record<string, (o: never) => void> = {}
  const part = {
    state: async () => PHONE, alarms: async () => ({ alarms: [received] }), register: async () => undefined, stop: vi.fn(async () => undefined), answer: vi.fn(async () => ({ sent: true })),
    addListener: async (event: string, listener: (o: never) => void) => { heard[event] = listener; return { remove: async () => undefined } }, ...more,
  }
  return { part: part as unknown as CrewPhonePlugin & typeof part, heard }
}

beforeEach(async () => {
  localStorage.clear()
  await Promise.all(['crew.kept', 'crew.pending'].map(idbDel))
  __resetIdbForTests()
})

describe('what the member\'s part knows', () => {
  it('has the alarm from the phone before the station answers', async () => {
    const store = createCrewStore(station({ me: () => new Promise(() => undefined) }), phonePart().part)
    store.subscribe(() => undefined)
    void store.refresh()
    await vi.waitFor(() => expect(store.get()).toMatchObject({ ready: true, me: null, alarms: [{ id: 'a', counts: null }] }))
  })

  it('opens from what it kept, and says that the station was not reached', async () => {
    await createCrewStore(station(), null).refresh()
    const later = createCrewStore(station({ me: unreached }), null)
    await later.refresh()
    expect(later.get()).toMatchObject({ me, reached: false, out: false, alarms: [{ id: 'a' }] })
    expect(later.get().at).toBeGreaterThan(0)
  })

  it('ends on a 401 with everything of the member gone, and on nothing else', async () => {
    noteMemberPhone()
    const { part } = phonePart()
    const refuse = (status: number) => async () => { throw new ApiError(status, '') }
    const store = createCrewStore(station({ me: refuse(503) }), part)
    await store.refresh()
    expect([store.get().out, isMemberPhone()]).toEqual([false, true])
    expect(part.stop).not.toHaveBeenCalled()

    const ended = createCrewStore(station({ me: refuse(401) }), part)
    await ended.refresh()
    expect(ended.get()).toMatchObject({ out: true, me: null })
    expect([vi.mocked(part.stop).mock.calls.length, isMemberPhone()]).toEqual([1, false])
  })

  it('a refusal from before the sign-in does not end the new session', async () => {
    let refuse = (_: ApiError) => {}
    const first = new Promise<Me>((_, reject) => { refuse = reject })
    const answers = [() => first, async () => me]
    const store = createCrewStore(station({ me: () => (answers.shift() ?? (async () => me))() }), null)
    const old = store.refresh()
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    await store.signIn('invite')
    refuse(new ApiError(401, ''))
    await old
    expect(store.get()).toMatchObject({ out: false, me })
  })

  it('lets the phone go before the next member signs in, and registers it after', async () => {
    const done: string[] = []
    const note = (what: string) => async () => { done.push(what) }
    const { part } = phonePart({ stop: note('stop'), register: note('register') })
    await createCrewStore(station({ signIn: note('signIn') as never }), part).signIn('invite')
    expect(done).toEqual(['stop', 'signIn', 'register'])
  })

  it('takes the phone up again as it was when the link of another member is refused', async () => {
    noteMemberPhone()
    const register = vi.fn(async () => undefined), setMuted = vi.fn(async () => PHONE)
    const { part } = phonePart({ state: async () => ({ ...PHONE, muted: true }), register, setMuted })
    const store = createCrewStore(station({ signIn: async () => { throw new ApiError(410, '') } }), part)
    await store.refresh()
    await expect(store.signIn('used')).rejects.toThrow()
    expect(register).toHaveBeenCalledOnce()
    expect(setMuted).toHaveBeenCalledWith({ muted: true })
    expect(store.get()).toMatchObject({ out: false, me })
  })

  it('in a browser an answer waits until the station takes it, over a 404 that means «not yet»', async () => {
    let answer: CrewApi['answer'] = async () => { throw new ApiError(404, '') }
    const api = station({ answer: (...a) => answer(...a) })
    const store = createCrewStore(api, null)
    await store.refresh()
    await store.answer('a', 'coming')
    expect(store.get().alarms[0]).toMatchObject({ answer: 'coming', unsent: true })

    answer = async () => alarm({ my_answer: 'coming' })
    api.alarms = async () => [alarm({ my_answer: 'coming' })]
    const nextStart = createCrewStore(api, null)
    await nextStart.refresh()
    expect(nextStart.get().alarms[0]).toMatchObject({ answer: 'coming', unsent: false })
  })

  it('on a phone the answer goes through the phone, which says when it is unsent', async () => {
    const { part } = phonePart()
    part.state = async () => ({ ...PHONE, waiting: 1 })
    const store = createCrewStore(station({ answer: vi.fn() }), part)
    await store.refresh()
    await store.answer('a', 'not_coming')
    expect(part.answer).toHaveBeenCalledWith({ alarmId: 'a', answer: 'not_coming', at: expect.any(String) })
    expect(store.get().alarms[0]).toMatchObject({ answer: 'not_coming', unsent: true })
  })

  it('hears the phone: an alarm that came or was tapped', async () => {
    const { part, heard } = phonePart()
    const store = createCrewStore(station(), part)
    heard.alarm({ id: 'a' } as never)
    await vi.waitFor(() => expect(store.get().called).toEqual({ id: 'a', n: 1 }))
  })
})
