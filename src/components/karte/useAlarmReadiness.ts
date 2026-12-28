// The facts «Alarm auf diesem Gerät» is judged on (karte/AlarmReadiness rows, the Einstellungen'
// «Dieses Gerät» summary – panels/SettingsSheet · DeviceSection): re-read whenever something that
// moves them happens. The rules themselves are lib/alarmReadiness.

import { useCallback, useEffect, useState } from 'react'
import { isNativeApp } from '../../lib/nativePlatform'
import { onNativeResume } from '../../lib/onNativeResume'
import { useAuth } from '../../lib/auth'
import { getInstallPlatform, isStandalone, onInstallStateChange } from '../../lib/installPrompt'
import { onReadinessStore, patchReadinessStore, readReadinessStore, readinessRows, type ReadinessFacts, type ReadinessStore } from '../../lib/alarmReadiness'
import { liveRows, pushMissing, usePushState } from '../../lib/alarmPollHealth'
import { pushAvailable } from '../../lib/push'

export const permissionNow = (): NotificationPermission | 'unsupported' =>
  typeof Notification === 'undefined' ? 'unsupported' : Notification.permission

/** The facts, re-read whenever something that moves them happens: the device record, the
 *  install state, the page coming back (the person may have allowed notifications in the
 *  system settings meanwhile), or a fix this surface ran. In a browser the registration's row and
 *  `noPush` follow what the browser really holds (lib/alarmPollHealth · pushMissing). `polledAt`: the
 *  last good poll – once a minute it has the browser looked at again, on a tablet nobody touches. */
export function useAlarmReadiness(polledAt: number | null = null) {
  const { user } = useAuth()
  // the clock the rows are judged against — moved on every re-read, never read in render
  const [now, setNow] = useState(() => Date.now())
  const refresh = useCallback(() => setNow(Date.now()), [])
  const [store, setStore] = useState<ReadinessStore>(readReadinessStore)
  const [available, setAvailable] = useState<boolean | null>(null)
  useEffect(() => onReadinessStore(() => { setStore(readReadinessStore()); refresh() }), [refresh])
  useEffect(() => onInstallStateChange(refresh), [refresh])
  const native = isNativeApp()
  useEffect(() => {
    const stopResume = native ? onNativeResume(refresh) : undefined
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopResume?.()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [native, refresh])
  const [nativePermission, setNativePermission] = useState<ReadinessFacts['permission']>('default')
  // the phone's own answers can change in its settings: read again whenever the app comes back
  const recheck = native ? now : 0
  useEffect(() => {
    let alive = true
    const check = () => {
      void pushAvailable().then((v) => { if (alive) setAvailable(v) })
      if (native) {
        void import('../../lib/native/push').then(m => m.alarmPermission()).catch(() => 'unsupported' as const)
          .then(p => { if (alive) setNativePermission(p) })
      }
    }
    check()
    window.addEventListener('online', check)
    return () => { alive = false; window.removeEventListener('online', check) }
  }, [native, recheck])
  const sessionUntil = user?.session_until ? new Date(user.session_until).getTime() : null
  const recorded = readinessRows({
    now, standalone: isStandalone(), platform: getInstallPlatform(), native, permission: native ? nativePermission : permissionNow(),
    subscribedAt: native && (!user || store.nativeUserId !== user.id) ? null : store.subscribedAt, sessionUntil: Number.isFinite(sessionUntil) ? sessionUntil : null,
    role: user?.role ?? null,
  })
  const account = !!user && !user.link_scoped
  const push = usePushState(`${now}|${Math.floor((polledAt ?? 0) / 60_000)}`)
  const noPush = !native && pushMissing(recorded, { available, optedOut: store.optedOut, account, ...push })
  const rows = liveRows(recorded, noPush)
  const deviceReady = available === true && !store.optedOut && rows.every(row => row.state === 'ok')
  return { now, rows, store, available, deviceReady, refresh, noPush, linkSession: !!user?.link_scoped, role: user?.role ?? null }
}

/** Seeing a ready alarm renews the reminder clock at most once a day. */
export function useRecordAlarmCheck(visibleAndReady: boolean, lastCheck: number | null) {
  useEffect(() => {
    if (visibleAndReady && (lastCheck == null || Date.now() - lastCheck > 24 * 3600 * 1000)) {
      patchReadinessStore({ lastCheck: Date.now() })
    }
  }, [visibleAndReady, lastCheck])
}
