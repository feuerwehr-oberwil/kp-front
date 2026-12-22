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
const whiteboard = warmView(() => import('../components/Whiteboard').then((m) => m.Whiteboard))
export const loadWhiteboard = whiteboard.warm
export const Whiteboard = whiteboard.View
const reportModule = () => import('../components/ReportPreflight')
const reportPreflight = warmView(() => reportModule().then((m) => m.ReportPreflight))
export const loadReportPreflight = reportPreflight.warm
export const ReportPreflight = reportPreflight.View
/** «Open the Rapport ON this Mindestangabe» (ReportPreflight · requestReportStep), through the
 *  lazy module: the ask queues there until the sheet mounts, exactly as it did when static. */
export const requestReportStep = (step: Parameters<typeof import('../components/ReportPreflight').requestReportStep>[0]) => {
  void reportModule().then((m) => m.requestReportStep(step))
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

/* Not on the first screen either (22.12.2026, first paint): the help overlay with its text, the
 * longest in the app, and the three record surfaces.
 *   · HelpOverlay (+ config/copy/help) – its text is awaited here, so it never opens in German
 *     on a French station and switches a moment later
 *   · AnwesenheitView (+ the Zeitplan), MittelView, ChecklistsView – each a surface of its own */
const helpOverlay = warmView(() => Promise.all([
  import('../components/HelpOverlay'),
  import('../config/copy/help').then((m) => m.loadHelpCopy()),
]).then(([m]) => m.HelpOverlay))
export const loadHelpOverlay = helpOverlay.warm
export const HelpOverlay = helpOverlay.View
const anwesenheitView = warmView(() => import('../components/AnwesenheitView').then((m) => m.AnwesenheitView))
export const AnwesenheitView = anwesenheitView.View
const mittelView = warmView(() => import('../components/MittelView').then((m) => m.MittelView))
export const MittelView = mittelView.View
const checklistsView = warmView(() => import('../components/ChecklistsView').then((m) => m.ChecklistsView))
export const ChecklistsView = checklistsView.View
/** the three record surfaces at once (useWarmUps, on idle) */
export const loadRecordSurfaces = () => Promise.all([anwesenheitView.warm(), mittelView.warm(), checklistsView.warm()])

/** What each lazy surface of the rail loads; Karte and Trupps are in the App chunk. */
const SURFACE_LOADERS = {
  plans: loadWhiteboard, checklists: checklistsView.warm, anwesenheit: anwesenheitView.warm,
  mittel: mittelView.warm, rapport: loadReportPreflight,
} satisfies Record<string, () => Promise<unknown>>

/**
 * Props for the button that opens a lazy view: its chunk is asked for when the pointer reaches the
 * button or the keyboard focuses it, ahead of the tap (on a touch screen `pointerenter` is the
 * finger landing). Usually a no-op – useWarmUps has it by then; it is for the first seconds after a
 * start. A failed fetch is nobody's error here: the view asks again when it opens.
 */
export const prefetchOn = (load: () => Promise<unknown>) => {
  const fetchIt = () => { load().catch(() => { /* the view asks again when it opens */ }) }
  return { onPointerEnter: fetchIt, onFocus: fetchIt }
}
/** `prefetchOn` for a tile of the rail. */
export const prefetchSurface = (mode: keyof typeof SURFACE_LOADERS) => prefetchOn(SURFACE_LOADERS[mode])

/* React.lazy keeps a failed load for good: mounted again, it throws the same error without asking
 * for the chunk. So a view whose chunk failed gets a new `lazy` – but only when somebody asks
 * («Ansicht neu aufbauen»), or a device without a connection would ask in a loop. */
const failed = new Set<() => void>()
/** Let every view whose chunk failed load it again on its next mount (SurfaceBoundary · retry). */
export function renewFailedViews() {
  for (const renew of failed) renew()
  failed.clear()
}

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
  const newLazy = () => lazy(() => warm().then((c) => ({ default: c }), (e: unknown) => {
    failed.add(() => { Lazy = newLazy() })
    throw e
  }))
  let Lazy = newLazy()
  function View(props: P) {
    const [Component] = useState<ComponentType<P>>(() => ready ?? Lazy)
    return createElement(Component, props)
  }
  return { warm, View }
}
