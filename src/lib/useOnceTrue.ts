import { useLayoutEffect } from 'react'
import { useLatest } from './useLatest'

/**
 * Runs `fn` each time `on` turns true (a mount with it true counts), before the paint and with the
 * values of that render; a later render while it stays true runs nothing.
 *
 * Usage: components/Journal – the Einsatz closes on another device under an open correction.
 */
export function useOnceTrue(on: boolean, fn: () => void): void {
  const latest = useLatest(fn)
  useLayoutEffect(() => { if (on) latest.current() }, [on, latest])
}
