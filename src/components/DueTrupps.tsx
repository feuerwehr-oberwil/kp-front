import { useContext, useEffect, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { askContactEcho } from '../lib/askContactEcho'
import { deriveTruppLive, fmtClock, truppAlarm, type TruppAlarm } from '../lib/atemschutz'
import { useBoardNow } from '../lib/boardClock'
import { cx } from '../lib/cx'
import { atemschutzDoctrine } from '../lib/deploymentConfig'
import { OverdueTruppsContext } from '../lib/dueTrupps'
import { Icon } from '../lib/icons'
import { serverNow } from '../lib/serverClock'
import { truppInside } from '../lib/truppPhase'
import type { Trupp } from '../types'
import s from './DueTrupps.module.css'

/* The overdue Trupps above whatever covers the board or the message strip: a sheet's scrim dims
 * both, and a radio check must not wait until somebody has finished typing. Each row carries the
 * live clock and a «Kontakt» that confirms without leaving the sheet.
 *
 * The rows are a child of the sheet's own popup on purpose: outside it they would sit under the
 * scrim, their taps would be «outside presses» that close the sheet, and the focus trap would keep
 * the keyboard off them. `floating` hangs them over the frame's top edge; the frame gives the room
 * back through `--due-h` (13-incident.css · `.due-over`). Put them LAST in the popup, or the
 * sheet's initial focus lands on a «Kontakt» and Return books one. */

/** How long a row stays where it is after its «Kontakt»: the clock resets at once, and the row
 *  below would slide up under a finger that is about to tap again. */
const HOLD_MS = 4000

interface DueTruppRowsProps {
  /** the due Trupps, most urgent first – the first two are shown */
  due: readonly Trupp[]
  /** every Trupp, for the row that is held after its clock was reset */
  trupps: readonly Trupp[]
  alarmOf: (t: Trupp) => TruppAlarm
  colors: Readonly<Record<string, string>>
  /** false when the double-contact question was answered «OK» and nothing was written */
  onContact: (id: string) => Promise<boolean>
  /** hang over the frame's top edge instead of standing in its column */
  floating?: boolean
}

export function DueTruppRows({ due, trupps, alarmOf, colors, onContact, floating = false }: DueTruppRowsProps) {
  const [held, setHeld] = useState<{ ids: string[]; tapped: string[]; done: string[] } | null>(null)
  useEffect(() => {
    // not while the double-contact question stands: the hold counts from the answer
    if (!held || held.tapped.some((id) => !held.done.includes(id))) return
    const h = window.setTimeout(() => setHeld(null), HOLD_MS)
    return () => window.clearTimeout(h)
  }, [held])
  const shown = held
    ? held.ids.map((id) => trupps.find((t) => t.id === id)).filter((t): t is Trupp => !!t && truppInside(t))
    : due.slice(0, 2)
  if (!shown.length) return null
  const contact = (id: string) => {
    // off at once (a double tap lands in the same frame); «Bestätigt» only once it is written
    setHeld({ ids: shown.map((x) => x.id), tapped: [...(held?.tapped ?? []), id], done: held?.done ?? [] })
    void onContact(id).then((ok) => setHeld((h) => {
      if (!h || ok) return h && { ...h, done: [...h.done, id] }
      const tapped = h.tapped.filter((x) => x !== id)
      return tapped.length ? { ...h, tapped } : null
    }))
  }
  return (
    <div className={cx(s.rows, floating && 'due-over')} role="region" aria-label={appConfig.copy.atemschutz.pinnedLabel} data-swipe-ignore="">
      {shown.map((t) => (
        <DueRow key={t.id} t={t} alarm={alarmOf(t)} color={colors[t.id]} confirmed={!!held?.done.includes(t.id)} waiting={!!held?.tapped.includes(t.id)} onContact={contact} />
      ))}
    </div>
  )
}

/** The overdue Trupps over a sheet that is not the Trupp form («Neuer Eintrag», the symbol list).
 *  Renders nothing while nobody is overdue. */
export function OverdueAbove() {
  const o = useContext(OverdueTruppsContext)
  if (!o) return null
  const live = (t: Trupp) => deriveTruppLive(t, serverNow(), o.intervalMin, o.graceSec)
  const alarmOf = (t: Trupp) => truppAlarm(t, live(t), o.intervalMin, o.graceSec, atemschutzDoctrine())
  // the Notfall first, then the longest without contact – the Meldeleiste's order
  const rank = (t: Trupp) => (alarmOf(t).reason === 'notfall' ? Infinity : live(t).sinceContactSec ?? 0)
  const due = o.trupps.filter((t) => o.severities[t.id] === 2 && truppInside(t)).sort((a, b) => rank(b) - rank(a))
  return (
    <DueTruppRows floating due={due} trupps={o.trupps} alarmOf={alarmOf} colors={o.colors}
      onContact={async (id) => {
        const t = o.trupps.find((x) => x.id === id)
        const go = t ? askContactEcho(t) : false
        if (go !== true && !await go) return false
        o.recordContact(id)
        return true
      }} />
  )
}

/** One due Trupp: name, live clock and «Kontakt». Not a button as a whole – opening a card from
 *  here would close the sheet over a half-typed form. */
function DueRow({ t, alarm, color, confirmed, waiting, onContact }: {
  t: Trupp; alarm: TruppAlarm; color?: string
  /** confirmed a moment ago on this sheet – the button says so and takes no second tap */
  confirmed: boolean
  /** tapped: takes no second tap, also while the double-contact question stands */
  waiting: boolean
  onContact: (id: string) => void
}) {
  const az = appConfig.copy.atemschutz
  // Confirmed a moment ago, the row says only that. A Notfall and a pressure alarm are not answered
  // by a Kontakt and stay.
  const done = confirmed && alarm.reason !== 'pressure' && alarm.reason !== 'notfall'
  const word = done ? az.clockOk : alarm.reason === 'notfall' ? az.notfall.title : alarm.reason === 'pressure' ? az.clockAlarmPressure : alarm.sev >= 2 ? az.clockOverdue : az.clockWarn
  // «Überfällig» / «Kontakt fällig» are for a screen reader only: the row's red or amber and its
  // «Kontakt» say it. «Alarmdruck», «Notfall» and «Bestätigt» stay: colour can't say those.
  const tierOnly = !done && alarm.reason !== 'pressure' && alarm.reason !== 'notfall'
  return (
    <div className={cx(s.row, done ? s.done : alarm.sev >= 2 ? s.crit : s.warn)}>
      <span className={s.name}>
        {color && <span className={s.dot} style={{ color }} aria-hidden />}
        <span className={s.nameTxt}>{t.name}</span>
      </span>
      <span className={s.time}>
        <span className={s.clock}><ContactClock t={t} /></span>
        <span className={tierOnly ? 'sr-only' : s.state}>{word}</span>
      </span>
      <button type="button" className={cx(s.kontakt, confirmed && s.kontaktDone)} disabled={waiting}
        // the caret and a phone's keyboard stay in the field somebody is writing in
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onContact(t.id)} aria-label={`${confirmed ? az.contactDone : az.actContact}: ${t.name}`}>
        <Icon id={confirmed ? 'check' : 'radio'} /><span>{confirmed ? az.contactDone : az.actContact}</span>
      </button>
    </div>
  )
}

/** the clock alone ticks */
function ContactClock({ t }: { t: Trupp }) {
  // the seconds without contact do not read the interval, so none is needed here
  const at = (now: number) => fmtClock(deriveTruppLive(t, now, 0, 0).sinceContactSec)
  return at(useBoardNow(at))
}
