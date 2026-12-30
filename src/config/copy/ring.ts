// The text of «Mannschaft alarmieren» (components/ring) — a catalogue part of its own, outside `Copy`, like
// the help (./help.ts): only a station with an alarm server loads it, together with the sheet's chunk.

import { ringCopy } from './de/ring'
import { localizePart, subscribeCopy, type Localizable } from './index'

export type RingCopy = typeof ringCopy

const LOADERS: Record<string, () => Promise<Localizable<RingCopy>>> = {
  en: () => import('./en/ring').then((m) => m.ringCopy),
  fr: () => import('./fr/ring').then((m) => m.ringCopy),
  it: () => import('./it/ring').then((m) => m.ringCopy),
}

let part: RingCopy = ringCopy

/** Never rejects: German stays when the overlay cannot load. */
export async function loadRingCopy(): Promise<void> {
  part = await localizePart<RingCopy>(ringCopy, LOADERS)
}

// a language that lands after the boot stopped waiting for it (main.tsx, its budget)
subscribeCopy(() => { void loadRingCopy() })

/** Read it inside a component, never at module level. */
export const ringText = (): RingCopy['ring'] => part.ring
