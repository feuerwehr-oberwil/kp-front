// «Alarm auf diesem Gerät» (3am sweep §1, 23.10.2026): the readiness line at the top of «Auf
// diesem Gerät» and under Einstellungen › Gerät (one line that opens, sweep 28.10.2026), and the
// Karte home's nudge card. The rules —
// which row is red, which fix it offers, when the card may show — are lib/alarmReadiness; this
// file gathers the facts (display mode, Notification.permission, the device record, the login's
// expiry and role) and wires the fixes: «Erlauben» = the permission ask + the push registration,
// «Erneuern» = re-register, «Installieren» = the InstallGuide, «Testalarm senden» = one push to
// this browser, «Keine Alarme auf diesem Gerät» = push off (undo toast; reversible in the rows).
// The 3am rule: nothing modal by itself, no OS dialog without a tap.
//
// Beside them, the Karte head's sign «Bereit für Alarme» (owner pick UX journeys B3·6, 25.11.2026 –
// `AlarmReadyPill`): green while the last alarm poll answered less than 60 s ago, red «Keine
// Verbindung – Alarme kommen nicht an» when it fails (lib/alarmPollHealth); a phone shows the dot
// alone. Native also requires offline coverage and a ready device alarm for green. A tap shows the connection and the rows above («Mitteilungen») in a popover.

import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { useNativePlanPill } from '../../lib/useNativePlanPill'
import { isNativeApp } from '../../lib/nativePlatform'
import { appConfig } from '../../config/appConfig'
import { cx } from '../../lib/cx'
import { fillTemplate, formatTime } from '../../lib/format'
import { fmtDay } from '../../lib/buildingCard'
import { roleLabel } from '../../lib/format'
import { permissionPath } from '../../lib/permissionPath'
import { Icon } from '../../lib/icons'
import { toast, undoToast } from '../../lib/ui'
import { ensureNotifyPermission } from '../../lib/alarm'
import { isStandalone } from '../../lib/installPrompt'
import { permissionNow, useAlarmReadiness } from './useAlarmReadiness'
import {
  LATER_DAYS, alarmReady, nudgeDue, patchReadinessStore, readinessSummary,
  type ReadinessFix, type ReadinessRow, type ReadinessState,
} from '../../lib/alarmReadiness'
import { disablePush, enablePush, ensurePushSubscription, renewPushSubscription, sendTestPush } from '../../lib/push'
import { readinessTone, useAlarmPollHealth, type NativeReadiness } from '../../lib/alarmPollHealth'
import { BAR_POP_OFFSET, Popover, Sheet } from '../../lib/overlays'
import { Button, IconButton } from '../Button'
import { InstallGuide } from '../InstallGuide'
import { ListCard, ListRow } from '../ListRow'
import s from './Karte.module.css'
import { publishHeight } from '../../lib/publishHeight'

const DAY = 24 * 3600 * 1000
/** The fixes. Each ends in a re-read so the row it belongs to answers at once. */
function useFixes(refresh: () => void) {
  const [guide, setGuide] = useState(false)
  const A = appConfig.copy.karte.device.alarm
  const ask = () => isNativeApp()
    ? import('../../lib/native/push').then(async m => await m.permission(true) === 'granted').catch(() => false)
    : ensureNotifyPermission()
  const run = async (fix: ReadinessFix) => {
    if (fix === 'install') { setGuide(true); return }
    if (fix === 'notificationSettings') {
      await (await import('../../lib/native/areaNetwork')).network.openNotificationSettings()
    } else if (fix === 'allow') {
      if (await ask()) await ensurePushSubscription(true)
    } else if (fix === 'renew') {
      // with a login the normal registration; without one the subscription is its own credential
      if (!(await ensurePushSubscription(true))) await renewPushSubscription()
    }
    refresh()
  }
  const test = async () => {
    const r = await sendTestPush()
    const text = r === 'sent' ? A.testSent : r === 'wait' ? A.testWait : r === 'unavailable' ? A.unavailable : r === 'unregistered' ? A.testUnregistered : A.testFailed
    toast(text, r === 'sent' ? { icon: 'bell' } : { icon: 'warn', tone: r === 'wait' || r === 'unregistered' ? 'warn' : 'fail' })
    refresh()
  }
  const optIn = async () => {
    // the permission may never have been asked for: this tap is the gesture that may ask
    if (isNativeApp() || permissionNow() === 'default') await ask()
    await enablePush()
    refresh()
  }
  // ⚠️ Says so, with the way back (sweep 09.11.2026, UX.8): on the card it sits beside «Später»,
  // and a slip turned alarm push off while the card went away exactly as it does for «Später».
  // `disablePush` turns the device record off at once; the unsubscribe behind it is a round trip
  // and never answers where no service worker runs — the toast does not wait for it.
  const optOut = () => {
    void disablePush().finally(refresh)
    refresh()
    undoToast(A.optOutDone, () => void optIn(), undefined, { kind: 'alarm-optout' })
  }
  const guideEl = guide ? <InstallGuide onClose={() => setGuide(false)} /> : null
  return { run, test, optOut, optIn, guideEl }
}

const fixLabel = (fix: ReadinessFix, A: typeof appConfig.copy.karte.device.alarm) =>
  fix === 'notificationSettings' ? A.openSettings : fix === 'install' ? A.install : fix === 'allow' ? A.allow : fix === 'renew' ? A.renew : null

/** One readiness row: dot · name · what is the matter · its fix (where it has a button). `role`
 *  names the account on the «Konto» row. */
function Row({ row, role, onFix }: { row: ReadinessRow; role: string | null; onFix: (fix: ReadinessFix) => void }) {
  const A = appConfig.copy.karte.device.alarm
  const d = row.at != null ? fmtDay(new Date(row.at).toISOString()) : ''
  const sub = row.key === 'installed' ? A.installedSub[row.sub as keyof typeof A.installedSub]
    // denied: where the switch is on this platform (lib/permissionPath)
    : row.key === 'permission' ? fillTemplate(A.permissionSub[row.sub as keyof typeof A.permissionSub], { path: permissionPath('notifications') })
      : row.key === 'subscription' ? fillTemplate(A.subscriptionSub[row.sub as keyof typeof A.subscriptionSub], { d })
        : row.key === 'role' ? fillTemplate(A.roleSub, { r: roleLabel(role ?? '') })
          : fillTemplate(A.sessionSub[row.sub as keyof typeof A.sessionSub], { d })
  const label = fixLabel(row.fix, A)
  return (
    <ListRow data-alarm-row={row.key} data-state={row.state}
      lead={<span className={cx(s.alarmDot, row.state === 'warn' && s.alarmWarn, row.state === 'red' && s.alarmRed)} aria-hidden />}
      title={A[row.key]} sub={<>{sub}<span className="sr-only"> · {A.state[row.state]}</span></>}
      end={label && <Button variant={row.state === 'red' ? 'primary' : 'secondary'} onClick={() => onFix(row.fix)}>{label}</Button>} />
  )
}

/** «Alarm auf diesem Gerät» as ONE line that opens — at the top of «Auf diesem Gerät» and under
 *  Einstellungen › Gerät (owner's pick 17A, sweep 28.10.2026: «drop the title, since the card is
 *  already its own title»). Closed: «✓ Alarm bereit · Getestet am …» with the Testalarm on it, the
 *  one button anyone presses here. A row that is not green always stands open under it, fix and
 *  all (amber reads «Alarm bereit · 1 Hinweis», red «Kein Alarm auf diesem Gerät»); ⌄ opens the
 *  green rows and the opt-out. Nothing for a link session (no login, no push). Seeing the rows
 *  green counts as a check (the nudge card's 90-day clock). */
export function AlarmReadinessRows({ className, nativeSheet = false }: { className?: string; nativeSheet?: boolean }) {
  const A = appConfig.copy.karte.device.alarm
  const { rows, store, available, refresh, linkSession, role } = useAlarmReadiness()
  const { run, test, optOut, optIn, guideEl } = useFixes(refresh)
  const [open, setOpen] = useState(false)
  const ready = alarmReady(rows)
  useEffect(() => {
    if (!ready || !available || store.optedOut) return
    if (store.lastCheck == null || Date.now() - store.lastCheck > DAY) patchReadinessStore({ lastCheck: Date.now() })
  }, [ready, available, store.optedOut, store.lastCheck])
  if (linkSession) return null
  if (isNativeApp() && available === false) return (
    <ListCard className={className}>
      <ListRow data-alarm-summary="warn" lead={<span className={cx(s.alarmDot, s.alarmWarn)} aria-hidden />}
        title={A.nativeUnavailable} />
    </ListCard>
  )
  // a deployment without push (no VAPID pair) wakes no device: never «bereit», and no Testalarm
  const s0 = available === false ? { state: 'warn' as const, sub: A.unavailable } : summary(rows, store.lastTest)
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
      title={<span className={cx(s0.state === 'red' && s.alarmHeadRed)}>{s0.state === 'red' || available === false ? A.notReady : A.ready}</span>}
      sub={s0.sub}
      end={<span className={s.alarmSumEnd}>
        {available !== false && <Button onClick={() => void test()} aria-label={A.test} data-alarm-test="">{A.testShort}</Button>}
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
 *  this device was last tested. */
function summary(rows: readonly ReadinessRow[], lastTest: number | null): { state: ReadinessState; sub: string } {
  const A = appConfig.copy.karte.device.alarm
  const d = lastTest != null ? fmtDay(new Date(lastTest).toISOString()) : null
  // the hint line is longer, so its date drops the year («getestet 20.10.»)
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

// the card's height as `--nudge-h`: the toasts stand under it, not on its head (08-toasts / 15-mobile ·
// `--nudge-reserve`; owner 25.10.2026: «Rapport abgeschlossen» covered «… noch nie getestet»)
const nudgeHeight = publishHeight('--nudge-h')

/** The Karte home's card (owner's pick, round 1): only in the installed app, only when a row is
 *  red or nothing was checked for 90 days, never inside an Einsatz. The first red row with its fix, or — all green — the
 *  Testalarm; «Später» hides it 30 days, «Keine Alarme auf diesem Gerät» for good (push off).
 *  Collapses to nothing when there is nothing to say — not to a line. */
export function AlarmNudgeCard({ inIncident, phone }: { inIncident: boolean; phone: boolean }) {
  const A = appConfig.copy.karte.device.alarm
  const { now, rows, store, available, refresh, linkSession, role } = useAlarmReadiness()
  const { run, test, optOut, guideEl } = useFixes(refresh)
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
          <Button icon={<Icon id="bell" />} onClick={() => void test()} data-alarm-test="">{A.test}</Button>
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

const loadPlanPill = () => import('./NativePlanPill')

/** The Karte head's readiness sign (owner pick UX journeys B3·6, 25.11.2026): a quiet pill after
 *  the weather – green «Bereit für Alarme» while the last alarm poll is under 60 s old, red «Keine
 *  Verbindung – Alarme kommen nicht an» once it fails (lib/alarmPollHealth). `phone`: the dot
 *  alone, the bar has no room for the words. Nothing before the first poll has answered. A tap
 *  opens the details: the connection, then «Alarm auf diesem Gerät» (the Mitteilungen). */
export function AlarmReadyPill({ phone }: { phone: boolean }) {
  const [Pill, setPill] = useState<ComponentType<{ phone: boolean }>>(() => ReadinessPill)
  useNativePlanPill(isNativeApp(), loadPlanPill, setPill)
  return <Pill phone={phone} />
}

// Native renders this fallback while its offline chunk loads. Unknown coverage stays amber.
export function ReadinessPill({ phone, device = isNativeApp() ? null : undefined, children }: { phone: boolean; device?: NativeReadiness | null; children?: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const A = appConfig.copy.karte.device.alarm
  const { state, okAt } = useAlarmPollHealth()
  if (state == null) return null
  const ready = state === 'ready'
  const tone = readinessTone(state, device)
  const gaps = device && [!device.offline && A.offlineMissing, !device.alarm && A.alarmMissing].filter(Boolean).join(' · ')
  const nativeWord = device === null ? appConfig.copy.karte.offlineScreen.pending : device && (gaps || appConfig.copy.karte.planCopy.ready)
  const word = ready ? nativeWord ?? A.pillReady : A.pillDown
  const at = (t: number) => formatTime(new Date(t), true)
  // down: no answer since the last good one – or none at all since this page started
  const sub = okAt == null ? A.connectionNever
    : fillTemplate(ready ? A.connectionOk : A.connectionDown, { t: at(okAt) })
  const trigger = (
    <button type="button" className={cx(s.readyPill, tone === 'down' && s.readyDown, tone === 'warn' && s.readyWarn, phone && s.readyDot)}
      onClick={children ? () => setOpen(true) : undefined} title={word} aria-label={word} data-alarm-ready={tone}>
      <span className={s.readyLamp} aria-hidden />{!phone && word}
    </button>
  )
  const alarms = <>
      <ListCard>
        <ListRow data-alarm-row="connection" data-state={ready ? 'ok' : 'red'}
          lead={<span className={cx(s.alarmDot, !ready && s.alarmRed)} aria-hidden />}
          title={A.connection} sub={<>{sub}<span className="sr-only"> · {A.state[ready ? 'ok' : 'red']}</span></>} />
      </ListCard>
      <AlarmReadinessRows nativeSheet={!!children} />
  </>
  if (children) return <>{trigger}<Sheet open={open} onClose={() => setOpen(false)} title={appConfig.copy.karte.offlineScreen.title} fit>
    {children(() => setOpen(false))}
    {alarms}
  </Sheet></>
  return <Popover popupClassName={s.readyPop} ariaLabel={A.pillDetails} side="bottom" align="end"
    sideOffset={BAR_POP_OFFSET} trigger={trigger}>{alarms}</Popover>
}
