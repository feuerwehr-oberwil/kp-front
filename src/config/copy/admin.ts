// The /admin texts — a catalogue part of their own, outside `Copy`.
//
// Only the admin imports this module (through src/admin/adminAppConfig.ts), so the field app's
// start files and its precache never carry the admin's German texts or their overlays. The rules of
// ./index.ts apply unchanged: German (./de/admin.ts) is the base and the source of the type,
// each overlay (./en/admin.ts, …) is deep-merged over it, and a missing key falls back to German.
//
// AdminApp awaits `loadAdminCopy()` once, after the boot's applyLocale, before it renders
// anything; `getAdminCopy()` is then the field catalogue plus the admin part, in one language.

import { adminCopy } from './de/admin'
import { getCopy, localizePart, type Copy, type Localizable } from './index'

/** The admin part: `{ admin: … }`, German. */
export type AdminCopy = typeof adminCopy
/** What `appConfig.copy` is inside /admin: the field catalogue and the admin part. */
export type AdminCatalogue = Copy & AdminCopy

/** The admin overlays, keyed like ./index.ts · LOCALE_LOADERS; dynamic, so a German station
 *  never downloads them. */
const LOADERS: Record<string, () => Promise<Localizable<AdminCopy>>> = {
  en: () => import('./en/admin').then((m) => m.adminCopy),
  fr: () => import('./fr/admin').then((m) => m.adminCopy),
  it: () => import('./it/admin').then((m) => m.adminCopy),
}

let part: AdminCopy = adminCopy
let merged: { field: Copy; part: AdminCopy; all: AdminCatalogue } | null = null

/** Brings the admin part into the language the app shows. AdminApp awaits it before it renders;
 *  it never rejects (German stays when the overlay cannot load). */
export async function loadAdminCopy(): Promise<void> {
  part = await localizePart(adminCopy, LOADERS)
}

/** The field catalogue plus the admin part; the same reference until either changes. */
export function getAdminCopy(): AdminCatalogue {
  const field = getCopy()
  if (merged?.field !== field || merged.part !== part) merged = { field, part, all: { ...field, ...part } }
  return merged.all
}
