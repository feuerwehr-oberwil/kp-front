import { Capacitor } from '@capacitor/core'
import { appConfig } from '../config/appConfig'
import { PhoneSettings } from '../lib/native/features'
import type { TruppWatchSwitch } from '../lib/native/useTruppWatch'
import { useIsPhone } from '../lib/useIsPhone'
import { useMeldung, useMeldungOpen } from '../lib/useMeldung'

// The phone apps, while a Trupp is inside: what this phone does NOT do for it. It stands until
// somebody answers, because a toast at the Eintritt never reached a phone that opened the Einsatz
// later (owner, 24.12.2026). «Klingelt hier» is the same switch as on the Trupps bell; the ✕ means
// «not this phone», for this Einsatz.
// On a phone's small screen the question waits while an alarm stands open on the strip; a ringing that
// FAILED never waits.
export function TruppWatchMeldung({ watch, canEdit }: {
  watch?: TruppWatchSwitch
  /** only who may write the Trupps does the Überwachung */
  canEdit: boolean
}) {
  const az = appConfig.copy.atemschutz
  const alarmOpen = useMeldungOpen('notfall', 'atemschutz', 'alarm')
  const waits = useIsPhone() && alarmOpen && watch?.ask !== 'failed'
  const ask = canEdit ? watch?.ask : null
  useMeldung(!watch || !ask ? null : {
    id: 'trupp-watch',
    kind: 'watch',
    // not taken away: a question that was put aside stays aside after the alarm
    withheld: waits,
    tone: ask === 'failed' ? 'warn' : 'info',
    icon: 'bell',
    ...(ask === 'failed'
      ? { title: az.watchAsk, sub: az.watchFailedLabel, actions: [{ label: az.watchRetry, primary: true, onClick: watch.retry }] }
      : ask === 'ring' ? { title: az.watchAsk, sub: az.watchAskSub, actions: [{ label: az.watchWord, primary: true, onClick: () => void watch.turn(true) }] }
      : { title: az.watchNoClock, sub: Capacitor.getPlatform() === 'android' ? az.watchNoClockSubAndroid : az.watchNoClockSub, actions: [{ label: appConfig.copy.openSettings, onClick: () => void PhoneSettings.open() }] }),
    subLines: 2,
    dismiss: ask === 'failed' ? undefined : { label: az.watchLater, onClick: watch.notNow },
  })
  return null
}
