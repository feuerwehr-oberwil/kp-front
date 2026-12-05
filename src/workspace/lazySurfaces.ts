// The workspace's lazy surfaces (split out of IncidentWorkspace, E1 09.10.2026): each is its own
// chunk, mounted under its own `<Suspense>` and fault line, and warmed on idle (useWarmUps · the
// `load*` below).

import { createElement, lazy, useState, type ComponentType } from 'react'

/* Two single-mode surfaces are their OWN chunks (perf sweep 23.09.2026): the Plan (Whiteboard,
 * ~140 KB minified) and the Rapport (ReportPreflight + the Kroki framing panel, ~65 KB) sat in
 * the field app's chunk, parsed on every boot — on the Karte, the Atemschutz-Tafel and a link
 * phone alike. (GeorefMode cannot follow them: GeorefMapLayer, which the Karte mounts, needs it.) They are fetched on IDLE once the opening cover is off (useWarmUps), so by the time anyone switches mode the chunk is already here and the switch is as
 * instant as it was; offline they come out of the precache like every other chunk.
 * ⚠️ Nothing alarm-critical is lazy: the Atemschutz-Tafel, the alarm banner and the sync status
 * stay in the eager chunk — a surface that may be needed at 3am must never show a gap first. */
export const loadWhiteboard = () => import('../components/Whiteboard')
export const Whiteboard = lazy(() => loadWhiteboard().then((m) => ({ default: m.Whiteboard })))
export const loadReportPreflight = () => import('../components/ReportPreflight')
export const ReportPreflight = lazy(() => loadReportPreflight().then((m) => ({ default: m.ReportPreflight })))
/** «Open the Rapport ON this Mindestangabe» (ReportPreflight · requestReportStep), through the
 *  lazy module: the ask queues there until the sheet mounts, exactly as it did when static. */
export const requestReportStep = (step: Parameters<typeof import('../components/ReportPreflight').requestReportStep>[0]) => {
  void loadReportPreflight().then((m) => m.requestReportStep(step))
}

/* Two views few Einsätze open (full sweep 04.12.2026, out of the App chunk's 5 % budget). Only
 * the view is lazy: what must listen stays in App, so nothing is missed while a chunk loads —
 * the Wiedergabe's state (lib/useReplay) and the Verlauf rows the player writes into
 * (JournalLayer's writers).
 *   · ReplayBar (+ lib/replay) – the Wiedergabe scrubber, mounted while it runs
 *   · AudioPlayerSheet – «Durchhören», mounted while a row's player is open
 * ⚠️ Not the Präsentationsmodus' Presentation.tsx: splitting it made rolldown re-cut the entry's
 * shared chunks (+30 KB entry, −28 KB preload, measured 04.12.2026). A new lazy view here: check
 * `node scripts/check-bundle-size.mjs` for the entry, not only for App. */
const replayBar = warmView(() => import('../components/ReplayBar').then((m) => m.ReplayBar))
export const loadReplayBar = replayBar.warm
export const ReplayBar = replayBar.View
const audioPlayerSheet = warmView(() => import('../components/AudioPlayerSheet').then((m) => m.AudioPlayerSheet))
export const loadAudioPlayerSheet = audioPlayerSheet.warm
export const AudioPlayerSheet = audioPlayerSheet.View

/**
 * A lazy view that must not flash: `React.lazy` alone suspends on its first render even when the
 * chunk is already in, and React then holds the fallback for ~300 ms (measured on React 19 in
 * review, 04.12.2026) – a Wiedergabe without its banner, a tapped row without its player. Once
 * `warm` has run (useWarmUps, on idle) `View` renders the component at once; before that it
 * suspends like any lazy surface. Chosen once per mount, so a chunk that lands later never swaps
 * the component type (and its state) under a mounted view.
 */
function warmView<P extends object>(load: () => Promise<ComponentType<P>>) {
  let ready: ComponentType<P> | null = null
  const warm = () => load().then((c) => { ready = c; return c })
  const Lazy = lazy(() => warm().then((c) => ({ default: c })))
  function View(props: P) {
    const [Component] = useState<ComponentType<P>>(() => ready ?? Lazy)
    return createElement(Component, props)
  }
  return { warm, View }
}
