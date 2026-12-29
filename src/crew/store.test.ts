// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../lib/api'
import { __resetIdbForTests, idbDel } from '../lib/idb'
import type { CrewPhoneAlarm, CrewPhonePlugin, CrewPhoneState } from '../lib/native/crewPhone'
import { serverNowIso } from '../lib/serverClock'
import type { CrewApi, Me, ServerAlarm } from './api'
import { CHANGING, isMemberPhone, setSignInMark, SIGN_IN, signInMark } from './start'
import { createCrewStore } from './store'

const alarm = (more: Partial<ServerAlarm> = {}): ServerAlarm => ({
  id: 'a', rev: 1, kind: 'alarm', title: 'Brand', address: '', text: '', lat: null, lng: null, groups: [], dispatched_at: serverNowIso(), closed_at: null, my_answer: null,
  counts: { coming: 0, not_coming: 0, open: 1 }, coming: null, alarm_groups: null, next_group: null, ...more,
})
const me = { person: { id: 'p', name: 'Muster Eva' } } as Me
const station = (more: Partial<CrewApi> = {}) => ({ me: async () => me, alarms: async () => [alarm()], signIn: async () => undefined, signOut: async () => undefined, ...more }) as unknown as CrewApi
const unreached = async () => { throw new ApiError(0, '') }
const other = { person: { id: 'q', name: 'Beispiel Max' } } as Me
const PHONE: CrewPhoneState = { deviceId: 'd', registered: true, checks: { notifications: true, loud: true, battery: true, location: true }, sound: 'pager', area: { on: false, inside: null }, waiting: 0, muted: false }
const received: CrewPhoneAlarm = { id: 'a', rev: 1, kind: 'alarm', title: 'Brand', address: '', text: '', group: '', lat: null, lng: null, received_at: serverNowIso(), rang: true }

function phonePart(more: Partial<CrewPhonePlugin> = {}) {
  const heard: Record<string, (o: never) => void> = {}
  const part = {
    state: async () => PHONE, alarms: async () => ({ alarms: [received] }), register: async () => undefined, stop: vi.fn(async () => undefined), answer: vi.fn(async (): Promise<{ sent: boolean; refused?: boolean }> => ({ sent: true })),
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
    setSignInMark('m')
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

  it('hands in no invite while the phone still holds the member before', async () => {
    setSignInMark('m')
    const signIn = vi.fn()
    const store = createCrewStore(station({ signIn }), phonePart({ stop: async () => { throw new Error('not all of it is gone') } }).part)
    await store.refresh()
    await expect(store.signIn('invite')).rejects.toThrow('not all of it is gone')
    expect(signIn).not.toHaveBeenCalled()
    expect(store.get()).toMatchObject({ out: false, me })
  })

  it('takes the phone up again as it was, but only once the station confirms the member before', async () => {
    const register = vi.fn(async () => undefined), setMuted = vi.fn(async () => PHONE)
    const { part } = phonePart({ state: async () => ({ ...PHONE, muted: true }), register, setMuted })
    const api = station({ signIn: async () => { throw new ApiError(0, '') } })
    const store = createCrewStore(api, part)
    await store.refresh()
    register.mockClear()
    api.me = unreached
    await expect(store.signIn('lost')).rejects.toThrow()
    expect([register.mock.calls.length, setMuted.mock.calls.length]).toEqual([0, 0])
    api.me = async () => me
    await store.refresh()
    expect(register).toHaveBeenCalledOnce()
    expect(setMuted).toHaveBeenCalledWith({ muted: true })
  })

  it('is the new member when the station took the invite and only its answer got lost', async () => {
    const setMuted = vi.fn()
    const { part } = phonePart({ state: async () => ({ ...PHONE, muted: true }), setMuted })
    const api = station({ signIn: async () => { api.me = async () => other; throw new ApiError(0, '') } })
    const store = createCrewStore(api, part)
    await store.refresh()
    await store.signIn('invite')
    expect(store.get()).toMatchObject({ out: false, me: other })
    expect(setMuted).not.toHaveBeenCalled()
  })

  it('signs out here at once without a network, and tells the station later', async () => {
    const signOut = vi.fn(async (): Promise<Response> => { throw new ApiError(0, '') })
    const store = createCrewStore(station({ signOut }), null)
    await store.refresh()
    await store.signOut()
    expect(store.get()).toMatchObject({ out: true, ending: true, me: null, alarms: [] })
    expect(isMemberPhone()).toBe(false)
    // the next start does not take the session up again, it ends it
    signOut.mockResolvedValue(new Response())
    const later = createCrewStore(station({ signOut }), null)
    await later.refresh()
    expect(later.get()).toMatchObject({ out: true, ending: false, me: null })
    expect(signInMark()).toBeNull()
  })

  it('shows nothing that the phone says only after the sign-out', async () => {
    let say = (_: { alarms: CrewPhoneAlarm[] }) => {}
    const { part, heard } = phonePart()
    const store = createCrewStore(station(), part)
    await store.refresh()
    part.alarms = () => new Promise((done) => { say = done })
    heard.state({} as never)
    await store.signOut()
    say({ alarms: [received] })
    await new Promise((done) => setTimeout(done))
    expect(store.get()).toMatchObject({ out: true, alarms: [] })
  })

  it('never sends a waiting answer as the member who signed in after, in this tab or another', async () => {
    const answer = vi.fn(async (): Promise<ServerAlarm> => { throw new ApiError(0, '') })
    const api = station({ answer })
    const store = createCrewStore(api, null)
    await store.refresh()
    await store.answer('a', 'not_coming')
    expect(answer).toHaveBeenCalledOnce()
    // the cookie is another member's although nothing here says so
    api.me = async () => other
    await store.refresh()
    expect(answer).toHaveBeenCalledOnce()
    expect(store.get()).toMatchObject({ me: other, alarms: [{ answer: null }] })
  })

  it('lets go when another tab signs in, also while that one waits for the station', async () => {
    const store = createCrewStore(station(), null)
    await store.refresh()
    const changed = () => window.dispatchEvent(new StorageEvent('storage', { key: SIGN_IN }))
    setSignInMark(CHANGING); changed()
    await vi.waitFor(() => expect(store.get()).toMatchObject({ out: true, me: null, alarms: [] }))
    setSignInMark('next'); changed()
    await vi.waitFor(() => expect(store.get()).toMatchObject({ out: false, me }))
  })

  it('registers the phone once at a signed-in start, without holding up the alarm', async () => {
    const register = vi.fn(() => new Promise<void>(() => undefined))
    const store = createCrewStore(station(), phonePart({ register }).part)
    await store.refresh()
    await store.refresh()
    expect(register).toHaveBeenCalledOnce()
    expect(store.get().alarms).toMatchObject([{ id: 'a' }])
  })

  it.each([400, 409, 422])('in a browser says that the station refused an answer (%i), and takes another one', async (status) => {
    let answer: CrewApi['answer'] = async () => { throw new ApiError(status, '') }
    const store = createCrewStore(station({ answer: (...a) => answer(...a) }), null)
    await store.refresh()
    await store.answer('a', 'coming')
    expect(store.get().alarms[0]).toMatchObject({ answer: null, unsent: false, refused: true })
    answer = async () => { throw new ApiError(404, '') }
    await store.answer('a', 'coming')
    expect(store.get().alarms[0]).toMatchObject({ answer: 'coming', unsent: true, refused: false })
  })

  it('on a phone believes its word that the station refused, at once or later', async () => {
    const { part, heard } = phonePart({ answer: async () => ({ sent: false, refused: true }) })
    const store = createCrewStore(station(), part)
    await store.refresh()
    await store.answer('a', 'coming')
    expect(store.get().alarms[0]).toMatchObject({ answer: null, refused: true })
    part.answer = async () => ({ sent: false })
    part.state = async () => ({ ...PHONE, waiting: 1 })
    await store.answer('a', 'coming')
    expect(store.get().alarms[0]).toMatchObject({ answer: 'coming', unsent: true, refused: false })
    heard.answer({ alarmId: 'a', answer: 'coming', sent: false, refused: true } as never)
    expect(store.get().alarms[0]).toMatchObject({ answer: null, refused: true })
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

  it('hears the phone: an alarm that came or was tapped, a tapped message', async () => {
    const { part, heard } = phonePart()
    const store = createCrewStore(station(), part)
    heard.alarm({ id: 'a' } as never)
    await vi.waitFor(() => expect(store.get().called).toEqual({ id: 'a', n: 1 }))
    heard.message({ id: 'of-the-sender' } as never)
    await vi.waitFor(() => expect(store.get().called).toEqual({ id: null, n: 2 }))
  })
})
