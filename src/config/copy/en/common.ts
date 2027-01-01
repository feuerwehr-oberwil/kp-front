// English copy · shared words: dialogs, delete/remove, undo/redo, search.
// One slice of the `en` overlay, assembled in ../en.ts; the German base is ../de/common.ts.

import type { Copy, Localizable } from '../index'

type Keys =
  | 'baseMap' | 'floor' | 'hoseHint' | 'symbolSearchPlaceholder' | 'closeDialog'
  | 'sheetGrip' | 'openSettings' | 'edit' | 'primarySymbol' | 'done' | 'cancel' | 'exerciseBadge'
  | 'exerciseInitial' | 'keepPlacing' | 'delete' | 'remove' | 'undo' | 'redo' | 'undoNamed'
  | 'redoNamed' | 'undoLost' | 'removedToast' | 'undoDomains' | 'undoSurfaces' | 'undoTopDropped'
  | 'undoDroppedWhat' | 'play' | 'clear' | 'clearSearch' | 'noHits' | 'keepPlacingShort' | 'filterNoHits'
  | 'filterStrip' | 'undoStep' | 'remoteChanges'
  | 'filterStrip' | 'timeOfDay' | 'roles'

export const commonCopy: Localizable<Pick<Copy, Keys>> = {
  baseMap: 'Base map',
  floor: { eg: 'GF', og: '{n}F', ug: 'B{n}', ogShort: 'Up', ugShort: 'Down' },
  hoseHint: '~{n} hose lengths',
  symbolSearchPlaceholder: 'Search tactical symbol …',
  closeDialog: 'Close',
  openSettings: 'Open settings',
  sheetGrip: 'Adjust detail height',
  edit: 'Edit',
  primarySymbol: { label: 'Symbol' },
  done: 'Done',
  cancel: 'Cancel',
  exerciseBadge: 'Exercise',
  exerciseInitial: 'E',
  keepPlacing: 'Place several',
  delete: 'Delete',
  remove: 'Remove',
  undo: 'Undo',
  redo: 'Redo',
  undoNamed: 'Undo: {action}',
  redoNamed: 'Redo: {action}',
  undoLost: 'No longer undoable',
  removedToast: { note: 'Note removed', freed: '{what}, {n} lines released', freedOne: '{what}, 1 line released', joinedTitle: '{what} has {n} lines', joinedTitleOne: '{what} has 1 line', joinedOnly: 'Symbol only', joinedOnlyGroup: 'Selection only', joinedWith: 'With lines', withLines: '{what} and {n} lines removed', withLine: '{what} and 1 line removed', group: 'Selection', groupN: '{n} objects', noteWhat: 'Note',
  },
  undoDomains: {
    reference: 'Link adjusted',
    blattform: 'Sheet shape measured',
    karte: 'Change on the map',
    plan: 'Change on «{plan}»',
    anwesenheit: 'Attendance',
    mittel: 'Material',
    checkliste: 'Checklist',
    gebaeude: 'Building',
    rapport: 'Report',
    zeitplan: 'Schedule',
    ansicht: 'View',
  },
  undoSurfaces: {
    karte: 'Map', plan: 'Plan', trupps: 'Crews', anwesenheit: 'Attendance', mittel: 'Resources', checkliste: 'Checklists',
    gebaeude: 'Building', rapport: 'Report', zeitplan: 'Schedule', ansicht: 'Map', pendenz: 'Log',
  },
  undoTopDropped: 'Last step can no longer be undone – another device changed {what}',
  undoDroppedWhat: {
    karte: 'the map', plan: 'the plan', trupps: 'the crew', anwesenheit: 'the attendance', mittel: 'the resources', checkliste: 'the checklist',
    gebaeude: 'the building', rapport: 'the report', zeitplan: 'the schedule', ansicht: 'the views', pendenz: 'the task',
  },
  play: 'Play',
  clear: 'Clear',
  clearSearch: 'Clear search',
  noHits: 'No matches for «{q}».',
  keepPlacingShort: 'Several',
  filterNoHits: 'No entries in this selection.',
  filterStrip: {
    filtered: 'Filtered:',
    sorted: 'Sorted:',
    count: '{n} of {m}',
    showAll: 'Show all',
  },
  undoStep: {
    placed: '{name} placed',
    removed: '{name} removed',
    moved: '{name} moved',
    changed: '{name} changed',
    saved: 'saved',
  },
  remoteChanges: {
    many: '{n} changes',
    manyBy: '{n} changes · {device}',
    added: 'New: {name}',
    outside: 'outside the map',
  },
  timeOfDay: '{time}',
  roles: { viewer: 'Viewer', editor: 'Editor', el: 'Incident commander' },
}
