// The Atemschutz-Überwachung outside the app. The clock of the most urgent Trupp runs on the lock
// screen of every phone that has the Einsatz open, without a tap (owner, 24.12.2026: a Trupp was
// inside and the phone showed nothing). «Klingelt hier» (owner picks, 22.12.2026) is the choice of
// the one phone that does the Überwachung: it rings when a Trupp is überfällig – locked, silent or
// with the app closed. Chosen on the Trupps bell or on the row that asks for it
// (components/TruppWatchMeldung), per device and Einsatz. The app sends the whole picture on every
// change; the phone rings from it on its own.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { appConfig } from '../../config/appConfig'
import { contactStamp, truppHeadName, truppInField, truppInNotfall } from '../atemschutz'
import { fillTemplate } from '../format'
import { SESSION_REFUSED_EVENT } from '../api'
import { serverClockOffsetMs, serverNow } from '../serverClock'
import { useSteadyFns } from '../useSteadyFns'
import { toast } from '../ui'
import { has, PhoneSettings, refusal, TruppWatch, type Refusal, type TruppWatchPlugin } from './features'
import type { Trupp } from '../../types'

type Picture = Parameters<TruppWatchPlugin['set']>[0]
const NOTHING: Picture = { alarms: [], status: null }
const KEY = 'kp.atemschutz.watch'
/** the Einsatz whose clock this phone shows: a tap on the clock opens it */
const SHOWN_KEY = 'kp.atemschutz.watch.shown'
/** the Einsatz whose question (row · TruppWatchMeldung) was waved away on this device */
const LATER_KEY = 'kp.atemschutz.watch.later'
const readKey = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const keep = (key: string, value: string | null) => {
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key) } catch { /* this session only */ }
}

/** The alarms and the clock for these Trupps. `ahead`: this device's clock minus the station's, ms. */
export function truppPicture(trupps: readonly Trupp[], o: { incident: string; startedAt: string; intervalMin: number; graceSec: number; ahead: number; now?: number }): Picture {
  const az = appConfig.copy.atemschutz
  const now = o.now ?? serverNow()
  // no contact to count from (lib/atemschutz · contactStamp): overdue
  const contactOf = (t: Trupp) => Date.parse(contactStamp(t, now) ?? '') || now - o.intervalMin * 60_000 - o.graceSec * 1000
  const inside = trupps.filter(truppInField)
    .map((t) => ({
      id: t.id,
      name: [t.no != null && fillTemplate(az.truppTerm, { name: t.no }), truppHeadName(t)].filter(Boolean).join(' · '),
      contact: contactOf(t) + o.ahead,
      first: truppInNotfall(t) ? 0 : 1,
    }))
    .sort((a, b) => a.first - b.first || a.contact - b.contact)
  const due = (contact: number) => contact + o.intervalMin * 60_000
  const [first] = inside
  return {
    alarms: inside.map((t) => ({ trupp: t.id, at: due(t.contact) + o.graceSec * 1000, title: fillTemplate(az.watchAlarm, { name: t.name }) })),
    status: first ? {
      trupp: first.id, name: first.name, incident: o.incident, started: Date.parse(o.startedAt),
      contact: first.contact, due: due(first.contact), others: inside.length - 1,
    } : null,
  }
}

const limitOf = (alarm: 'ok' | Refusal) => alarm === 'ok' ? null : alarm === 'denied' ? 'denied' : 'clock'

let ending: ReturnType<typeof setTimeout> | undefined
/** the last picture had alarms */
let ringing = false
/** Answers why the phone could not show it, if it could not. */
const send = (picture: Picture): Promise<Refusal | null> => {
  clearTimeout(ending)
  ringing = picture.alarms.length > 0
  return TruppWatch.set(picture).then(() => null, refusal)
}
/** This phone rings for a Trupp: a sign-out ends that, and its question says so (lib/logoutConfirm). */
export const truppAlarmsSet = () => ringing
/** A moment later: a workspace that mounts again at once (a merge from the server) keeps its alarms. */
const end = () => { clearTimeout(ending); ending = setTimeout(() => void send(NOTHING), 1500) }

/** The switch and what it does. `watch` is undefined where the platform has none. */
export function useTruppWatch({ incidentId, incident, startedAt, trupps, active, intervalMin, graceSec }: {
  incidentId: string; incident: string; startedAt: string; trupps: readonly Trupp[]
  /** the Einsatz is running and its clocks count (IncidentWorkspace · azAlarmActive) */
  active: boolean
  intervalMin: number; graceSec: number
}) {
  const offered = has('TruppWatch')
  const [chosen, setChosen] = useState(() => offered ? readKey(KEY) : null)
  const [later, setLater] = useState(() => offered ? readKey(LATER_KEY) : null)
  const on = offered && chosen === incidentId
  /** why this phone cannot ring although it is chosen: refused (now or later in the settings), or an
   *  older system that has the clock only */
  const [limit, setLimit] = useState<'denied' | 'clock' | null>(null)
  /** Live Activities are off for this app in the phone's settings: no clock */
  const [noClock, setNoClock] = useState(false)
  /** the phone did not take the alarms of the last picture: it does not ring, whatever it allowed before */
  const [failed, setFailed] = useState(false)

  const turn = useCallback(async (next: boolean) => {
    const say = appConfig.copy.atemschutz
    if (next) {
      const got = await TruppWatch.allow().catch((e: unknown) => ({ alarm: refusal(e), status: refusal(e) }))
      if (got.alarm !== 'ok') {
        // refused, or an older system: the clock alone still helps, said as such
        const clock = got.status === 'ok'
        const denied = got.alarm === 'denied'
        toast(!clock ? say.watchDenied : denied ? say.watchDeniedClock : say.watchClockOnly, {
          icon: 'bell-off', tone: 'fail',
          action: denied && has('PhoneSettings') ? { label: appConfig.copy.openSettings, onClick: () => void PhoneSettings.open() } : undefined,
        })
        if (!clock) return
      }
      setLimit(limitOf(got.alarm))
    }
    keep(KEY, next ? incidentId : null)
    setChosen(next ? incidentId : null)
  }, [incidentId])
  const [tries, setTries] = useState(0)
  const retry = useCallback(() => setTries((n) => n + 1), [])
  const notNow = useCallback(() => { keep(LATER_KEY, incidentId); setLater(incidentId) }, [incidentId])

  // the phone's settings can change while the app sleeps: the bell says what is true
  useEffect(() => {
    if (!on) return
    const look = () => { if (!document.hidden) void TruppWatch.allow().then(({ alarm }) => setLimit(limitOf(alarm)), () => undefined) }
    look()
    document.addEventListener('visibilitychange', look)
    return () => document.removeEventListener('visibilitychange', look)
  }, [on])

  const picture = useMemo(() => {
    if (!offered) return ''
    // whole steps: the measured difference moves a little with every answer of the station
    const ahead = Math.round((serverClockOffsetMs() ?? 0) / 5000) * 5000
    return JSON.stringify(active ? { ...truppPicture(trupps, { incident, startedAt, intervalMin, graceSec, ahead }), ...(!on && { alarms: [] }) } : NOTHING)
  }, [offered, on, active, trupps, incident, startedAt, intervalMin, graceSec])
  useEffect(() => {
    if (!offered) return
    const now = JSON.parse(picture) as Picture
    if (now.status) keep(SHOWN_KEY, incidentId)
    // again when the app comes back: iOS starts no clock from the background, and a setting can have changed there
    let current = true
    const tell = () => void send(now).then((why) => {
      if (!current) return
      setNoClock(why === 'clock')
      if (!now.alarms.length) { setFailed(false); return }
      if (why === 'denied') setLimit('denied')
      setFailed(why === 'failed')
    })
    const back = () => { if (!document.hidden) tell() }
    tell()
    document.addEventListener('visibilitychange', back)
    return () => { current = false; document.removeEventListener('visibilitychange', back) }
  }, [offered, picture, incidentId, tries])
  useEffect(() => offered ? end : undefined, [offered])

  const inside = active && trupps.some(truppInField)
  return useMemo(() => offered ? {
    on, limit: !on ? null : failed ? 'failed' as const : limit, turn,
    /** what the row says while a Trupp is inside (components/TruppWatchMeldung) – that a chosen alarm
     *  failed stands until it is set, also where the question was waved away */
    ask: !inside ? null : on && failed ? 'failed' as const : later === incidentId ? null : noClock ? 'clock' as const : on ? null : 'ring' as const,
    notNow, retry,
  } : undefined, [offered, on, limit, failed, turn, inside, later, incidentId, noClock, notNow, retry])
}
export type TruppWatchSwitch = NonNullable<ReturnType<typeof useTruppWatch>>

/** The alarm's «Öffnen» or a tap on the clock. The phone knows the Trupp, this device the Einsatz. The phone keeps a tap that started the app until `ready`. */
export function useTruppWatchOpened(ready: boolean, onOpen: (incidentId: string, truppId: string) => void) {
  const { open } = useSteadyFns({ open: onOpen })
  useEffect(() => {
    if (!ready || !has('TruppWatch')) return
    const listener = TruppWatch.addListener('open', ({ trupp }) => {
      const incident = readKey(SHOWN_KEY)
      if (incident) open(incident, trupp)
    })
    return () => { void listener.then((l) => l.remove()) }
  }, [ready, open])
}

/** No Einsatz is open here any more (closed on another device while the app slept): nothing rings. */
export function useNoTruppWatch(none: boolean) {
  useEffect(() => { if (none && has('TruppWatch')) end() }, [none])
}

/** The server ended the session (a new PIN, a deactivated account): the phone stops ringing for the
 *  Trupps and says so itself, since this app is on the login screen a moment later. */
export function useTruppWatchLost() {
  useEffect(() => {
    if (!has('TruppWatch')) return
    const lost = () => {
      const say = appConfig.copy.atemschutz
      void send({ ...NOTHING, lost: { title: say.watchLostTitle, text: say.watchLostText } })
    }
    window.addEventListener(SESSION_REFUSED_EVENT, lost)
    return () => window.removeEventListener(SESSION_REFUSED_EVENT, lost)
  }, [])
}
