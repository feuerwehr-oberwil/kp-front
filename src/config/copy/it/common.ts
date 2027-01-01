// Italian copy · shared words: dialogs, delete/remove, undo/redo, search.
// One slice of the `it` overlay, assembled in ../it.ts; the German base is ../de/common.ts.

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
  baseMap: 'Mappa di base',
  floor: { eg: 'PT', og: '{n}° PS', ug: '{n}° PI', ogShort: 'Su', ugShort: 'Giù' },
  hoseHint: '~{n} tubi',
  symbolSearchPlaceholder: 'Cerca segno convenzionale …',
  closeDialog: 'Chiudi',
  openSettings: 'Apri impostazioni',
  edit: 'Modifica',
  primarySymbol: { label: 'Simbolo' },
  done: 'Fatto',
  cancel: 'Annulla',
  keepPlacing: 'Posiziona più',
  delete: 'Elimina',
  remove: 'Rimuovi',
  undo: 'Annulla',
  redo: 'Ripristina',
  undoNamed: 'Annulla: {action}',
  redoNamed: 'Ripristina: {action}',
  undoLost: 'Non più annullabile',
  removedToast: { note: 'Nota rimossa', freed: '{what}, {n} linee staccate', freedOne: '{what}, 1 linea staccata', joinedTitle: '{what} ha {n} linee', joinedTitleOne: '{what} ha 1 linea', joinedOnly: 'Solo simbolo', joinedOnlyGroup: 'Solo selezione', joinedWith: 'Con le linee', withLines: '{what} e {n} linee rimossi', withLine: '{what} e 1 linea rimossi', group: 'Selezione', groupN: '{n} oggetti', noteWhat: 'Nota',
  },
  undoDomains: {
    reference: 'Collegamento adattato',
    blattform: 'Forma del foglio misurata',
    karte: 'Modifica sulla mappa',
    plan: 'Modifica su «{plan}»',
    anwesenheit: 'Presenza',
    mittel: 'Materiale',
    checkliste: 'Checklist',
    gebaeude: 'Edificio',
    rapport: 'Rapporto',
    zeitplan: 'Pianificazione',
    ansicht: 'Vista',
  },
  undoSurfaces: {
    karte: 'Mappa', plan: 'Piano', trupps: 'Squadre', anwesenheit: 'Presenze', mittel: 'Materiale', checkliste: 'Checklist',
    gebaeude: 'Edificio', rapport: 'Rapporto', zeitplan: 'Pianificazione', ansicht: 'Mappa', pendenz: 'Diario',
  },
  undoTopDropped: 'L’ultimo passo non si può più annullare – un altro dispositivo ha modificato {what}',
  undoDroppedWhat: {
    karte: 'la mappa', plan: 'il piano', trupps: 'la squadra', anwesenheit: 'le presenze', mittel: 'il materiale', checkliste: 'la checklist',
    gebaeude: 'l’edificio', rapport: 'il rapporto', zeitplan: 'la pianificazione', ansicht: 'le viste', pendenz: 'il compito',
  },
  play: 'Riproduci',
  clear: 'Svuota',
  clearSearch: 'Svuota la ricerca',
  noHits: 'Nessun risultato per «{q}».',
  sheetGrip: 'Regola l\'altezza del dettaglio',
  exerciseBadge: 'Esercitazione',
  exerciseInitial: 'E',
  keepPlacingShort: 'Multipli',
  filterNoHits: 'Nessuna voce in questa selezione.',
  filterStrip: {
    filtered: 'Filtrato:',
    sorted: 'Ordinato:',
    count: '{n} di {m}',
    showAll: 'Mostra tutto',
  },
  undoStep: {
    placed: '{name} posato',
    removed: '{name} rimosso',
    moved: '{name} spostato',
    changed: '{name} modificato',
    saved: 'salvato',
  },
  remoteChanges: {
    many: '{n} modifiche',
    manyBy: '{n} modifiche · {device}',
    added: 'Nuovo: {name}',
    outside: 'fuori dalla mappa',
  },
  timeOfDay: '{time}',
  roles: { viewer: 'Osservatore', editor: 'Editore', el: 'Capo intervento' },
}
