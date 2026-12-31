// The one band under the Trupp's head on the link phone: what to do NOW. Mounted by AtemschutzView
// inside the page (TruppCard · pageGuide), on the board's ticks.
import { appConfig } from '../config/appConfig'
import { fmtClock } from '../lib/atemschutz'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { dueCalls, freshContact, type GuideRules } from '../lib/linkGuide'
import type { Trupp } from '../types'
import { Button } from './Button'
import { fmtTime } from './truppCardText'
import s from './Atemschutz.module.css'

/** The Trupp this hand confirmed last, and when (serverNow ms). */
export interface ContactAck { id: string; at: number }

/** Call this Trupp / it is overdue and what to do without an answer / its Kontakt is saved / who is
 *  next. Where ANOTHER Trupp is due the band is the way to it (`onGo`): the page never changes by
 *  itself for an amber Trupp. Says nothing over an Alarmdruck, which has its own words. */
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
  const receipt = saved && <b role="status"><Icon id="check" />{fillTemplate(g.saved, { time: fmtTime(saved) })}</b>
  const next = calls[0]
  if (next && next.t.id !== t.id && next.inSec <= 0) {
    return (
      <>
        {receipt && <div className={cx(s.guide, s.guideOk)}>{receipt}</div>}
        <div className={cx(s.guide, s.guideGo, next.alarm.sev === 2 ? s.guideCrit : s.guideWarn)}>
          <b role="status">{fillTemplate(g.otherDue, { name: next.t.name })}</b>
          <Button onClick={() => onGo(next.t.id)}>{g.otherDueGo}</Button>
        </div>
      </>
    )
  }
  if (!next) return null
  const when = fillTemplate(next.t.id === t.id ? g.nextSelf : g.next, { name: next.t.name, t: fmtClock(next.inSec) })
  return receipt
    ? <div className={cx(s.guide, s.guideOk)}>{receipt}<p>{when}</p></div>
    : <p className={s.guideNext}>{when}</p>
}
