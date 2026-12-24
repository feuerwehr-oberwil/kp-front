// «Mit Face ID öffnen» in the Einstellungen: the phone app's own cover (native/features · AppLock). The row is
// absent in a browser and on a phone without a code.
import { useEffect, useState } from 'react'
import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import { AppLock, has, type AppLockState } from '../../lib/native/features'
import { OnOff } from '../Segmented'

export function AppLockRow() {
  const cp = appConfig.copy.settings
  const [lock, setLock] = useState<AppLockState | null>(null)
  useEffect(() => {
    if (has('AppLock')) void AppLock.state().then(setLock, () => undefined)
  }, [])
  if (!lock?.can) return null
  const label = fillTemplate(cp.appLock, { id: cp.appLockWith[lock.kind] })
  // the phone asks before it locks: a refused question leaves the switch off
  const turn = (on: boolean) => void AppLock.set({ on, reason: cp.appLockReason, button: cp.appLockButton })
    .then((now) => setLock({ ...lock, ...now }), () => undefined)
  return (
    <div className="set-row">
      <span className="set-row-l">{label}<small>{cp.appLockSub}</small></span>
      <OnOff ariaLabel={label} value={lock.on} onChange={turn} />
    </div>
  )
}
