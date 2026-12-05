import { useState } from 'react'
import { appConfig } from '../config/appConfig'
import { DEVICE_NAME_MAX, setDeviceName, skipDeviceNameAsk, useDeviceName } from '../lib/deviceName'
import { Sheet } from '../lib/overlays'
import { Button } from './Button'
import { ClearableInput } from './ClearableInput'
import { useFieldDraft } from '../lib/useFieldDraft'

// «Name dieses Geräts» (owner pick UX journeys B3·47, 25.11.2026 – lib/deviceName): the field in the
// Einstellungen, and the one-time ask at the first login on a device.

/** The name as a one-line field that saves when it is left (Return, Esc, a tap elsewhere – or the
 *  Einstellungen closing around it, lib/useFieldDraft) – the Einstellungen' row. THE one-line field
 *  (ClearableInput): its ✕ empties it like every other. */
export function DeviceNameField() {
  const cp = appConfig.copy.settings
  const { name } = useDeviceName()
  const draft = useFieldDraft(name ?? '', (v) => { if (v.trim() !== (name ?? '')) setDeviceName(v) })
  return (
    <ClearableInput
      wrapClassName="set-device-name" type="text" autoComplete="off" maxLength={DEVICE_NAME_MAX}
      aria-label={cp.deviceName} placeholder={cp.deviceNamePlaceholder}
      value={draft.value} onChange={draft.change} onCommit={draft.commit}
    />
  )
}

/** The ask at the first login on a device: the name, or «Später» – either way never again (the
 *  Einstellungen still set it). Renders nothing once answered. Mounted by App on home only, never
 *  over an open Einsatz: a fresh tablet picked up for an alarm is not stopped by a form.
 *  Any close – ✕, a tap beside, Esc, back – saves a typed name, and is «Später» with none
 *  (UX pattern sweep 29.11.2026: a tap beside dropped the name and the ask for good). */
export function DeviceNameAsk() {
  const cp = appConfig.copy.settings
  const { askOpen } = useDeviceName()
  const [draft, setDraft] = useState('')
  if (!askOpen) return null
  const save = () => { if (draft.trim()) setDeviceName(draft); else skipDeviceNameAsk() }
  return (
    <Sheet open fit onClose={save} title={cp.deviceName}
      footer={(
        <>
          <Button onClick={skipDeviceNameAsk}>{cp.deviceNameLater}</Button>
          <Button variant="primary" disabled={!draft.trim()} onClick={save}>{cp.deviceNameSave}</Button>
        </>
      )}>
      <p className="set-device-ask">{cp.deviceNameAskBody}</p>
      <input
        className="ip-input" type="text" autoComplete="off" maxLength={DEVICE_NAME_MAX} autoFocus
        aria-label={cp.deviceName} placeholder={cp.deviceNamePlaceholder}
        value={draft} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && draft.trim()) { e.preventDefault(); save() } }}
      />
    </Sheet>
  )
}
