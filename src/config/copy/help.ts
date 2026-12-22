// The text of the «Funktionen & Hilfe» overlay — a catalogue part of its own, outside `Copy`, like
// the /admin texts (./admin.ts). It is the longest text in the app, and only an open help shows it.
//
// workspace/lazySurfaces · loadHelpOverlay loads this module with the overlay's chunk and awaits
// `loadHelpCopy()`, so the overlay never renders before its text is in the station's language.
// German (./de/help.ts) is the base and the type; a missing key falls back to it.

import { helpCopy } from './de/help'
import { localizePart, subscribeCopy, type Localizable } from './index'

export type HelpCopy = typeof helpCopy

/** The overlays, keyed like ./index.ts · LOCALE_LOADERS. */
const LOADERS: Record<string, () => Promise<Localizable<HelpCopy>>> = {
  en: () => import('./en/help').then((m) => m.helpCopy),
  fr: () => import('./fr/help').then((m) => m.helpCopy),
  it: () => import('./it/help').then((m) => m.helpCopy),
}

let part: HelpCopy = helpCopy

/** Brings the help text into the language the app shows. Never rejects: German stays when the
 *  overlay cannot load. */
export async function loadHelpCopy(): Promise<void> {
  part = await localizePart<HelpCopy>(helpCopy, LOADERS)
}

// a language that lands after the boot stopped waiting for it (main.tsx, its budget)
subscribeCopy(() => { void loadHelpCopy() })

/** The help overlay's text in the language `loadHelpCopy` last brought in. */
export const getHelpText = (): HelpCopy['helpText'] => part.helpText
