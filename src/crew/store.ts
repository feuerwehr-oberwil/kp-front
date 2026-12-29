// What the member's part knows, in one place outside React: the phone's word first (at once,
// without the station), then the station's. Kept on the device, so the page opens without a network
// and says how old it is.
// ⚠️ All of it belongs to one sign-in (./start · SIGN_IN), and a tab that finds another one drops what it
// holds. A browser's waiting answers belong to the member instead: they stay over a new sign-in of the same
// one, and go out only after the station said that this member is signed in.
import { ApiError, isRefusedStatus } from '../lib/api'
import { idbDel, idbGet, idbKeys, idbSet } from '../lib/idb'
import { newId } from '../lib/ids'
import type { CrewAnswer, CrewPhoneAlarm, CrewPhonePlugin, CrewPhoneState } from '../lib/native/crewPhone'
import { serverNow, serverNowIso } from '../lib/serverClock'
import { withTimeout } from '../lib/withTimeout'
import { mergeAlarms, type CrewAlarm, type PendingAnswer } from './alarms'
import type { CrewApi, CrewStatus, Me, ServerAlarm } from './api'
import { forgetArea, readArea, watched } from './myArea'
import { CHANGING, ENDING, isMemberPhone, setSignInMark, SIGN_IN, signInMark } from './start'

const KEPT = 'crew.kept'
/** How the phone was before a sign-in made it let go, for an app that is closed before the end of it. */
const OWED = 'crew.owed'
/** One entry per answer, so that two tabs never write over each other's. */
const PENDING = 'crew.pending.'
const entry = (person: string, { alarmId, at }: PendingAnswer) => `${PENDING}${person}.${alarmId}.${at}`

/** How long the phone's part may take to say how it is. */
const PHONE_MS = 3_000
/** How long a new sign-in waits for the answers of before. A phone tries for up to 10 seconds. */
const LAST_TRY_MS = 12_000
/** One request at a time that opens or ends a session, over all tabs. */
const SESSION_LOCK = 'kp-crew-session'

interface Owed { person?: string; phone: CrewPhoneState }
interface Kept { signIn: string; me: Me; alarms: ServerAlarm[]; at: number }

/** The station calls the answer itself wrong. A 404 can mean «not yet»: the push was faster than the station. */
const isRefusal = (e: unknown) => e instanceof ApiError && [400, 409, 422].includes(e.status)

/** The station's own «Nicht angemeldet», in each of its languages (backend/app/i18n.py). */
const NOT_SIGNED_IN = ['Nicht angemeldet', 'Not signed in', 'Non connecté', 'Non connesso']
/** ⚠️ Only this ends a sign-in, and with it the ringing. A proxy answers 401 too, and says nothing about the member. */
const isSignedOut = (e: unknown) => e instanceof ApiError && e.status === 401 && NOT_SIGNED_IN.includes(e.detail)

export interface CrewState {
  /** the first look at the phone and the kept state is over */
  ready: boolean
  /** nobody is signed in, or the station ended it */
  out: boolean
  /** signed out here; the station or the phone's part still has to hear it (`refresh` tries) */
  ending: boolean
  me: Me | null
  phone: CrewPhoneState | null
  /** false = the phone's part did not answer the last time, `phone` is older */
  phoneRead: boolean
  alarms: CrewAlarm[]
  /** when the station last answered; `reached` false = it did not answer the last time */
  at: number
  reached: boolean
  /** the clock of the last change here: what the screen calls «now» */
  now: number
  /** the phone's last word: an alarm arrived or was tapped, id null = a tapped message; `n` tells two for one id apart */
  called: { id: string | null; n: number } | null
}

const EMPTY: CrewState = { ready: false, out: false, ending: false, me: null, phone: null, phoneRead: false, alarms: [], at: 0, reached: true, now: 0, called: null }

export function createCrewStore(api: CrewApi, phone: CrewPhonePlugin | null) {
  let state = EMPTY
  let server: ServerAlarm[] = []
  let onPhone: CrewPhoneAlarm[] = []
  /** Answers this page gave that the station does not show yet. In a browser they are the queue; beside
   *  a phone they only hold the screen until the phone's queue is through. */
  let pending: PendingAnswer[] = []
  /** those of them that the device does not hold (yet) */
  const unkept = new Set<PendingAnswer>()
  /** ids of the alarms whose last answer the station refused */
  let refusedAnswers: string[] = []
  /** the sign-in that everything above belongs to */
  let mark: string | null = null
  /** moves with each sign-in and sign-out: a request of before says nothing about after */
  let session = 0
  /** the phone told the station about itself since this start */
  let told = false
  /** an invite is on its way to the station */
  let signing = false
  /** The phone let go for a sign-in that failed. It gets this back once the station confirms the member before. */
  let owed: Owed | null = null
  const listeners = new Set<() => void>()

  const set = (patch: Partial<CrewState>) => {
    const next = { ...state, ...patch, now: serverNow() }
    state = { ...next, alarms: mergeAlarms(server, onPhone, pending, !!next.phone?.waiting, refusedAnswers) }
    listeners.forEach((l) => l())
  }
  const ours = () => signInMark() === mark
  const sign = (as: string | null) => { mark = as; setSignInMark(as) }
  const keep = () => (state.me && mark && ours() ? idbSet(KEPT, { signIn: mark, me: state.me, alarms: server, at: state.at } satisfies Kept) : undefined)

  /** The queue as the device has it, also what another tab put there. The last word per alarm counts. */
  async function readQueue(person: string) {
    const mine = session
    const keys = await idbKeys(`${PENDING}${person}.`)
    if (!keys.ok || !keys.value) return
    const found = await Promise.all(keys.value.map(async (key) => pending.find((p) => entry(person, p) === key) ?? idbGet<PendingAnswer>(key)))
    if (mine !== session) return
    const all = [...found.filter((p) => p !== null), ...pending.filter((p) => unkept.has(p))].sort((a, b) => (a.at < b.at ? 1 : -1))
    pending = all.filter((p, i) => all.findIndex((q) => q.alarmId === p.alarmId) === i)
    await Promise.all(all.filter((p) => !pending.includes(p)).map((p) => idbDel(entry(person, p))))
  }
  /** `but`: the member whose answers stay. */
  async function dropQueue(but?: string) {
    const keys = await idbKeys(PENDING)
    if (keys.ok) await Promise.all((keys.value ?? []).filter((key) => !but || !key.startsWith(`${PENDING}${but}.`)).map(idbDel))
  }

  let line: Promise<unknown> = Promise.resolve()
  function alone<T>(run: () => Promise<T>): Promise<T> {
    if ('locks' in navigator) return navigator.locks.request(SESSION_LOCK, run)
    const next = line.then(run)
    line = next.catch(() => undefined)
    return next
  }

  /** The phone's own word. A part that fails or hangs leaves the page with the station's. */
  async function askPhone() {
    if (!phone || state.ending) return
    const mine = session
    const [now, list] = await Promise.all([withTimeout(phone.state(), PHONE_MS).catch(() => null), withTimeout(phone.alarms(), PHONE_MS).catch(() => null)])
    if (mine !== session) return
    if (list) onPhone = list.alarms
    set({ phone: now ?? state.phone, phoneRead: !!now })
  }

  /** Nothing of the member stays in this page's memory. */
  function empty(then: Partial<CrewState>) {
    session++
    server = []; onPhone = []; pending = []; refusedAnswers = []
    unkept.clear()
    told = false; owed = null
    set({ ...EMPTY, ready: true, ...then })
  }
  const wipe = () => Promise.all([idbDel(KEPT), idbDel(OWED), forgetArea()])

  /** The member is out, on this device at once. `known`: the station said so itself; then a browser keeps the
   *  answers that wait, for a new sign-in of the same member. */
  async function end(known: boolean) {
    sign(ENDING)
    empty({ out: true, ending: true })
    await Promise.all([wipe(), !known && dropQueue()])
    await settleEnd(known)
  }
  let settling: Promise<boolean> | null = null
  const settleEnd = (known = false) => (settling ??= alone(() => settle(known)).finally(() => { settling = null }))
  /** ⚠️ Only under the lock: the request that ends the session names it by its cookie alone, so no new
   *  sign-in may come before it. False = the phone's part or the station has not taken the sign-out yet. */
  async function settle(known = false): Promise<boolean> {
    if (!state.ending) return true
    if (!ours()) return false
    const mine = session
    try {
      await phone?.stop()
      if (!known) await api.signOut().catch((e: unknown) => { if (!isSignedOut(e)) throw e })
    } catch { return false }
    if (mine !== session || !ours()) return false
    sign(null)
    set({ ending: false })
    return true
  }

  /** Another tab signed in or out: this one starts again from what the device keeps now. */
  async function follow() {
    mark = signInMark()
    if (mark === CHANGING) return empty({ out: true })
    empty({ ready: false })
    await (started = start())
  }

  /** The member before is still in: their phone must ring as it did. */
  async function takeUp(before: CrewPhoneState) {
    await phone?.register()
    // a tone this app no longer has must not hold up the rest
    await phone?.chooseSound({ id: before.sound }).catch(() => undefined)
    if (before.muted) await phone?.setMuted({ muted: true })
    const areas = before.area.on && watched(await readArea(api, state.me?.home_area_version ?? null))
    if (areas) await phone?.setAreas({ areas })
    told = true; owed = null
    await idbDel(OWED)
    await askPhone()
  }

  function refuse(alarmId: string) {
    pending = pending.filter((p) => p.alarmId !== alarmId)
    refusedAnswers = [...refusedAnswers.filter((id) => id !== alarmId), alarmId]
    set({})
  }

  async function sendPending(person: string) {
    const mine = session
    for (const p of [...pending]) {
      const done = await api.answer(p.alarmId, { answer: p.answer, at: p.at }).catch((e: unknown) => (isRefusal(e) ? null : undefined))
      if (mine !== session || !ours()) return
      if (done === undefined) continue
      unkept.delete(p)
      await idbDel(entry(person, p))
      if (mine !== session) return
      if (!pending.includes(p)) continue
      if (done) { server = [done, ...server.filter((a) => a.id !== done.id)]; pending = pending.filter((x) => x !== p) }
      else refuse(p.alarmId)
    }
  }

  /** The invite of a new sign-in waits for this: how many answers the station has not taken after one more try. */
  async function lastTry(): Promise<number> {
    if (phone) {
      await askPhone()
      if (!state.phone?.waiting) return 0
      // it sends the phone's queue too
      await withTimeout(phone.register(), LAST_TRY_MS).catch(() => undefined)
      await askPhone()
      return state.phone?.waiting ?? 0
    }
    const left = async () => { const keys = await idbKeys(PENDING); return Math.max((keys.ok && keys.value?.length) || 0, unkept.size) }
    if (!await left()) return 0
    if (state.me) await withTimeout(refresh(), LAST_TRY_MS).catch(() => undefined)
    return left()
  }

  async function refresh(): Promise<void> {
    if (signing) return
    if (!ours()) await follow()
    if (state.ending) return void await settleEnd()
    await askPhone()
    if (state.out) return
    const mine = session
    try {
      if (phone && !state.phone?.waiting) pending = []
      const list = api.alarms()
      list.catch(() => undefined)
      // `/me` alone says whether the member is still signed in, so its word comes first
      const me = await api.me().catch(async (e: unknown) => {
        if (!isSignedOut(e)) throw e
        if (mine === session && ours()) await end(true)
        return null
      })
      if (!me) return
      let alarms = await list
      if (mine !== session || !ours()) return
      if (state.me && state.me.person.id !== me.person.id) {
        // another member has the session by now: nothing kept here is theirs
        await wipe()
        sign(newId('signin'))
        empty({})
        return await refresh()
      }
      if (!phone) {
        if (!state.me) await dropQueue(me.person.id)
        await readQueue(me.person.id)
        if (mine !== session || !ours()) return
        if (pending.length) { await sendPending(me.person.id); alarms = await api.alarms() }
      }
      if (mine !== session || !ours()) return
      if (!isMemberPhone()) sign(newId('signin'))
      server = alarms
      set({ me, at: serverNow(), reached: true })
      looked()
      await keep()
      if (owed?.person === me.person.id) await takeUp(owed.phone).catch(() => undefined)
      // not waited for: it may take a while, and an alarm must show at once
      else if (phone && !told) { told = true; void phone.register().then(askPhone, () => { told = false }) }
    } catch { if (mine === session && ours()) set({ reached: false }) }
  }

  async function start() {
    mark = signInMark()
    if (mark === ENDING) return set({ ready: true, out: true, ending: true })
    const mine = session
    const [kept, left] = await Promise.all([idbGet<Kept>(KEPT), phone && idbGet<Owed>(OWED)])
    if (mine !== session) return
    owed = left
    if (mark && kept?.signIn === mark) {
      server = kept.alarms
      if (!phone) await readQueue(kept.me.person.id)
      if (mine !== session) return
      set({ me: kept.me, at: kept.at })
    }
    await askPhone()
    set({ ready: true })
  }

  let started: Promise<void> | null = null
  let looked: () => void
  /** the station gave its alarms for the first time */
  const asked = new Promise<void>((done) => { looked = done })
  const call = (id: string | null) => askPhone().then(() => { set({ called: { id, n: (state.called?.n ?? 0) + 1 } }); return refresh() })
  if (phone) {
    void phone.addListener('alarm', ({ id }) => { void call(id) })
    void phone.addListener('message', () => { void call(null) })
    void phone.addListener('answer', ({ alarmId, refused: no }) => { if (no) refuse(alarmId); void refresh() })
    void phone.addListener('state', () => { void askPhone() })
  }
  window.addEventListener('storage', (e) => { if (e.key === SIGN_IN && started && !ours()) void refresh() })

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      started ??= start()
      return () => { listeners.delete(listener) }
    },
    /** After it the page has what the phone and the device know. */
    ready: () => (started ??= start()),
    /** After it the station has said once which alarms there are. An error does not count. */
    asked: () => asked,
    /** One round: the phone, then the station. `useResumingPoll` runs it. */
    refresh: async () => { await (started ??= start()); await refresh() },
    /** 0 = signed in. Else so many answers of before wait for the station: nothing happened yet, and `anyway` says
     *  that the member accepts their loss. */
    async signIn(invite: string, anyway = false): Promise<number> {
      await (started ??= start())
      const left = anyway ? 0 : await lastTry()
      if (left) return left
      let before = null as { mark: string | null; phone: CrewPhoneState | null; person?: string } | null
      try {
        await alone(async () => {
          if (!ours()) await follow()
          if (state.ending && !await settle()) throw new ApiError(0, '')
          // ⚠️ a phone that rings lets go only when the station answers: without a network it would stay silent
          if (phone && isMemberPhone()) await api.me().catch((e: unknown) => { if (!isSignedOut(e)) throw new ApiError(0, '') })
          if (isMemberPhone()) before = { mark, phone: state.phone, person: state.me?.person.id }
          session++
          signing = true
          sign(CHANGING)
          // ⚠️ the phone lets go of whoever was signed in before the new session is there: with the new
          // cookie it would send their answers and their area in the name of the new member
          if (before?.phone) await idbSet(OWED, { person: before.person, phone: before.phone } satisfies Owed)
          await phone?.stop()
          await api.signIn(invite)
        })
      } catch (e) {
        if (!signing) throw e
        signing = false
        sign(before?.mark ?? null)
        owed = before?.phone ? { person: before.person, phone: before.phone } : null
        if (!before && e instanceof ApiError && isRefusedStatus(e.status)) throw e
        // the station may have taken it although its answer got lost: it says whose phone this is now
        set({ out: false })
        await refresh()
        if (state.me && state.me.person.id !== before?.person) return 0
        throw e
      }
      await wipe()
      signing = false
      sign(newId('signin'))
      empty({})
      await phone?.register().then(() => { told = true }, () => undefined)
      await refresh()
      return 0
    },
    /** At once here, also without a network; the station hears it as soon as it can. */
    signOut: () => end(false),
    /** Shown at once. It goes out through the phone's queue, in a browser through ours. */
    async answer(alarmId: string, answer: CrewAnswer) {
      const at = serverNowIso(), mine = session, given: PendingAnswer = { alarmId, answer, at }
      const older = pending.filter((p) => p.alarmId === alarmId && p.at !== at)
      pending = [...pending.filter((p) => p.alarmId !== alarmId), given]
      refusedAnswers = refusedAnswers.filter((id) => id !== alarmId)
      if (!phone) unkept.add(given)
      set({})
      if (!phone) {
        const person = state.me?.person.id ?? ''
        if (await idbSet(entry(person, given), given)) unkept.delete(given)
        await Promise.all(older.map((p) => idbDel(entry(person, p))))
      } else {
        const said = await phone.answer({ alarmId, answer, at }).catch((e: unknown) => {
          // the phone did not even keep it: the question stands again
          if (mine === session) { pending = pending.filter((p) => p.at !== at); set({}) }
          throw e
        })
        if (said.refused && mine === session) refuse(alarmId)
      }
      await refresh()
    },
    setStatus(status: CrewStatus) {
      if (state.me) set({ me: { ...state.me, status } })
      void keep()
    },
    setPhone: (now: CrewPhoneState) => set({ phone: now, phoneRead: true }),
  }
}
export type CrewStore = ReturnType<typeof createCrewStore>
