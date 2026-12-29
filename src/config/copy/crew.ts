// The member's part on their own phone («Meine Seite», docs/crew.md) — a catalogue part of its own,
// outside `Copy`, like the help (./help.ts): no tablet loads it. Its chunk awaits `loadCrewCopy()`
// (main.tsx), so the page never renders before its text is in the station's language.

import { crewCopy } from './de/crew'
import { localizePart, subscribeCopy, type Localizable } from './index'

export type CrewCopy = typeof crewCopy

const LOADERS: Record<string, () => Promise<Localizable<CrewCopy>>> = {
  en: () => import('./en/crew').then((m) => m.crewCopy),
  fr: () => import('./fr/crew').then((m) => m.crewCopy),
  it: () => import('./it/crew').then((m) => m.crewCopy),
}

let part: CrewCopy = crewCopy

/** Never rejects: German stays when the overlay cannot load. */
export async function loadCrewCopy(): Promise<void> {
  part = await localizePart<CrewCopy>(crewCopy, LOADERS)
}

// a language that lands after the boot stopped waiting for it (main.tsx, its budget)
subscribeCopy(() => { void loadCrewCopy() })

/** Read it inside a component, never at module level. */
export const crewText = (): CrewCopy['crew'] => part.crew
