// The iOS-Labor's reads of the native side, for components/karte/IosLabTests (the screen's test covers them).
import { useEffect, useState } from 'react'
import { useSteadyFns } from '../useSteadyFns'
import { iosLab, type LabEvents } from './iosLab'

/** Reads now and every two seconds while shown: much of a test happens natively while the page
 *  sleeps («Stopp» on the lock screen, a share, a walk). `onValue` gets each reading too. */
export function useLabReading<T>(read: () => Promise<T>, onValue?: (value: T) => void): T | undefined {
  const [value, setValue] = useState<T>()
  const steady = useSteadyFns({ read, onValue: onValue ?? (() => {}) })
  useEffect(() => {
    const next = () => void steady.read().then(now => { setValue(now); steady.onValue(now) }, () => {})
    next()
    const timer = setInterval(next, 2000)
    return () => clearInterval(timer)
  }, [steady])
  return value
}

/** Listens to one of the plugin's events while shown. */
export function useLabEvent<E extends keyof LabEvents>(event: E, listener: (data: LabEvents[E]) => void): void {
  const steady = useSteadyFns({ listener })
  useEffect(() => {
    const listening = iosLab.addListener(event, data => steady.listener(data))
    return () => void listening.then(handle => handle.remove())
  }, [event, steady])
}
