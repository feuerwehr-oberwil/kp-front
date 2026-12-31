// Actions and explanations shared by everything that says whether this device hears an alarm.
import { roleLabel } from '../../lib/format'
import { permissionPath } from '../../lib/permissionPath'
import { toast, undoToast } from '../../lib/ui'
import { requestNotifyPermission } from '../../lib/alarm'
import { disablePush, enablePush, ensurePushSubscription, renewPushSubscription, sendTestPush, subscribeTestPush, testPushRunning } from '../../lib/push'
import { InstallGuide } from '../InstallGuide'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { getInstallPlatform } from '../../lib/installPrompt'
import { isIosApp, isNativeApp } from '../../lib/nativePlatform'
import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import { fmtDay } from '../../lib/buildingCard'
import type { ReadinessFix, ReadinessRow } from '../../lib/alarmReadiness'
import type { DeviceAction } from './DevicePage'
import { permissionNow, type useAlarmReadiness } from './useAlarmReadiness'

/** The fixes. Each ends in a re-read so the row it belongs to answers at once. */
export function useAlarmFixes(refresh: () => void) {
  const [guide, setGuide] = useState(false)
  const testing = useSyncExternalStore(subscribeTestPush, testPushRunning)
  const A = appConfig.copy.karte.device.alarm
  const ask = () => isNativeApp()
    ? import('../../lib/native/push').then(async m => await m.permission(true) === 'granted').catch(() => false)
    : requestNotifyPermission()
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
    // a desktop has no silent switch and nobody locks it for a test
    const phone = ['ios', 'android'].includes(getInstallPlatform())
    const r = await sendTestPush((n) => toast(fillTemplate(phone ? A.testLock : A.testSoon, { n: String(n) }), { icon: 'bell', duration: n * 1000, kind: 'alarm-test' }))
    const text = r === 'sent' ? (phone ? A.testSentPhone : A.testSent) : r === 'wait' ? A.testWait : r === 'unknown' ? A.testUnknown : r === 'unavailable' ? A.unavailable : r === 'unregistered' ? A.testUnregistered : A.testFailed
    toast(text, { kind: 'alarm-test', ...(r === 'sent' ? { icon: 'bell' } : { icon: 'warn', tone: r === 'failed' || r === 'unavailable' ? 'fail' : 'warn' }) })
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
  return { run, test, testing, optOut, optIn, guideEl }
}

export const fixLabel = (fix: ReadinessFix, A: typeof appConfig.copy.karte.device.alarm) =>
  fix === 'notificationSettings' ? A.openSettings : fix === 'install' ? A.install : fix === 'allow' ? A.allow : fix === 'renew' ? A.renew : null

/** Prefer a blocking alarm check when several native checks need attention. */
export function nativeAlarmIssue(rows: readonly ReadinessRow[]) {
  const missing = rows.filter(row => row.state !== 'ok')
  const issue = missing.find(row => row.state === 'red') ?? missing[0]
  const fix = issue?.fix === 'system' ? 'notificationSettings' : issue?.fix ?? null
  return { missing, issue, fix } as const
}

/** Explain the individual check. */
export function readinessReason(row: ReadinessRow, role: string | null) {
  const A = appConfig.copy.karte.device.alarm
  const d = row.at != null ? fmtDay(new Date(row.at).toISOString()) : ''
  return row.key === 'installed' ? A.installedSub[row.sub as keyof typeof A.installedSub]
    // denied: where the switch is on this platform (lib/permissionPath)
    : row.key === 'permission' ? fillTemplate(A.permissionSub[row.sub as keyof typeof A.permissionSub], { path: permissionPath('notifications') })
      : row.key === 'subscription' ? fillTemplate(A.subscriptionSub[row.sub as keyof typeof A.subscriptionSub], { d })
        : row.key === 'role' ? fillTemplate(A.roleSub, { r: roleLabel(role ?? '') })
          : fillTemplate(A.sessionSub[row.sub as keyof typeof A.sessionSub], { d })
}

export interface AlarmTrouble { head: string; sub: string; fix: ReadinessFix | 'optIn' }

/** What keeps alarms from this device, with its one fix – null when nothing does, or as long as it is
 *  unknown. A phone app is ready only with every check green. A browser's hints (a login that ends
 *  soon) stay in the rows, and a station without push is nothing anyone can change there. */
export function alarmTrouble({ rows, store, available, deviceReady, linkSession, role }: ReturnType<typeof useAlarmReadiness>, native: boolean): AlarmTrouble | null {
  const A = appConfig.copy.karte.device.alarm
  if (linkSession || deviceReady || available == null) return null
  if (!available && isIosApp()) return { head: A.iosUnavailable, sub: A.iosUnavailableSub, fix: null }
  if (!available) return native ? { head: A.alarmMissing, sub: A.nativeUnavailable, fix: null } : null
  if (store.optedOut) return { head: A.optedOut, sub: A.optedOutSub, fix: 'optIn' }
  const { issue, fix } = nativeAlarmIssue(rows)
  if (!issue || (!native && issue.state !== 'red')) return null
  return { head: A.alarmMissing, sub: `${A[issue.key]}: ${readinessReason(issue, role)}`, fix: native || issue.fix !== 'system' ? fix : null }
}

/** The answer card's button for what is wrong with the alarm (`guideEl`: the install steps it may open). */
export function useAlarmAction(trouble: AlarmTrouble | null, refresh: () => void): { action: DeviceAction | null; guideEl: ReactNode } {
  const { devicePage: d, device: { alarm: a } } = appConfig.copy.karte
  const { run, optIn, guideEl } = useAlarmFixes(refresh)
  const fix = trouble?.fix
  if (!fix || fix === 'system') return { action: null, guideEl }
  const label = { optIn: d.fixOptIn, allow: d.fixAllow, install: d.fixInstall, renew: d.fixRenew, notificationSettings: a.openSettings }[fix]
  return { action: { label, icon: fix === 'install' ? 'download' : 'bell', primary: true, onClick: () => void (fix === 'optIn' ? optIn() : run(fix)) }, guideEl }
}
