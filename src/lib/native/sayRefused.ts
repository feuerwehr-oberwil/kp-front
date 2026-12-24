import { appConfig } from '../../config/appConfig'
import { toast } from '../ui'
import { has, PhoneSettings, refusal } from './features'

/** Why a part of the phone gave nothing: closed by hand says nothing, a refused permission offers
 *  the phone's settings, anything else says what failed. */
export function sayRefused(error: unknown, notAllowed: string, failed: string) {
  const why = refusal(error)
  if (why === 'cancelled') return
  const settings = why === 'denied' && has('PhoneSettings')
  toast(why === 'denied' ? notAllowed : failed, {
    icon: 'warn', tone: 'fail',
    ...(settings && { action: { label: appConfig.copy.openSettings, onClick: () => void PhoneSettings.open().catch(() => undefined) } }),
  })
}
