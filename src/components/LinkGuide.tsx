// The one band under the Trupp's head on the link phone: what to do NOW. Mounted by AtemschutzView
// inside the page (TruppCard · pageGuide), on the board's ticks.
import { appConfig } from '../config/appConfig'
import { fmtClock } from '../lib/atemschutz'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { dueCalls, freshContact, type ContactAck, type GuideRules } from '../lib/linkGuide'
import type { Trupp } from '../types'
import { Button } from './Button'
import { fmtTime } from './truppCardText'
import s from './Atemschutz.module.css'

/** Call this Trupp / it is overdue and what to do without an answer / its Kontakt is saved / who is
 *  next. Where ANOTHER Trupp is due or at its Alarmdruck the band is the way to it (`onGo`), a red one
 *  before an amber one. Says nothing over this Trupp's own Alarmdruck, which has its own words. */
export function LinkGuide({ t, trupps, now, rules, ack, onGo }: {
  t: Trupp; trupps: readonly Trupp[]; now: number; rules: GuideRules
  ack: ContactAck | null
  onGo: (id: string) => void
}) {
  const g = appConfig.copy.atemschutz.guide
  const calls = dueCalls(trupps, now, rules)
  const own = calls.find((c) => c.t.id === t.id)
  if (own?.alarm.reason === 'pressure') return null
  if (own?.alarm.sev === 2) {
    return (
      <div className={cx(s.guide, s.guideCrit)}>
        <b role="status">{g.overdueTitle}</b>
        <p>{g.noAnswer} {g.noAnswerSteps.map((step, i) => (
          <span key={step} className={s.guideStep}><strong>{i + 1}</strong> {step}{i < g.noAnswerSteps.length - 1 && ' '}</span>
        ))}</p>
      </div>
    )
  }
  if (own?.alarm.sev === 1) {
    return <div className={cx(s.guide, s.guideWarn)}><b role="status">{g.dueTitle}</b><p>{g.dueText}</p></div>
  }
  const saved = freshContact(t, ack, now)
  const receipt = saved && <><Icon id="check" />{fillTemplate(g.saved, { time: fmtTime(saved) })}</>
  const next = calls[0]
  const other = calls.filter((c) => c.t.id !== t.id && (c.inSec <= 0 || c.alarm.reason === 'pressure')).sort((a, b) => b.alarm.sev - a.alarm.sev)[0]
  if (other) {
    return (
      // the receipt in the same band: a second one would push «Zeigen» under the tiles on a short phone
      <div className={cx(s.guide, s.guideGo, other.alarm.sev === 2 ? s.guideCrit : s.guideWarn)}>
        <div role="status">{receipt && <small>{receipt}</small>}<b>{other.alarm.reason === 'pressure'
          ? `${other.t.name} · ${appConfig.copy.atemschutz.clockAlarmPressure}` : fillTemplate(g.otherDue, { name: other.t.name })}</b></div>
        <Button onClick={() => onGo(other.t.id)}>{g.otherDueGo}</Button>
      </div>
    )
  }
  if (!next) return null
  const when = fillTemplate(next.t.id === t.id ? g.nextSelf : g.next, { name: next.t.name, t: fmtClock(next.inSec) })
  return receipt
    ? <div className={cx(s.guide, s.guideOk)}><b role="status">{receipt}</b><p>{when}</p></div>
    : <p className={s.guideNext}>{when}</p>
}
