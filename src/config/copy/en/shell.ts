// English copy · the app shell: loading, modes, the nav rail, Trupp finden, the Ebenen panel.
// One slice of the `en` overlay, assembled in ../en.ts; the German base is ../de/shell.ts.

import type { Copy, Localizable } from '../index'

type Keys =
  | 'loading' | 'loadingSubtitle' | 'modes' | 'navRail' | 'truppFinder' | 'help' | 'panels' | 'layerPanel' | 'split'

export const shellCopy: Localizable<Pick<Copy, Keys>> = {
  loading: 'Loading …',
  loadingSubtitle: 'Loading map & symbol library …',
  // «Teams», matching `atemschutz.boardTitle` — the surface carries work squads too, so naming it
  // «SCBA» told a traffic-control team it was in the wrong place (see de/shell.ts for the full note).
  modes: { map: 'Map', plans: 'Plan', checklists: 'Checklist', atemschutz: 'Teams', anwesenheit: 'Attendance', mittel: 'Material', rapport: 'Report' },
  navRail: { map: 'Map', plansGroup: 'Plans', plansChoose: 'Choose plan', pageGroup: 'Choose page', assign: 'Assign plan', expand: 'Expand', collapse: 'Collapse', resize: 'Resize bar',
    scrollMore: 'Show more', viewBar: 'View',
  },
  help: {
    menu: 'Features & help',
    videos: 'Video tutorials (German)',
    introFallback: 'KP Front is your brigade’s digital situation and incident command: a tactical situation map, object plans, SCBA monitoring and a shared log – all live across multiple devices at once.',
  },
  panels: { layers: 'Layers', history: 'Log' },
  layerPanel: {
    rowState: { held: 'on device', loading: 'loading', missing: 'missing' },
    stateVisible: 'visible, hide',
    stateHidden: 'hidden, show',
    opacity: 'Opacity',
    showAll: 'Show all',
    hideAll: 'Hide all',
    reset: 'Default',
    custom: 'Custom',
    // a GeoJSON layer (pipes, hydrants …) downloads a multi-megabyte file: the row says how far
    // it has got, with figures once the server sends a size, otherwise with the loader alone
    loading: 'Loading …',
    loadingOf: 'Loading … {done} of {total}',
    loadEmpty: 'No data in this layer',
    loadFailed: 'Not loaded – switch off and on to retry',
    standardFor: 'Default for {kategorie}',
    // the layers the app ships and the head of their group (data/demoIncident · builtinLayers)
    builtin: {
      group: 'Content', taktisch: 'Tactical symbols', fahrzeuge: 'Vehicles', fahrzeugspuren: 'Vehicle tracks',
      personen: 'People (live)', markup: 'Sketches & notes', satellit: 'Satellite',
    },
  },

  truppFinder: {
    title: 'Find a team',
    placeholder: 'Team or name …',
    empty: 'No team on the map or a plan yet.',
    emptyHint: 'Place a team on the map or a plan under «Teams» or with the team tool.',
    raus: 'out',
    titleShort: 'Find a team',
  },
  split: {
    edge: 'Divider between page and map', width: 'Page {n}% wide',
    half: 'Half', close: 'Release: map only', full: 'Release: {page} only',
    map: 'Map', back: 'Show Map beside the page',
  },
}
