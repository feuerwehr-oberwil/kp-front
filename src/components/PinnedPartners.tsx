import { useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { dueClock, fillTemplate, wallInstant } from '../lib/format'
import { Icon } from '../lib/icons'
import { Sheet } from '../lib/overlays'
import { orgKey, type partnersOnTheWay, type PartnerTimes } from '../lib/partnerOrgs'
import { serverNow, serverNowIso } from '../lib/serverClock'
import type { PartnerContact } from '../lib/workspace'
import { rowClock, rowDay } from '../lib/verlauf'
import { dayRange } from '../lib/zeitplanFormat'
import { Button } from './Button'
import { WheelPopover } from './WheelPicker'

const DAY_MS = 86_400_000

/** One CALL of an organisation: when another device calls it again, the sheet and the wheel opened for
 *  the call before close, or a time meant for that one would land on the new one. */
const callKey = (p: PartnerContact) => `${orgKey(p.org)}|${p.call ?? ''}`

/**
 * The called partner organisations at the end of the Verlauf's «Pendenzen» (Journal): one row each,
 * «Vor Ort» as its one tap, and on the words a sheet for a reported arrival, a wrong time and
 * «Abbestellt». It writes the Rapport's own times; a row leaves with «Vor Ort» or «Abbestellt», never
 * because its reported arrival has passed. Without `onTimes` the rows only inform.
 */
export function PinnedPartners({ partners, now, onTimes }: {
  partners: ReturnType<typeof partnersOnTheWay>
  now: number
  onTimes?: (org: string, over: PartnerTimes) => void
}) {
  const P = appConfig.copy.preflight
  const [openCall, setOpenCall] = useState<string | null>(null)
  const [wheel, setWheel] = useState<{ time: 'calledAt' | 'expectedAt'; anchor: DOMRect } | null>(null)
  const wheelBtn = useRef<HTMLButtonElement | null>(null)
  const openWheel = (time: 'calledAt' | 'expectedAt', btn: HTMLButtonElement) => {
    wheelBtn.current = btn
    setWheel({ time, anchor: btn.getBoundingClientRect() })
  }
  const row = partners.find((p) => callKey(p) === openCall)
  return (
    <>
      {partners.map((p) => {
        const day = rowDay(p.calledAt, now)
        return (
          <div key={orgKey(p.org)} className="jr-pinned-row jr-partner">
            <span className="jr-when">{rowClock(p.calledAt)}{day && <small>{day}</small>}</span>
            <span className="jr-pin-tick"><Icon id="hourglass" /></span>
            <div className="jr-pinned-body">
              {onTimes
                ? <button type="button" className="jr-pinned-text" onClick={() => { setWheel(null); setOpenCall(callKey(p)) }}>{p.org}</button>
                : <span className="jr-pinned-text">{p.org}</span>}
              <span className="jr-partner-state">
                {P.partnerTimes.calledAt} · {p.expectedAt ? fillTemplate(P.partnerReported, { t: dueClock(p.expectedAt) }) : P.partnerNoReport}
              </span>
            </div>
            {onTimes && (
              <Button className="jr-partner-there" icon={<Icon id="pin" />} aria-label={`${p.org}: ${P.partnerTimes.onSiteAt}`}
                onClick={() => onTimes(p.org, { onSiteAt: serverNowIso() })}>
                {P.partnerTimes.onSiteAt}
              </Button>
            )}
          </div>
        )
      })}
      {row && onTimes && (
        <Sheet open onClose={() => setOpenCall(null)} fit sheetClassName="jr-detail" title={row.org}>
          <p className="jr-detail-meta">
            {P.partnerTimes.calledAt} {dueClock(row.calledAt)} · {row.expectedAt
              ? `${P.partnerTimes.expectedAt} ${dueClock(row.expectedAt)}${row.reportedAt ? ` (${fillTemplate(P.partnerAsOf, { t: dueClock(row.reportedAt) })})` : ''}`
              : P.partnerNoReport}
          </p>
          <div className="jr-detail-acts">
            <Button block variant="primary" icon={<Icon id="pin" />}
              onClick={() => { setOpenCall(null); onTimes(row.org, { onSiteAt: serverNowIso() }) }}>{P.partnerThereNow}</Button>
            <Button block icon={<Icon id="entry" />} onClick={(e) => openWheel('expectedAt', e.currentTarget)}>{P.partnerReport}</Button>
            <Button block icon={<Icon id="clock" />} onClick={(e) => openWheel('calledAt', e.currentTarget)}>{appConfig.copy.journal.editTime}</Button>
            <Button block icon={<Icon id="close" />}
              onClick={() => { setOpenCall(null); onTimes(row.org, { calledOffAt: serverNowIso() }) }}>{P.partnerTimes.calledOffAt}</Button>
          </div>
        </Sheet>
      )}
      {row && onTimes && wheel && (
        <WheelPopover
          anchor={wheel.anchor} returnFocus={wheelBtn} noNow
          title={wheel.time === 'calledAt' ? P.partnerCalledAt : P.partnerTimes.expectedAt}
          initial={new Date(row[wheel.time] ?? serverNow())}
          // a call lies behind, a reported arrival can be after midnight
          days={wheel.time === 'calledAt'
            ? dayRange(new Date(Date.parse(row.calledAt) - DAY_MS), new Date(serverNow()))
            : dayRange(new Date(serverNow()), new Date(serverNow() + DAY_MS))}
          note={(v) => {
            const at = wallInstant(v)
            if (!at) return { text: appConfig.copy.wheel.skippedTime, blocks: true }
            return wheel.time === 'calledAt' && at.getTime() > serverNow()
              ? { text: appConfig.copy.journal.editTimeFuture, blocks: true } : null
          }}
          onClose={() => setWheel(null)}
          onCommit={(v) => {
            const at = wallInstant(v)?.toISOString()
            setWheel(null)
            if (at) onTimes(row.org, wheel.time === 'calledAt' ? { calledAt: at } : { expectedAt: at, reportedAt: serverNowIso() })
          }}
        />
      )}
    </>
  )
}
