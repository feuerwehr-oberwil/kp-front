// The workspace's speculative warm-ups (split out of IncidentWorkspace, perf sweep 26.11.2026):
// work no surface on screen needs yet, done ahead so the first switch to it is instant.

import { useEffect } from 'react'
import { BOOT_COVER_MAX_MS } from '../lib/bootCover'
import { useDispatchTextAhead } from '../lib/dispatchText'
import { whenIdle } from '../lib/idle'
import { useElapsed } from '../lib/useElapsed'
import { warmInventory } from '../lib/inventory'
import { prewarmPlans } from '../lib/pdfRaster'
import { loadAudioPlayerSheet, loadHelpOverlay, loadRecordSurfaces, loadReplayBar, loadReportPreflight, loadWhiteboard } from './lazySurfaces'

/**
 * Called once by IncidentWorkspace. Warms, on idle:
 * - the CODE of the lazy surfaces (Plan, Rapport, Anwesenheit, Material, Checkliste,
 *   Wiedergabe, Durchhören, Hilfe — lazySurfaces), so a mode switch or a first open finds its
 *   chunk already parsed;
 * - the Einsatz's dispatch text, so the Rapport opens with its Alarmmeldung in place
 *   (lib/dispatchText) – at once, not on idle: it is one small read, and a form that is already
 *   on screen when it lands moves;
 * - the plan bitmaps, so the first open of the Plan tab appears instantly — the exact-fit bake
 *   reuses these unless the stage is larger. ⚠️ Only the active plan and its two rail neighbours
 *   are baked at window size; the rest get a small preview (~5 MB instead of up to ~83 MB each on
 *   an iPad — every plan at full size was enough to have the tab reclaimed before the Plan tab
 *   was ever opened). Re-runs on a plan switch, so the new neighbours are warmed as the operator
 *   moves along the rail (PdfViewport · prewarmPlans).
 *
 * ⚠️ The rest only once the opening cover is off (`coverOff`, lib/bootCover): WebKit has no idle callback,
 * so «idle» there is a fixed 600 ms — under the cover, competing with the Karte's first frame. A
 * …nor while the Karte in view still loads its tiles (`mapBusy`, up to BOOT_COVER_MAX_MS): on a weak link
 * the plans would take their room. A surface the Einsatz OPENS on loads its own chunk (lazy) and is not waited for here. Neither for
 * an Atemschutz-Link phone (`asLink`): it is shown the Tafel and nothing else.
 */
export function useWarmUps({ incidentId, coverOff, mapBusy, asLink, resolvedPlanDocs, activePlanId }: {
  incidentId: string
  coverOff: boolean
  mapBusy: boolean
  asLink: boolean
  resolvedPlanDocs: readonly { id: string; imageUrl: string }[]
  activePlanId: string
}): void {
  const waited = useElapsed(BOOT_COVER_MAX_MS)
  const warm = coverOff && (!mapBusy || waited) && !asLink
  useEffect(() => {
    if (!warm) return
    return whenIdle(() => {
      void warmInventory() // «Geräte»: lists and photos on the device before the first search (lib/inventory)
      for (const load of [loadWhiteboard, loadReportPreflight, loadRecordSurfaces, loadReplayBar, loadAudioPlayerSheet, loadHelpOverlay]) {
        load().catch(() => { /* a warm-up only: the view asks again when it opens, and says so if it fails */ })
      }
    })
  }, [warm])

  useDispatchTextAhead(asLink ? null : incidentId)

  useEffect(() => {
    if (!warm) return
    const docs = resolvedPlanDocs.filter((p) => p.imageUrl)
    const urls = docs.map((p) => (p.imageUrl.startsWith('/') || /^https?:/.test(p.imageUrl) ? p.imageUrl : `${import.meta.env.BASE_URL}${p.imageUrl}`))
    const active = Math.max(0, docs.findIndex((p) => p.id === activePlanId))
    return whenIdle(() => prewarmPlans(urls, window.innerWidth, window.innerHeight, urls.slice(Math.max(0, active - 1), active + 2)))
  }, [resolvedPlanDocs, activePlanId, warm])
}
