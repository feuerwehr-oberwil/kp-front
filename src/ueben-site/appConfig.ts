// The site build's stand-in for config/appConfig (vite.ueben-site.config.ts aliases it): only what
// the clip player reads, so the page does not carry the app's whole copy catalogue. German, the
// app's own strings – typed against the real appConfig, so a renamed key fails tsc here too.

import type { appConfig as AppConfig } from '../config/appConfig'
import { uebenCopy } from '../config/copy/de/ueben'

export const appConfig = {
  copy: { ueben: uebenCopy.ueben },
  ueben: { clipsUrl: (import.meta.env.VITE_UEBEN_CLIPS_URL ?? '').replace(/\/$/, '') },
} satisfies { copy: Pick<typeof AppConfig.copy, 'ueben'>; ueben: typeof AppConfig.ueben }
