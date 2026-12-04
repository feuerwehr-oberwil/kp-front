// «Lernen» – the links from the app to the Lern-Clips site (narrated videos, German only). The
// site is separate (kp-ueben, served at lernen.kp-front.ch); the app never plays a clip itself
// (owner decision 28.11.2026), it only links: one line under a help section's title
// (HelpOverlay) and the menu row «Videoanleitungen» (panels/AppMenuRows).
//
// Where the site is: `identity.clipsUrl` of the station's config, else `appConfig.lernen.url`.
// «off» switches every link off – the help and the menu then render exactly as without this
// module. Deep link format (the player's own parser): `<base>/?app=front&clip=<clip id>`.

import { appConfig } from '../config/appConfig'
import { getDeploymentConfig } from './deploymentConfig'

/** One clip of the site's catalogue (`<site>/front/catalogue.json`): its id, German title and
 *  length in seconds – copied here so the help line needs no fetch and works offline. */
export interface HelpClip {
  id: string
  title: string
  dur: number
}

/**
 * Help section id (copy/<locale>/help.ts) → the clip it links to. A section without a clip has
 * no entry and gets no line; a clip no section names stays on the site only. Checked against the
 * live catalogue on 04.12.2026 – a re-recording that renames a clip id must update it here (the
 * player opens its first clip for an unknown id, so a stale id degrades, it does not break).
 */
export const HELP_CLIPS = {
  ueberblick: { id: 'startseite-ueberblick', title: 'Der Überblick', dur: 166.3 },
  anmelden: { id: 'mehr-anmelden', title: 'Anmelden und Rollen', dur: 104.6 },
  'karte-objekte': { id: 'ausserhalb-ankommen', title: 'Die Karte der Feuerwehr', dur: 70.7 },
  einsatz: { id: 'ausserhalb-einsaetze', title: 'Alle Einsätze', dur: 68.8 },
  alarme: { id: 'mehr-alarme', title: 'Alarme auf diesem Gerät', dur: 94.9 },
  navigation: { id: 'startseite-ueberblick', title: 'Der Überblick', dur: 166.3 },
  lage: { id: 'startseite-s03-lage', title: 'Die Lage und Lüftung', dur: 145.9 },
  ebenen: { id: 'startseite-ebenen', title: 'Ebenen und Ansichten', dur: 152.1 },
  zeichnen: { id: 'startseite-s04-fahrzeuge', title: 'Fahrzeuge setzen', dur: 143.1 },
  wassertransport: { id: 'startseite-wasser-angriff', title: 'Transport- und Druckleitungen', dur: 202.6 },
  plan: { id: 'gebaeude-plaene', title: 'Pläne und Module', dur: 155.1 },
  atemschutz: { id: 'trupps-anmelden', title: 'Trupp anmelden', dur: 93.3 },
  anwesenheit: { id: 'anwesenheit-wer-da', title: 'Wer ist da und wo', dur: 123.1 },
  mittel: { id: 'material-erfassen', title: 'Material erfassen', dur: 128.9 },
  zeitplan: { id: 'anwesenheit-schichten', title: 'Schichten und Zeitplan', dur: 113.7 },
  checkliste: { id: 'checkliste-aufgaben', title: 'Aufgaben abhaken', dur: 81 },
  verlauf: { id: 'startseite-verlaufEintrag', title: 'Eintrag und Verlauf', dur: 190.2 },
  rapport: { id: 'rapport-selbst', title: 'Was sich füllt und was du schreibst', dur: 86.6 },
  links: { id: 'mehr-teilen', title: 'Einsatz teilen', dur: 100.6 },
  sync: { id: 'mehr-offline', title: 'Mehrere Geräte und offline', dur: 112.2 },
  bedienung: { id: 'startseite-einstellungen', title: 'Einstellungen', dur: 74.1 },
} as const satisfies Record<string, HelpClip>

/** The clip a help section links to, or undefined (no line). */
export function helpClip(sectionId: string): HelpClip | undefined {
  return (HELP_CLIPS as Record<string, HelpClip>)[sectionId]
}

// `text` as an absolute http(s) URL, else null – no other scheme ever becomes a link.
const httpUrl = (text: string): string | null => {
  try {
    const url = new URL(text)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

/** The Lern-Clips site's base URL, or null when the station switched the links off. Read per
 *  call: the boot-resolved deployment config applies. A station value that is not an http(s)
 *  URL counts as unset (the backend does the same for a stored one). */
export function clipsBase(): string | null {
  const own = getDeploymentConfig().identity?.clipsUrl
  if (own === 'off' || own === '') return null
  return (typeof own === 'string' ? httpUrl(own) : null) ?? httpUrl(appConfig.lernen.url)
}

/** The site opened on KP Front's clips, at one clip when `clip` is given. Built on the parsed
 *  URL, so a base with its own path or query keeps it. */
export function clipsHref(base: string, clip?: string): string {
  const url = new URL(base)
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  url.searchParams.set('app', 'front')
  if (clip) url.searchParams.set('clip', clip)
  return url.href
}
