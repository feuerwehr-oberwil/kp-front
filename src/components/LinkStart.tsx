// The first thing a person sees who opened the QR of an Einsatz: what the job is, in three sentences,
// and one button. Shown by LinkHandover until this phone has taken over.
import { useId, useRef, type ReactNode } from 'react'
import { appConfig } from '../config/appConfig'
import { fmtClock, isAtemschutzTrupp } from '../lib/atemschutz'
import { BoardNow } from '../lib/boardClock'
import { cx } from '../lib/cx'
import { isDemoMode } from '../lib/deploymentConfig'
import { fillTemplate } from '../lib/format'
import { dueCalls, type GuideRules } from '../lib/linkGuide'
import { Overlay } from '../lib/overlays'
import { truppInside } from '../lib/truppPhase'
import type { Trupp } from '../types'
import { Button } from './Button'
import s from './Atemschutz.module.css'

/** Covers the board and its strip. No way out but the button, and the button always leads to the
 *  board: what the server answers is said there (LinkHandover). */
export function LinkStart({ place, trupps, rules, warning, onStart }: {
  /** the Einsatz in one line, so a wrong QR shows at once */
  place: string
  trupps: readonly Trupp[]; rules: GuideRules
  /** the board's loud line (not synchronised, clock wrong): this page covers the head that says it */
  warning?: ReactNode
  onStart: () => void
}) {
  const g = appConfig.copy.atemschutz.guide
  const tone = useId()
  const title = useRef<HTMLHeadingElement>(null)
  const kanals = new Set(trupps.filter((t) => isAtemschutzTrupp(t) && truppInside(t)).map((t) => t.funkkanal))
  const [kanal] = kanals.size === 1 ? kanals : []
  const steps = [
    [fillTemplate(g.step1, { n: rules.intervalMin }), kanal != null ? fillTemplate(g.step1Kanal, { n: kanal }) : null],
    [g.step2, g.step2Sub],
    [g.step3, g.step3Sub],
  ]
  return (
    <Overlay open onClose={() => {}} dismissEscape={false} className={s.start} ariaLabel={g.startTitle} initialFocus={title}>
      <div className={s.startBody}>
        <p className={s.startPlace}>{place}</p>
        <h2 ref={title} tabIndex={-1}>{g.startTitle}</h2>
        <ol>
          {steps.map(([what, more], i) => (
            <li key={i}><span className={s.startNo} aria-hidden>{i + 1}</span><div><b>{what}</b>{more && <small>{more}</small>}</div></li>
          ))}
        </ol>
      </div>
      <div className={s.startFoot}>
        {warning && <div className={s.startSync} role="status">{warning}</div>}
        <BoardNow>{(now) => <LiveCard trupps={trupps} now={now} rules={rules} />}</BoardNow>
        <Button variant="primary" size="lg" block onClick={onStart} aria-label={appConfig.copy.atemschutz.handoverConfirm} aria-describedby={tone}>
          <span className={s.startGo}>{appConfig.copy.atemschutz.handoverConfirm}{!isDemoMode() && <small id={tone}>{g.startTone}</small>}</span>
        </Button>
      </div>
    </Overlay>
  )
}

/** How many are inside and who is next, running: the start page hides the board, never an alarm. */
function LiveCard({ trupps, now, rules }: { trupps: readonly Trupp[]; now: number; rules: GuideRules }) {
  const az = appConfig.copy.atemschutz
  const g = az.guide
  const calls = dueCalls(trupps, now, rules)
  const next = calls.find((c) => c.alarm.reason === 'pressure') ?? calls[0]
  const late = next?.alarm.sev ?? 0
  return (
    <div className={cx(s.startLive, late === 2 && s.startCrit, late === 1 && s.startWarn)}>
      <div>
        <b>{!next ? g.insideNone : calls.length === 1 ? g.insideOne : fillTemplate(g.inside, { n: calls.length })}</b>
        {next && <span>{next.alarm.reason === 'pressure' ? `${next.t.name} · ${az.clockAlarmPressure}` : fillTemplate(late === 2 ? g.liveOverdue : late ? g.liveDue : g.liveNext, { name: next.t.name })}</span>}
      </div>
      {next && !late && <strong>{fillTemplate(g.liveIn, { t: fmtClock(next.inSec) })}</strong>}
    </div>
  )
}
