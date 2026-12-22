// The public demo's language switch – the ONE exception to «locale is per deployment».
//
// A real station runs in the language its deployment config names (`identity.locale`, set in
// /admin). The demo is one German instance shown to visitors from every region, so a visitor may
// pick German or French for THIS device: the login card and Einstellungen › Bedienung offer the
// switch, the choice sits in localStorage, and the page reloads so the boot resolves it before
// first paint (main.tsx · applyLocale(bootLocale(…))). The demo signs a visitor in by itself, past
// the login card, so the French website opens it with `?lang=fr` (site/content · wake.query).
// Only the interface changes – the demo data (Musterdorf, Checklisten, Tafel) and everything the
// server writes (Rapport-PDF, Excel) stay German. Outside demo mode nothing here is read or shown.

import { applyLocale, getLocaleId, inGerman, loadRecordCopy } from '../config/copy'
import { isDemoMode } from './deploymentConfig'

const KEY = 'kp-demo-locale'

/** The languages the demo offers, labelled in their own language like the admin's picker
 *  (config/copy · AVAILABLE_LOCALES). */
export const DEMO_LOCALES = [
  { id: 'de-CH', label: 'Deutsch' },
  { id: 'fr', label: 'Français' },
] as const

export type DemoLocaleId = (typeof DEMO_LOCALES)[number]['id']

const isDemoLocale = (v: string | null): v is DemoLocaleId => DEMO_LOCALES.some((l) => l.id === v)

/** The language this device picked for the demo, or null when it never picked one (or storage
 *  is refused – private mode, cleared site data). */
export function readDemoLocale(): DemoLocaleId | null {
  try {
    const v = localStorage.getItem(KEY)
    return isDemoLocale(v) ? v : null
  } catch {
    return null
  }
}

/** Remembers the pick; the caller reloads so the boot applies it everywhere at once. */
export function saveDemoLocale(id: DemoLocaleId): void {
  try { localStorage.setItem(KEY, id) } catch { /* storage refused – the reload stays German */ }
}

/** The language a link asks for (`?lang=fr`), taken as this device's pick and off the address, so
 *  neither a reload nor a bookmark overrules a later pick. */
function takeLinkedLocale(): DemoLocaleId | null {
  const url = new URL(window.location.href)
  const lang = url.searchParams.get('lang')
  if (!isDemoLocale(lang)) return null
  saveDemoLocale(lang)
  url.searchParams.delete('lang')
  window.history.replaceState(window.history.state, '', url)
  return lang
}

/** The locale the boot applies: in demo mode the link's or the device's pick wins over the
 *  deployment's language; every other installation keeps exactly its configured `identity.locale`. */
export function bootLocale(identity: { locale?: string | null; demoMode?: boolean | null } | undefined) {
  if (identity?.demoMode === true) return takeLinkedLocale() ?? readDemoLocale() ?? identity.locale
  return identity?.locale
}

/** The boot's one call (main.tsx): the language on screen, and in the demo the other one it is
 *  written in, so a German device recognises a French visitor's rows. That second one is not awaited –
 *  no first paint waits for it. */
export async function applyBootLocale(identity: Parameters<typeof bootLocale>[0]): Promise<void> {
  const locale = bootLocale(identity)
  if (identity?.demoMode === true && locale !== 'fr') void loadRecordCopy('fr')
  await applyLocale(locale)
}

/** Which of the demo's languages is on screen now (whatever the boot applied). */
export function activeDemoLocale(): DemoLocaleId {
  return getLocaleId().toLowerCase().startsWith('fr') ? 'fr' : 'de-CH'
}

/** True while the demo runs in a translation – the moment to say that its fire-service terms
 *  have not been checked yet (`copy.demo.unverified`). */
export function demoInTranslation(): boolean {
  return isDemoMode() && activeDemoLocale() !== 'de-CH'
}

/** Composes what the server prints (Rapport, Tafel pages). The demo's paper stays German: its own
 *  headings are the server's, and French labels between them made it neither. */
export function onPaper<T>(compose: () => T): T {
  return demoInTranslation() ? inGerman(compose) : compose()
}
