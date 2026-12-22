// The iOS-Labor's reads of the native side, for components/karte/IosLabScreen (its test covers them).
import { useCallback, useEffect, useState } from 'react'
import { iosLab, type AlarmNote, type KeyboardMode } from './iosLab'

/** The last three things that happened to a test alarm. Read again while shown: «Stopp» and
 *  «Öffnen» are logged natively, often while the page sleeps. `onLast` gets the newest one. */
export function useAlarmLog(onLast: (note: AlarmNote) => void): AlarmNote[] {
  const [notes, setNotes] = useState<AlarmNote[]>([])
  useEffect(() => {
    const read = () => void iosLab.alarmLog().then(({ entries }) => {
      const recent = entries.slice(-3)
      setNotes(recent)
      const last = recent[recent.length - 1]
      if (last) onLast(last)
    }, () => {})
    read()
    const timer = setInterval(read, 2000)
    return () => clearInterval(timer)
  }, [onLast])
  return notes
}

/** The keyboard mode the app runs in, and its setter. `run` catches a refused call. */
export function useKeyboardMode(run: <T>(call: () => Promise<T>) => Promise<T | undefined>, onMode: (mode: KeyboardMode) => void) {
  const [mode, setMode] = useState<KeyboardMode>()
  const set = useCallback((change?: Partial<KeyboardMode>) => void run(() => iosLab.keyboard(change)).then(now => {
    if (!now) return
    setMode(now)
    onMode(now)
  }), [run, onMode])
  useEffect(() => set(), [set])
  return [mode, set] as const
}
