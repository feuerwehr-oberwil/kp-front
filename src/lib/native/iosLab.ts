// The iOS-Labor's native half (ios/App/App/IosLab.swift) and what the owner found per test.
// Only debug builds of the iOS app have the plugin; ask `hasIosLab()` (lib/nativePlatform) first.
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { iosLabCopy } from '../../config/copy/de/iosLab'

/** What happened to a test alarm, in epoch ms. `ring` is only seen while the app is in front. */
export type AlarmNote = { kind: 'ring' | 'stop' | 'open'; at: number; due: number; trupp: string }
export type HapticStyle = keyof typeof iosLabCopy.haptic
/** `shrinks`: the web view ends at the keyboard. `bar`: the ‹ › bar above the keys. */
export type KeyboardMode = { shrinks: boolean; bar: boolean }

export const iosLab = registerPlugin<{
  alarm(o: { seconds: number; title: string; trupp: string }): Promise<{ due: number }>
  alarmLog(): Promise<{ entries: AlarmNote[] }>
  cancelAlarms(): Promise<void>
  activity(o: { action: 'start'; seconds: number; trupp: string; incident: string; others: number } | { action: 'contact' | 'end' }): Promise<void>
  haptic(o: { style: HapticStyle }): Promise<void>
  /** Reads the mode, and changes what the call names. */
  keyboard(o?: Partial<KeyboardMode>): Promise<KeyboardMode>
  face(o: { reason: string }): Promise<{ ok: boolean; ms: number }>
  /** «Öffnen» on an alarm, also when it started the app. */
  addListener(event: 'opened', listener: (note: AlarmNote) => void): Promise<PluginListenerHandle>
}>('IosLab')

export type LabTest = keyof typeof iosLabCopy.tests
/** The owner's verdict, with what the test measured. */
export type LabResult = { ok: boolean; note?: string }
type LabResults = Partial<Record<LabTest, LabResult>>

const KEY = 'kp.native.lab'
export function readLabResults(): LabResults {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as LabResults } catch { return {} }
}
export function saveLabResults(results: LabResults): void {
  try { localStorage.setItem(KEY, JSON.stringify(results)) } catch { /* Storage unavailable. */ }
}
