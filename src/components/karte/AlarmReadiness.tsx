// «Alarm auf diesem Gerät»: the readiness line on the page
// «Dieses Gerät» (one line that opens), and the
// Karte home's nudge card. The rules —
// which row is red, which fix it offers, when the card may show — are lib/alarmReadiness; this
// file gathers the facts (display mode, Notification.permission, the device record, the login's
// expiry and role) and wires the fixes: «Erlauben» = the permission ask + the push registration,
// «Erneuern» = re-register, «Installieren» = the InstallGuide, «Testalarm senden» = one push to
// this browser ten seconds later, so the phone can be locked first (owner, 24.12.2026), «Mitteilungen ausschalten» = push off (undo toast; reversible in the rows).
// The 3am rule: nothing modal by itself, no OS dialog without a tap.
//
// Beside them, the Karte head's sign (`AlarmReadyPill`): only there when something is the matter.

import { useState, type ComponentType } from 'react'
import { useNativePlanPill } from '../../lib/useNativePlanPill'
import { useSetupPending } from '../../lib/openOfflineScreen'
import { isIosApp, isNativeApp } from '../../lib/nativePlatform'
import { appConfig } from '../../config/appConfig'
import { cx } from '../../lib/cx'
import { fillTemplate } from '../../lib/format'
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
import { Button, IconButton } from '../Button'
import { ListCard, ListRow } from '../ListRow'
import { DeviceSign, RowIcon } from './DevicePage'
import s from './Karte.module.css'
import { nudgeHeight } from '../../lib/publishHeight'

const DAY = 24 * 3600 * 1000
/** One readiness row: dot · name · what is the matter · its fix (where it has a button). `role`
 *  names the account on the «Konto» row. On «Dieses Gerät» the answer card holds the primary
 *  button, so the fix here is a `quiet` second way to it. */
function Row({ row, role, quiet, onFix }: { row: ReadinessRow; role: string | null; quiet?: boolean; onFix: (fix: ReadinessFix) => void }) {
  const A = appConfig.copy.karte.device.alarm
  const sub = readinessReason(row, role)
  const fix = isNativeApp() && row.fix === 'system' ? 'notificationSettings' : row.fix
  const label = fixLabel(fix, A)
  return (
    <ListRow data-alarm-row={row.key} data-state={row.state}
      lead={<span className={cx(s.alarmDot, row.state === 'warn' && s.alarmWarn, row.state === 'red' && s.alarmRed)} aria-hidden />}
      title={A[row.key]} sub={<>{sub}<span className="sr-only"> · {A.state[row.state]}</span></>}
      end={label && <Button variant={row.state === 'red' && !quiet ? 'primary' : 'secondary'} onClick={() => onFix(fix)}>{label}</Button>} />
  )
}

/** «Alarm auf diesem Gerät» as ONE line that opens, on the page «Dieses Gerät». Closed: «Mitteilungen ·
 *  Test gesendet 20.10.» with the Testalarm on it, the one button anyone presses here. A
 *  row that is not green always stands open under it, fix and all; ⌄ opens the green rows and the
 *  opt-out. Nothing for a link session (no login, no push). Seeing the rows green counts as a check
 *  (the nudge card's 90-day clock). */
export function AlarmReadinessRows() {
  const A = appConfig.copy.karte.device.alarm
  const { rows, store, available, refresh, linkSession, role } = useAlarmReadiness()
  const { run, test, testing, optOut, optIn, guideEl } = useAlarmFixes(refresh)
  const [open, setOpen] = useState(false)
  useRecordAlarmCheck(alarmReady(rows) && available === true && !store.optedOut, store.lastCheck)
  if (linkSession) return null
  if (isNativeApp() && available === false) return (
    <ListCard>
      <ListRow data-alarm-summary="warn" lead={<RowIcon id="bell" />} {...(isIosApp() ? { title: A.iosUnavailable, sub: A.iosUnavailableSub } : { title: A.nativeUnavailable })} />
    </ListCard>
  )
  // A failed server check leaves the setup unknown. Only a reply can confirm or rule it out.
  const s0 = available ? summary(rows, store.lastTest) : { state: 'warn' as const, sub: available == null ? A.unchecked : A.unavailable }
  const label = available == null ? A.title : available && s0.state === 'red' ? A.notReady : A.name
  const toggle = (
    <IconButton label={open ? A.hideAll : A.showAll} aria-expanded={open} onClick={() => setOpen((v) => !v)} data-alarm-toggle="">
      <Icon id="chevron-down" className="chev" />
    </IconButton>
  )
  const head = store.optedOut ? (
    <ListRow className={s.alarmSum} lead={<RowIcon id="bell-off" />} title={A.optedOut} sub={A.optedOutSub} data-alarm-summary="off"
      end={<span className={s.alarmSumEnd}><Button onClick={() => void optIn()}>{A.optIn}</Button>{toggle}</span>} />
  ) : (
    <ListRow className={s.alarmSum} data-alarm-summary={s0.state}
      lead={<RowIcon id="bell" />}
      title={<span className={cx(s0.state === 'red' && s.alarmHeadRed)}>{label}</span>}
      sub={s0.sub}
      end={<span className={s.alarmSumEnd}>
        {available && <Button disabled={testing} onClick={() => void test()} aria-label={A.test} data-alarm-test="">{A.testShort}</Button>}
        {toggle}
      </span>} />
  )
  // closed: only what needs a look, and nothing where the station has no push (no fix helps there);
  // open: every row, and the opt-out where push is still on
  const shown = open ? rows : available === false ? [] : rows.filter((r) => r.state !== 'ok')
  return (
    <div className={s.alarmRows} data-alarm-rows="">
      <ListCard>
        {head}
        {shown.map((r) => <Row key={r.key} row={r} role={role} quiet onFix={(f) => void run(f)} />)}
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
  // the button beside it leaves little room, so the date drops the year («Test gesendet 20.10.»)
  const dm = d ? d.slice(0, 6) : null
  const { state, count } = readinessSummary(rows)
  const n = { n: String(count) }
  if (state === 'red') return { state, sub: count === 1 ? A.missingOne : fillTemplate(A.missingMany, n) }
  if (state === 'warn') {
    const hints = count === 1 ? A.hintOne : fillTemplate(A.hintMany, n)
    return { state, sub: `${hints} · ${dm ? fillTemplate(A.testedShort, { d: dm }) : A.neverShort}` }
  }
  return { state, sub: dm ? fillTemplate(A.testedShort, { d: dm }) : A.testNever }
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

const loadNativeSign = () => import('./NativePlanPill')

/** The Karte head's sign for this device: nothing while all is well, else what is the matter, and a tap
 *  opens «Dieses Gerät» (`onOpen`). The phone apps also judge what they hold offline (NativePlanPill). */
export function AlarmReadyPill({ onOpen }: { onOpen: () => void }) {
  const [Sign, setSign] = useState<ComponentType<{ onOpen: () => void }>>(() => PollSign)
  useNativePlanPill(isNativeApp(), loadNativeSign, setSign)
  return <Sign onOpen={onOpen} />
}

// The browser's sign: the server does not answer, or this browser gets no push. In the phone apps it
// stands in until their chunk is there, and says that the rest is not known yet.
function PollSign({ onOpen }: { onOpen: () => void }) {
  const { devicePage: d, offlineScreen: c } = appConfig.copy.karte
  const { state, okAt } = useAlarmPollHealth()
  const { noPush } = useAlarmReadiness(okAt)
  if (state == null) return null
  const tone = readinessTone(state, isNativeApp() ? null : undefined, noPush)
  if (tone === 'ready') return null
  const [kind, word] = tone === 'down' ? ['down', d.down] as const : isNativeApp() ? ['pending', c.pending] as const : ['warn', d.signAlarm] as const
  return <DeviceSign kind={kind} word={word} onOpen={onOpen} />
}
