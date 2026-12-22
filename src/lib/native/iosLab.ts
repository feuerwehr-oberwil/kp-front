// The iOS-Labor's native half (ios/App/App/IosLab.swift) and what the owner found per test.
// Only debug builds of the iOS app have the plugin; ask `hasIosLab()` (lib/nativePlatform) first.
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { iosLabCopy } from '../../config/copy/de/iosLab'

/** What happened to a test alarm, in epoch ms. `ring` is only seen while the app is in front. */
export type AlarmNote = { kind: 'ring' | 'stop' | 'open'; at: number; due: number; trupp: string }
export type HapticStyle = keyof typeof iosLabCopy.haptic
/** What brought the app to the front: «Öffnen» on an alarm, the widget, the control. */
export type LabEntry = { kind: 'open' | 'widget' | 'control'; at: number }
export type LabPhoto = { picture?: string; lat?: number; lon?: number; accuracy?: number; heading?: number }
export type LabShared = { name: string; bytes: number; at: number; picture?: string }
/** A walk with the position on. `locked` counts the points that came while the iPhone was locked. */
export type LabWalk = { running: boolean; denied: boolean; points: number; locked: number; meters: number; seconds: number; gap: number; accuracy: number }
export type LabEvents = {
  /** also when it started the app */
  opened: LabEntry
  /** the dictation so far */
  heard: { text: string; problem: string }
  /** who is connected; `ms` = there and back, after a ping */
  nearby: { peers: string[]; ms?: number }
}

export const iosLab = registerPlugin<{
  alarm(o: { seconds: number; title: string; trupp: string }): Promise<{ due: number }>
  alarmLog(): Promise<{ entries: AlarmNote[] }>
  cancelAlarms(): Promise<void>
  activity(o: { action: 'start'; seconds: number; trupp: string; incident: string; others: number } | { action: 'contact' | 'end' }): Promise<void>
  haptic(o: { style: HapticStyle }): Promise<void>
  face(o: { reason: string }): Promise<{ ok: boolean; ms: number }>
  camera(): Promise<LabPhoto>
  scan(): Promise<{ pages: number; bytes: number; picture?: string }>
  dictate(o: { action: 'start'; words: readonly string[] }): Promise<{ locale: string; onDevice: boolean }>
  dictate(o: { action: 'stop' }): Promise<void>
  /** What the share extension left, newest first. */
  inbox(o?: { clear: true }): Promise<{ entries: LabShared[] }>
  track(o: { action: 'start' | 'stop' | 'read' }): Promise<LabWalk>
  nearby(o: { action: 'start' | 'ping' | 'stop' }): Promise<{ name: string }>
  addListener<E extends keyof LabEvents>(event: E, listener: (data: LabEvents[E]) => void): Promise<PluginListenerHandle>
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
