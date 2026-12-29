// What the member's part knows, in one place outside React: the phone's word first (at once,
// without the station), then the station's. Kept on the device, so the page opens without a network
// and says how old it is.
import { ApiError } from '../lib/api'
import { idbDel, idbGet, idbSet } from '../lib/idb'
import type { CrewAnswer, CrewPhoneAlarm, CrewPhonePlugin, CrewPhoneState } from '../lib/native/crewPhone'
import { serverNow, serverNowIso } from '../lib/serverClock'
import { mergeAlarms, type CrewAlarm, type PendingAnswer } from './alarms'
import type { CrewApi, CrewStatus, Me, ServerAlarm } from './api'
import { forgetArea, readArea, watched } from './myArea'
import { forgetMemberPhone, isMemberPhone, noteMemberPhone } from './start'

const KEPT = 'crew.kept'
const PENDING = 'crew.pending'

interface Kept { me: Me; alarms: ServerAlarm[]; at: number }

export interface CrewState {
  /** the first look at the phone and the kept state is over */
  ready: boolean
  /** nobody is signed in, or the station ended it */
  out: boolean
  me: Me | null
  phone: CrewPhoneState | null
  alarms: CrewAlarm[]
  /** when the station last answered; `reached` false = it did not answer the last time */
  at: number
  reached: boolean
  /** the clock of the last change here: what the screen calls «now» */
  now: number
  /** the phone's last word about an alarm (it arrived or was tapped), id null = a tapped message; `n` tells two for one id apart */
  called: { id: string | null; n: number } | null
}

const EMPTY: CrewState = { ready: false, out: false, me: null, phone: null, alarms: [], at: 0, reached: true, now: 0, called: null }

export function createCrewStore(api: CrewApi, phone: CrewPhonePlugin | null) {
  let state = EMPTY
  let server: ServerAlarm[] = []
  let onPhone: CrewPhoneAlarm[] = []
  /** Answers this page gave that the station does not show yet. In a browser they are the queue; beside
   *  a phone they only hold the screen until the phone's queue is through. */
  let pending: PendingAnswer[] = []
  /** moves with each sign-in and sign-out: a request of before says nothing about after */
  let session = 0
  const listeners = new Set<() => void>()

  const set = (patch: Partial<CrewState>) => {
    const next = { ...state, ...patch, now: serverNow() }
    state = { ...next, alarms: mergeAlarms(server, onPhone, pending, !!next.phone?.waiting) }
    listeners.forEach((l) => l())
  }
  const keep = () => state.me && idbSet(KEPT, { me: state.me, alarms: server, at: state.at } satisfies Kept)

  /** The phone's own word. A part that fails leaves the page with the station's. */
  async function askPhone() {
    if (!phone) return
    const [now, list] = await Promise.all([phone.state().catch(() => state.phone), phone.alarms().catch(() => ({ alarms: onPhone }))])
    onPhone = list.alarms
    set({ phone: now })
  }

  /** ⚠️ Any answer of the station that is not a 401 keeps the member signed in: a restart is not an end. */
  async function refused(error: unknown) {
    if (!(error instanceof ApiError && error.status === 401)) return set({ reached: false })
    await forget()
  }

  /** Nothing of the member stays on the page. The phone's part is `phone.stop()`. */
  async function clear() {
    session++
    await Promise.all([idbDel(KEPT), idbDel(PENDING), forgetArea()])
    server = []; onPhone = []; pending = []
  }
  async function forget() {
    await phone?.stop().catch(() => undefined)
    await clear()
    forgetMemberPhone()
    set({ ...EMPTY, ready: true, out: true })
  }

  /** The sign-in was refused and the member before is still in: their phone must ring as it did. */
  async function takeUp(before: CrewPhoneState) {
    await phone?.register()
    if (before.muted) await phone?.setMuted({ muted: true })
    const areas = before.area.on && watched(await readArea(api, state.me?.home_area_version ?? null))
    if (areas) await phone?.setAreas({ areas })
    await askPhone()
  }

  /** ⚠️ A 404 can mean «not yet»: the push was faster than the station. The answer stays. */
  async function sendPending() {
    for (const p of [...pending]) {
      const done = await api.answer(p.alarmId, { answer: p.answer, at: p.at }).catch((e: unknown) => (e instanceof ApiError && e.status === 422 ? null : undefined))
      if (done === undefined) continue
      if (done) server = [done, ...server.filter((a) => a.id !== done.id)]
      pending = pending.filter((x) => x !== p)
    }
    await idbSet(PENDING, pending)
  }

  async function refresh() {
    await askPhone()
    if (state.out) return
    const mine = session
    try {
      if (phone && !state.phone?.waiting) pending = []
      else if (pending.length && !phone) await sendPending()
      const [me, alarms] = await Promise.all([api.me(), api.alarms()])
      if (mine !== session) return
      server = alarms
      set({ me, at: serverNow(), reached: true })
      await keep()
    } catch (e) { if (mine === session) await refused(e) }
  }

  async function start() {
    const [kept, left] = await Promise.all([idbGet<Kept>(KEPT), idbGet<PendingAnswer[]>(PENDING)])
    pending = left ?? []
    server = kept?.alarms ?? []
    if (kept) set({ me: kept.me, at: kept.at })
    await askPhone()
    set({ ready: true })
  }

  let started: Promise<void> | null = null
  const call = (id: string | null) => askPhone().then(() => { set({ called: { id, n: (state.called?.n ?? 0) + 1 } }); return refresh() })
  if (phone) {
    void phone.addListener('alarm', ({ id }) => { void call(id) })
    void phone.addListener('message', () => { void call(null) })
    void phone.addListener('answer', () => { void refresh() })
    void phone.addListener('state', () => { void askPhone() })
  }

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      started ??= start()
      return () => { listeners.delete(listener) }
    },
    /** After it the page has what the phone and the device know. */
    ready: () => (started ??= start()),
    /** One round: the phone, then the station. `useResumingPoll` runs it. */
    refresh: async () => { await (started ??= start()); await refresh() },
    async signIn(invite: string) {
      // ⚠️ the phone lets go of whoever was signed in before the new session is there: with the new
      // cookie it would send their answers and their area in the name of the new member
      await (started ??= start())
      const before = isMemberPhone() ? state.phone : null
      await phone?.stop().catch(() => undefined)
      try { await api.signIn(invite) } catch (e) {
        if (before) await takeUp(before).catch(() => undefined)
        throw e
      }
      await clear()
      noteMemberPhone()
      set({ ...EMPTY, ready: true })
      await phone?.register().catch(() => undefined)
      await refresh()
    },
    async signOut() {
      await api.signOut()
      await forget()
    },
    /** Shown at once. It goes out through the phone's queue, in a browser through ours. */
    async answer(alarmId: string, answer: CrewAnswer) {
      const at = serverNowIso()
      pending = [...pending.filter((p) => p.alarmId !== alarmId), { alarmId, answer, at }]
      set({})
      if (phone) await phone.answer({ alarmId, answer, at })
      else await idbSet(PENDING, pending)
      await refresh()
    },
    setStatus(status: CrewStatus) {
      if (state.me) set({ me: { ...state.me, status } })
      void keep()
    },
    setPhone: (now: CrewPhoneState) => set({ phone: now }),
  }
}
export type CrewStore = ReturnType<typeof createCrewStore>
