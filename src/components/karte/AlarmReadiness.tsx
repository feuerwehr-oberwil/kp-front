// «Alarm auf diesem Gerät» (3am sweep §1, 23.10.2026): the readiness line at the top of «Auf
// diesem Gerät» and under Einstellungen › Gerät (one line that opens, sweep 28.10.2026), and the
// Karte home's nudge card. The rules —
// which row is red, which fix it offers, when the card may show — are lib/alarmReadiness; this
// file gathers the facts (display mode, Notification.permission, the device record, the login's
// expiry and role) and wires the fixes: «Erlauben» = the permission ask + the push registration,
// «Erneuern» = re-register, «Installieren» = the InstallGuide, «Testalarm senden» = one push to
// this browser ten seconds later, so the phone can be locked first (owner, 24.12.2026), «Mitteilungen ausschalten» = push off (undo toast; reversible in the rows).
// The 3am rule: nothing modal by itself, no OS dialog without a tap.
//
// Beside them, the Karte head's sign «Alarmabruf aktiv» (owner pick UX journeys B3·6, 25.11.2026 –
// `AlarmReadyPill`): green while the last alarm poll answered less than 60 s ago, red
// «Alarmabruf unterbrochen» when it fails (lib/alarmPollHealth), amber «Mitteilungen fehlen» in a
// browser whose push is known to be missing (`useAlarmReadiness · noPush`); a phone shows the dot alone.
// A tap shows the connection and the rows above («Mitteilungen») in a popover.

import { useState, type ComponentType, type ComponentProps } from 'react'
import { useNativePlanPill } from '../../lib/useNativePlanPill'
import { useSetupPending } from '../../lib/openOfflineScreen'
import { isNativeApp } from '../../lib/nativePlatform'
import { appConfig } from '../../config/appConfig'
import { cx } from '../../lib/cx'
import { fillTemplate, formatTime } from '../../lib/format'
import { fmtDay } from '../../lib/buildingCard'
import { Icon } from '../../lib/icons'
import { isStandalone } from '../../lib/installPrompt'
import { fixLabel, readinessReason, useAlarmFixes } from './useAlarmFixes'
import { useAlarmReadiness, useRecordAlarmCheck } from './useAlarmReadiness'
import {
  LATER_DAYS, alarmReady, nudgeDue, patchReadinessStore, readinessSummary,
  type ReadinessFix, type ReadinessRow, type ReadinessState,
} from '../../lib/alarmReadiness'
import { readinessTone, useAlarmPollHealth } from '../../lib/alarmPollHealth'
import { BAR_POP_OFFSET, Popover } from '../../lib/overlays'
import { Button, IconButton } from '../Button'
import { ListCard, ListRow } from '../ListRow'
import s from './Karte.module.css'
import { nudgeHeight } from '../../lib/publishHeight'

const DAY = 24 * 3600 * 1000
/** One readiness row: dot · name · what is the matter · its fix (where it has a button). `role`
 *  names the account on the «Konto» row. */
function Row({ row, role, onFix }: { row: ReadinessRow; role: string | null; onFix: (fix: ReadinessFix) => void }) {
  const A = appConfig.copy.karte.device.alarm
  const sub = readinessReason(row, role)
  const fix = isNativeApp() && row.fix === 'system' ? 'notificationSettings' : row.fix
  const label = fixLabel(fix, A)
  return (
    <ListRow data-alarm-row={row.key} data-state={row.state}
      lead={<span className={cx(s.alarmDot, row.state === 'warn' && s.alarmWarn, row.state === 'red' && s.alarmRed)} aria-hidden />}
      title={A[row.key]} sub={<>{sub}<span className="sr-only"> · {A.state[row.state]}</span></>}
      end={label && <Button variant={row.state === 'red' ? 'primary' : 'secondary'} onClick={() => onFix(fix)}>{label}</Button>} />
  )
}

/** «Alarm auf diesem Gerät» as ONE line that opens — at the top of «Auf diesem Gerät» and under
 *  Einstellungen › Gerät (owner's pick 17A, sweep 28.10.2026: «drop the title, since the card is
 *  already its own title»). Closed: «✓ Mitteilungen eingerichtet · Test gesendet am …» with the Testalarm on it, the
 *  one button anyone presses here. A row that is not green always stands open under it, fix and
 *  all (amber reads «Mitteilungen eingerichtet · 1 Hinweis», red «Mitteilungen fehlen»); ⌄ opens the
 *  green rows and the opt-out. Nothing for a link session (no login, no push). Seeing the rows
 *  green counts as a check (the nudge card's 90-day clock). */
export function AlarmReadinessRows({ className, nativeSheet = false, initiallyOpen = false }: { className?: string; nativeSheet?: boolean; initiallyOpen?: boolean }) {
  const A = appConfig.copy.karte.device.alarm
  const { rows, store, available, refresh, linkSession, role } = useAlarmReadiness()
  const { run, test, testing, optOut, optIn, guideEl } = useAlarmFixes(refresh)
  const [open, setOpen] = useState(initiallyOpen)
  useRecordAlarmCheck(alarmReady(rows) && available === true && !store.optedOut, store.lastCheck)
  if (linkSession) return null
  if (isNativeApp() && available === false) return (
    <ListCard className={className}>
      <ListRow data-alarm-summary="warn" lead={<span className={cx(s.alarmDot, s.alarmWarn)} aria-hidden />}
        title={A.nativeUnavailable} />
    </ListCard>
  )
  // A failed server check leaves the setup unknown. Only a reply can confirm or rule it out.
  const s0 = available ? summary(rows, store.lastTest) : { state: 'warn' as const, sub: available == null ? A.unchecked : A.unavailable }
  const label = available == null ? A.title : s0.state === 'red' || !available ? A.notReady : A.ready
  const toggle = (
    <IconButton label={open ? A.hideAll : A.showAll} aria-expanded={open} onClick={() => setOpen((v) => !v)} data-alarm-toggle="">
      <Icon id="chevron-down" className="chev" />
    </IconButton>
  )
  const head = store.optedOut ? (
    <ListRow className={s.alarmSum} lead={<Icon id="bell-off" />} title={A.optedOut} sub={A.optedOutSub} data-alarm-summary="off"
      end={<span className={s.alarmSumEnd}><Button variant="primary" onClick={() => void optIn()}>{A.optIn}</Button>{toggle}</span>} />
  ) : (
    <ListRow className={s.alarmSum} data-alarm-summary={s0.state}
      lead={s0.state === 'ok' ? <Icon id="check" className={s.alarmOk} /> : <span className={cx(s.alarmDot, s0.state === 'warn' ? s.alarmWarn : s.alarmRed)} aria-hidden />}
      title={<span className={cx(s0.state === 'red' && s.alarmHeadRed)}>{label}</span>}
      sub={s0.sub}
      end={<span className={s.alarmSumEnd}>
        {available && <Button disabled={testing} onClick={() => void test()} aria-label={A.test} data-alarm-test="">{A.testShort}</Button>}
        {toggle}
      </span>} />
  )
  // closed: only what needs a look; open: every row, and the opt-out where push is still on
  const shown = open ? rows : rows.filter((r) => r.state !== 'ok')
  return (
    <div className={cx(s.alarmRows, nativeSheet && s.sheetAlarmRows, className)} data-alarm-rows="">
      <ListCard>
        {head}
        {shown.map((r) => <Row key={r.key} row={r} role={role} onFix={(f) => void run(f)} />)}
        {open && !store.optedOut && (
          <ListRow lead={<Icon id="bell-off" />} title={A.optOut} sub={A.optOutSub} chevron={false} onClick={optOut} data-alarm-optout="" />
        )}
      </ListCard>
      {guideEl}
    </div>
  )
}

/** The closed line's state and words (lib/alarmReadiness · readinessSummary), each with when
 *  the provider last accepted a test. */
function summary(rows: readonly ReadinessRow[], lastTest: number | null): { state: ReadinessState; sub: string } {
  const A = appConfig.copy.karte.device.alarm
  const d = lastTest != null ? fmtDay(new Date(lastTest).toISOString()) : null
  // the hint line is longer, so its date drops the year («Test gesendet 20.10.»)
  const dm = d ? d.slice(0, 6) : null
  const { state, count } = readinessSummary(rows)
  const n = { n: String(count) }
  if (state === 'red') return { state, sub: count === 1 ? A.missingOne : fillTemplate(A.missingMany, n) }
  if (state === 'warn') {
    const hints = count === 1 ? A.hintOne : fillTemplate(A.hintMany, n)
    return { state, sub: `${hints} · ${dm ? fillTemplate(A.testedShort, { d: dm }) : A.neverShort}` }
  }
  return { state, sub: d ? fillTemplate(A.testedOn, { d }) : A.testNever }
}

/** The Karte home's card (owner's pick, round 1): only in the installed app, only when a row is
 *  red or nothing was checked for 90 days, never inside an Einsatz. The first red row with its fix, or — all green — the
 *  Testalarm; «Später» hides it 30 days, «Mitteilungen ausschalten» for good (push off).
 *  Collapses to nothing when there is nothing to say — not to a line. */
export function AlarmNudgeCard({ inIncident, phone }: { inIncident: boolean; phone: boolean }) {
  const A = appConfig.copy.karte.device.alarm
  const { now, rows, store, available, refresh, linkSession, role } = useAlarmReadiness()
  const { run, test, testing, optOut, guideEl } = useAlarmFixes(refresh)
  if (available == null || !nudgeDue(rows, { now, standalone: isStandalone(), inIncident, linkSession, pushUnavailable: !available, store })) return guideEl
  const red = rows.find((r) => r.state === 'red') ?? null
  const head = red ? A.nudgeRed : store.lastCheck == null ? A.nudgeCheck : A.nudgeCheckOld
  return (
    <>
      <section ref={nudgeHeight} className={cx(s.alarmCard, phone && s.alarmCardPhone)} aria-label={A.title} data-alarm-nudge={red ? 'red' : 'check'}>
        <div className={s.alarmEyebrow}>{A.title}</div>
        <h2 className={cx(s.alarmHead, red && s.alarmHeadRed)}>{head}</h2>
        {red ? (
          <ListCard><Row row={red} role={role} onFix={(f) => void run(f)} /></ListCard>
        ) : (
          <Button icon={<Icon id="bell" />} disabled={testing} onClick={() => void test()} data-alarm-test="">{A.test}</Button>
        )}
        <div className={s.alarmActs}>
          <Button variant="quiet" onClick={() => patchReadinessStore({ laterUntil: Date.now() + LATER_DAYS * DAY })} data-alarm-later="">{A.later}</Button>
          <Button variant="quiet" onClick={optOut} data-alarm-optout="">{A.optOut}</Button>
        </div>
      </section>
      {guideEl}
    </>
  )
}

const loadSetupCard = () => import('./DeviceSetupCard')
const NoCard: ComponentType<{ phone: boolean }> = () => null

/** The one card under the Karte home's bar: on the native app's first start the setup
 *  (DeviceSetupCard), after it the alarm's nudge. */
export function HomeNudgeCard({ inIncident, phone }: { inIncident: boolean; phone: boolean }) {
  const setup = useSetupPending()
  const [SetupCard, setSetupCard] = useState<ComponentType<{ phone: boolean }>>(() => NoCard)
  useNativePlanPill(setup, loadSetupCard, setSetupCard)
  return setup && !inIncident ? <SetupCard phone={phone} /> : <AlarmNudgeCard inIncident={inIncident} phone={phone} />
}

const loadPlanPill = () => import('./NativePlanPill')

/** The Karte head's readiness sign (owner pick UX journeys B3·6, 25.11.2026): a quiet pill after
 *  the weather – green «Alarmabruf aktiv» while the last alarm poll is under 60 s old, red
 *  «Alarmabruf unterbrochen» once it fails (lib/alarmPollHealth), amber «Mitteilungen fehlen» while
 *  the poll works but this browser gets no push. `phone`: the dot
 *  alone, the bar has no room for the words. Nothing before the first poll has answered. A tap
 *  opens the details: the connection, then «Alarm auf diesem Gerät» (the Mitteilungen). */
export function AlarmReadyPill({ phone }: { phone: boolean }) {
  const [Pill, setPill] = useState<ComponentType<{ phone: boolean }>>(() => ReadinessPill)
  useNativePlanPill(isNativeApp(), loadPlanPill, setPill)
  return <Pill phone={phone} />
}

// Native renders this fallback while its offline chunk loads. Unknown coverage stays amber.
function ReadinessPill({ phone }: { phone: boolean }) {
  const device = isNativeApp() ? null : undefined
  const A = appConfig.copy.karte.device.alarm
  const { state, okAt } = useAlarmPollHealth()
  const { noPush } = useAlarmReadiness(okAt)
  if (state == null) return null
  const ready = state === 'ready'
  const tone = readinessTone(state, device, noPush)
  const word = !ready ? A.pillDown : device === null ? appConfig.copy.karte.offlineScreen.pending
    : tone === 'warn' ? A.notReady : A.pillReady
  const at = (t: number) => formatTime(new Date(t), true)
  // down: no answer since the last good one – or none at all since this page started
  const sub = okAt == null ? A.connectionNever
    : fillTemplate(ready ? A.connectionOk : A.connectionDown, { t: at(okAt) })
  const trigger = <ReadinessTrigger phone={phone} tone={tone} word={word} />
  const alarms = <>
      <ListCard>
        <ListRow data-alarm-row="connection" data-state={ready ? 'ok' : 'red'}
          lead={<span className={cx(s.alarmDot, !ready && s.alarmRed)} aria-hidden />}
          title={A.connection} sub={<>{sub}<span className="sr-only"> · {A.state[ready ? 'ok' : 'red']}</span></>} />
      </ListCard>
      <AlarmReadinessRows />
  </>
  return <Popover popupClassName={s.readyPop} ariaLabel={A.pillDetails} side="bottom" align="end"
    sideOffset={BAR_POP_OFFSET} trigger={trigger}>{alarms}</Popover>
}

/** Forward the popover's ref and event handlers to the same button the sheet uses. */
export function ReadinessTrigger({ phone, tone, word, ...props }: ComponentProps<'button'> & {
  phone: boolean; tone: ReturnType<typeof readinessTone>; word: string
}) {
  return <button type="button" className={cx(s.readyPill, tone === 'down' && s.readyDown, tone === 'warn' && s.readyWarn, phone && s.readyDot)}
    title={word} aria-label={word} data-alarm-ready={tone} {...props}>
    <span className={s.readyLamp} aria-hidden />{!phone && word}
  </button>
}
