// «Üben» player: the one open request, so any surface can open the player without a prop chain.
// The menus' «Üben» and the help's «Clip ansehen» call `openUebenPlayer`; App mounts the player
// while `useUebenPlayerRequest()` is not null and closes it with `closeUebenPlayer`.

import { useSyncExternalStore } from 'react'
import { appConfig } from '../../config/appConfig'

/** `clip` = the clip to start on; absent = where this device left off (clips · startClip). */
export interface UebenPlayerRequest { clip?: string }

let current: UebenPlayerRequest | null = null
const listeners = new Set<() => void>()
const set = (next: UebenPlayerRequest | null) => {
  current = next
  for (const l of listeners) l()
}

/** Clips are configured for this build (appConfig.ueben.clipsUrl); without them there is no player. */
export const uebenClipsOn = () => appConfig.ueben.clipsUrl !== ''

export const openUebenPlayer = (clip?: string) => set({ clip })
export const closeUebenPlayer = () => set(null)

export function useUebenPlayerRequest(): UebenPlayerRequest | null {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    () => current,
  )
}
