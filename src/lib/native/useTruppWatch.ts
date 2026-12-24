// «Klingelt hier» (owner picks, 22.12.2026): the one phone that does the Atemschutz-Überwachung
// rings when a Trupp is überfällig – locked, silent or with the app closed – and shows the running
// clock on its lock screen. Chosen on the Trupps bell, per device and Einsatz. The app sends the
// whole picture on every change; the phone rings from it on its own.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { appConfig } from '../../config/appConfig'
import { truppHeadName, truppInField, truppInNotfall } from '../atemschutz'
import { fillTemplate } from '../format'
import { SESSION_REFUSED_EVENT } from '../api'
import { serverClockOffsetMs } from '../serverClock'
import { useSteadyFns } from '../useSteadyFns'
import { toast } from '../ui'
import { has, PhoneSettings, refusal, TruppWatch, type Refusal, type TruppWatchPlugin } from './features'
import type { Trupp } from '../../types'

type Picture = Parameters<TruppWatchPlugin['set']>[0]
const NOTHING: Picture = { alarms: [], status: null }
const KEY = 'kp.atemschutz.watch'
const OFFERED_KEY = 'kp.atemschutz.watch.offered'
const readKey = () => { try { return localStorage.getItem(KEY) } catch { return null } }

/** The alarms and the clock for these Trupps. `ahead`: this device's clock minus the station's, ms. */
export function truppPicture(trupps: readonly Trupp[], o: { incident: string; startedAt: string; intervalMin: number; graceSec: number; ahead: number }): Picture {
  const az = appConfig.copy.atemschutz
  const inside = trupps.filter(truppInField)
    .map((t) => ({
      id: t.id,
      name: [t.no != null && fillTemplate(az.truppTerm, { name: t.no }), truppHeadName(t)].filter(Boolean).join(' · '),
      contact: Date.parse(t.lastContactTime || t.entryTime || '') + o.ahead,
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
const send = (picture: Picture) => {
  clearTimeout(ending)
  ringing = picture.alarms.length > 0
  void TruppWatch.set(picture).catch(() => undefined)
}
/** This phone rings for a Trupp: a sign-out ends that, and its question says so (lib/logoutConfirm). */
export const truppAlarmsSet = () => ringing
/** A moment later: a workspace that mounts again at once (a merge from the server) keeps its alarms. */
const end = () => { clearTimeout(ending); ending = setTimeout(() => send(NOTHING), 1500) }

/** The switch and what it does. `watch` is undefined where the platform has none. */
export function useTruppWatch({ incidentId, incident, startedAt, trupps, active, intervalMin, graceSec }: {
  incidentId: string; incident: string; startedAt: string; trupps: readonly Trupp[]
  /** the Einsatz is running and its clocks count (IncidentWorkspace · azAlarmActive) */
  active: boolean
  intervalMin: number; graceSec: number
}) {
  const offered = has('TruppWatch')
  const [chosen, setChosen] = useState(readKey)
  const on = offered && chosen === incidentId
  /** why this phone cannot ring although it is chosen: refused (now or later in the settings), or an
   *  older system that has the clock only */
  const [limit, setLimit] = useState<'denied' | 'clock' | null>(null)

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
    try { if (next) localStorage.setItem(KEY, incidentId); else localStorage.removeItem(KEY) } catch { /* this session only */ }
    setChosen(next ? incidentId : null)
  }, [incidentId])

  /** A Trupp was sent in on this device: whoever does that often does the Überwachung too. Asked once
   *  per Einsatz, because nobody finds the bell's switch in time (owner, 24.12.2026). */
  const offer = useCallback(() => {
    try {
      if (on || localStorage.getItem(OFFERED_KEY) === incidentId) return
      localStorage.setItem(OFFERED_KEY, incidentId)
    } catch { return }
    const say = appConfig.copy.atemschutz
    toast(say.watchOffer, { icon: 'bell', duration: 12_000, action: { label: say.watchWord, onClick: () => void turn(true) } })
  }, [on, incidentId, turn])

  // the phone's settings can change while the app sleeps: the bell says what is true
  useEffect(() => {
    if (!on) return
    const look = () => { if (!document.hidden) void TruppWatch.allow().then(({ alarm }) => setLimit(limitOf(alarm)), () => undefined) }
    look()
    document.addEventListener('visibilitychange', look)
    return () => document.removeEventListener('visibilitychange', look)
  }, [on])

  const picture = useMemo(() => {
    // whole steps: the measured difference moves a little with every answer of the station
    const ahead = Math.round((serverClockOffsetMs() ?? 0) / 5000) * 5000
    return JSON.stringify(on && active ? truppPicture(trupps, { incident, startedAt, intervalMin, graceSec, ahead }) : NOTHING)
  }, [on, active, trupps, incident, startedAt, intervalMin, graceSec])
  useEffect(() => { if (offered) send(JSON.parse(picture) as Picture) }, [offered, picture])
  useEffect(() => offered ? end : undefined, [offered])

  return useMemo(() => offered ? { on, limit: on ? limit : null, turn, offer } : undefined, [offered, on, limit, turn, offer])
}
export type TruppWatchSwitch = NonNullable<ReturnType<typeof useTruppWatch>>

/** The alarm's «Öffnen» or a tap on the clock. The phone knows the Trupp, this device's choice names
 *  its Einsatz. The phone keeps a tap that started the app until `ready`. */
export function useTruppWatchOpened(ready: boolean, onOpen: (incidentId: string, truppId: string) => void) {
  const { open } = useSteadyFns({ open: onOpen })
  useEffect(() => {
    if (!ready || !has('TruppWatch')) return
    const listener = TruppWatch.addListener('open', ({ trupp }) => {
      const incident = readKey()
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
      send({ ...NOTHING, lost: { title: say.watchLostTitle, text: say.watchLostText } })
    }
    window.addEventListener(SESSION_REFUSED_EVENT, lost)
    return () => window.removeEventListener(SESSION_REFUSED_EVENT, lost)
  }, [])
}
