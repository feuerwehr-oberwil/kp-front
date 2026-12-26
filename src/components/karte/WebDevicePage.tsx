// «Dieses Gerät» in a browser: the page and the row in Einstellungen that opens it. What the browser
// holds offline is the caller's list (`readiness`: OfflineReadiness in an Einsatz, KarteDeviceRows on
// home), which probes the device itself and reports its state (panels/deviceState).
import { useState, type ReactNode } from 'react'
import { appConfig } from '../../config/appConfig'
import { useAlarmPollHealth } from '../../lib/alarmPollHealth'
import { installOffered } from '../../lib/installPolicy'
import { getInstallPlatform, isStandalone } from '../../lib/installPrompt'
import { useNetworkLink } from '../../lib/useOnline'
import { Overlay } from '../../lib/overlays'
import { ListCard, ListRow } from '../ListRow'
import { OfflineStateContext, type OfflineState } from '../panels/deviceState'
import { DeviceAlarms } from './DeviceAlarms'
import { DeviceAnswer, DeviceFrame, StateGlyph, type DeviceState } from './DevicePage'
import { downState } from './deviceVerdict'
import { alarmTrouble, readinessReason, useAlarmAction, type AlarmTrouble } from './useAlarmFixes'
import { useAlarmReadiness } from './useAlarmReadiness'
import s from './DevicePage.module.css'

/** The browser's answer: the connection, the alarm, then what is stored. */
function useWebDevice(offline: OfflineState | null, holds: boolean) {
  const { devicePage: d, offlineScreen: c, device: C } = appConfig.copy.karte
  const online = useNetworkLink()
  const { state: polled, okAt } = useAlarmPollHealth()
  // the network is gone at once, the poll notices a minute later
  const connection = online ? polled : 'down'
  const alarm = useAlarmReadiness(okAt)
  const trouble = alarmTrouble(alarm, false)
  // a tab can lose what it stored at any time
  const tab: AlarmTrouble | null = holds && !isStandalone() ? { head: d.browser, sub: C.browserTab, fix: installOffered(getInstallPlatform()) ? 'install' : null } : null
  const state = ((): DeviceState => {
    if (connection === 'down') return downState(okAt)
    const first = trouble ?? tab
    if (first) return { kind: 'warn', head: first.head, sub: first.sub, word: d.signAlarm }
    if (offline === 'red' || offline === 'warn') return { kind: 'warn', head: C.alarm.offlineMissing, sub: d.below, word: d.signData }
    if ((holds && !offline) || (alarm.available == null && !alarm.linkSession)) return { kind: 'pending', head: c.pending, word: c.pending }
    // an account that «Neuer Einsatz» does not wake is not «für Alarme»: its line says what it gets
    const role = alarm.rows.find((r) => r.key === 'role')
    const limited = role && readinessReason(role, alarm.role)
    const alarms = alarm.available && !alarm.linkSession && !role
    return { kind: 'ready', head: d.ready, word: d.ready,
      sub: holds ? alarms ? d.readyBoth : [d.readyOffline, alarm.available && limited].filter(Boolean).join(' · ') : alarms ? d.readyAlarm : alarm.available && limited || undefined }
  })()
  return { state, alarm, poll: { state: connection, okAt }, ...useAlarmAction(connection === 'down' ? null : trouble ?? tab, alarm.refresh) }
}

function Page({ onClose, readiness, device }: { onClose: () => void; readiness?: ReactNode; device: ReturnType<typeof useWebDevice> }) {
  const { state, action, alarm, poll, guideEl } = device
  return (
    <Overlay open onClose={onClose} className={`${s.page} ${s.web}`} ariaLabel={appConfig.copy.settings.deviceGroup} swipeToClose={false}>
      <DeviceFrame onClose={onClose}>
        <DeviceAnswer state={state} action={action} />
        {readiness && <section className="list-group" aria-label={appConfig.copy.karte.devicePage.offlineGroup}>
          <div className="list-group-label"><span>{appConfig.copy.karte.devicePage.offlineGroup}</span></div>
          {readiness}
        </section>}
        <DeviceAlarms poll={poll} linkSession={alarm.linkSession} />
      </DeviceFrame>
      {guideEl}
    </Overlay>
  )
}

/** The page on its own, for a door that asks what is offline (the Offline chip, «Keine Basiskarte», the
 *  sign, the close's media step). */
export function WebDevicePage({ onClose, readiness }: { onClose: () => void; readiness?: ReactNode }) {
  const [offline, setOffline] = useState<OfflineState | null>(null)
  const device = useWebDevice(offline, !!readiness)
  return <OfflineStateContext.Provider value={setOffline}><Page onClose={onClose} readiness={readiness} device={device} /></OfflineStateContext.Provider>
}

/** The row in Einstellungen: the state and what is the matter; a tap opens the page over the sheet. The
 *  list stays mounted out of sight while the page is shut – it knows its state only by probing. */
export function WebDeviceRow({ readiness }: { readiness?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [offline, setOffline] = useState<OfflineState | null>(null)
  const device = useWebDevice(offline, !!readiness)
  const { kind, head, sub } = device.state
  return (
    <OfflineStateContext.Provider value={setOffline}>
      <ListCard className={s.row}>
        <ListRow lead={<StateGlyph kind={kind} />} title={appConfig.copy.settings.deviceGroup} data-device-row={kind}
          sub={<span data-status={kind}>{kind === 'ready' ? [head, sub].filter(Boolean).join(' – ') : head}</span>} onClick={() => setOpen(true)} />
      </ListCard>
      {open ? <Page onClose={() => setOpen(false)} readiness={readiness} device={device} /> : <div hidden>{readiness}</div>}
    </OfflineStateContext.Provider>
  )
}
