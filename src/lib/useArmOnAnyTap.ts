import { useEffect } from 'react'
import { armOnAnyTap } from './alarm'

/**
 * The first tap anywhere arms the alarm tone, silently (owner pick UX journeys M·3, 25.11.2026 –
 * lib/alarm · armOnAnyTap). App mounts it with `enabled` = somebody is signed in.
 */
export function useArmOnAnyTap(enabled: boolean): void {
  useEffect(() => (enabled ? armOnAnyTap() : undefined), [enabled])
}
