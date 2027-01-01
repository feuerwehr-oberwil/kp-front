// French copy · shared words: dialogs, delete/remove, undo/redo, search.
// One slice of the `fr` overlay, assembled in ../fr.ts; the German base is ../de/common.ts.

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
  baseMap: 'Carte de base',
  floor: { eg: 'RDC', og: '+{n}', ug: '-{n}', ogShort: 'Haut', ugShort: 'Bas' },
  hoseHint: '~{n} tuyaux',
  symbolSearchPlaceholder: 'Rechercher un signe conventionnel …',
  closeDialog: 'Fermer',
  openSettings: 'Ouvrir les réglages',
  edit: 'Modifier',
  primarySymbol: { label: 'Symbole' },
  done: 'Terminé',
  cancel: 'Annuler',
  keepPlacing: 'Placer plusieurs',
  delete: 'Supprimer',
  remove: 'Retirer',
  undo: 'Annuler',
  redo: 'Rétablir',
  undoNamed: 'Annuler : {action}',
  redoNamed: 'Rétablir : {action}',
  undoLost: 'Plus annulable',
  removedToast: { note: 'Note retirée', freed: '{what}, {n} conduites détachées', freedOne: '{what}, 1 conduite détachée', joinedTitle: '{what} a {n} conduites', joinedTitleOne: '{what} a 1 conduite', joinedOnly: 'Symbole seul', joinedOnlyGroup: 'Sélection seule', joinedWith: 'Avec les conduites', withLines: '{what} et {n} conduites retirés', withLine: '{what} et 1 conduite retirés', group: 'Sélection', groupN: '{n} objets', noteWhat: 'Note',
  },
  undoDomains: {
    reference: 'Lien ajusté',
    blattform: 'Forme de la feuille mesurée',
    karte: 'Modification sur la carte',
    plan: 'Modification sur «{plan}»',
    anwesenheit: 'Présence',
    mittel: 'Matériel',
    checkliste: 'Checklist',
    gebaeude: 'Bâtiment',
    rapport: 'Rapport',
    zeitplan: 'Planning',
    ansicht: 'Vue',
  },
  undoSurfaces: {
    karte: 'Carte', plan: 'Plan', trupps: 'Équipes', anwesenheit: 'Présences', mittel: 'Matériel', checkliste: 'Checklists',
    gebaeude: 'Bâtiment', rapport: 'Rapport', zeitplan: 'Planning', ansicht: 'Carte', pendenz: 'Journal',
  },
  undoTopDropped: 'La dernière étape ne peut plus être annulée – un autre appareil a modifié {what}',
  undoDroppedWhat: {
    karte: 'la carte', plan: 'le plan', trupps: 'l’équipe', anwesenheit: 'les présences', mittel: 'le matériel', checkliste: 'la checklist',
    gebaeude: 'le bâtiment', rapport: 'le rapport', zeitplan: 'le planning', ansicht: 'les vues', pendenz: 'le point en suspens',
  },
  play: 'Lire',
  clear: 'Effacer',
  clearSearch: 'Effacer la recherche',
  noHits: 'Aucun résultat pour «{q}».',
  sheetGrip: 'Ajuster la hauteur du détail',
  exerciseBadge: 'Exercice',
  exerciseInitial: 'E',
  keepPlacingShort: 'Plusieurs',
  filterNoHits: 'Aucune entrée dans cette sélection.',
  filterStrip: {
    filtered: 'Filtré :',
    sorted: 'Trié :',
    count: '{n} sur {m}',
    showAll: 'Tout afficher',
  },
  undoStep: {
    placed: '{name} posé',
    removed: '{name} retiré',
    moved: '{name} déplacé',
    changed: '{name} modifié',
    saved: 'enregistré',
  },
  remoteChanges: {
    many: '{n} modifications',
    manyBy: '{n} modifications · {device}',
    added: 'Nouveau : {name}',
    outside: 'hors de la carte',
  },
  timeOfDay: '{time}',
  roles: { viewer: 'Observateur', editor: 'Éditeur', el: 'Chef d’intervention' },
}
