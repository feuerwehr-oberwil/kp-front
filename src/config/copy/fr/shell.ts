// French copy · the app shell: loading, modes, the nav rail, Trupp finden, the Ebenen panel.
// One slice of the `fr` overlay, assembled in ../fr.ts; the German base is ../de/shell.ts.

import type { Copy, Localizable } from '../index'

type Keys =
  | 'loading' | 'loadingSubtitle' | 'modes' | 'navRail' | 'truppFinder' | 'help' | 'panels' | 'layerPanel' | 'split'

export const shellCopy: Localizable<Pick<Copy, Keys>> = {
  loading: 'Chargement …',
  loadingSubtitle: 'Chargement de la carte et de la bibliothèque de symboles …',
  // «Équipes», comme `atemschutz.boardTitle` — la surface porte aussi les équipes sans ARI, et
  // «ARI» au-dessus d’une équipe circulation était faux (voir la note dans de/shell.ts).
  modes: { map: 'Carte', plans: 'Plan', checklists: 'Checklist', atemschutz: 'Équipes', anwesenheit: 'Présence', rapport: 'Rapport',
    mittel: 'Matériel',
  },
  navRail: { map: 'Carte', plansGroup: 'Plans', plansChoose: 'Choisir le plan', pageGroup: 'Choisir la page', assign: 'Attribuer le plan', expand: 'Déplier', collapse: 'Replier', resize: 'Ajuster la barre',
    scrollMore: 'Afficher plus', viewBar: 'Affichage',
  },
  help: {
    menu: 'Fonctions et aide',
    videos: 'Tutoriels vidéo (en allemand)',
    introFallback: 'KP Front est la conduite d’intervention numérique de ton corps de sapeurs-pompiers : carte de situation tactique, plans d’objet, surveillance de la protection respiratoire et un journal partagé – le tout en direct sur plusieurs appareils à la fois.',
  },
  panels: { layers: 'Couches', history: 'Journal' },
  layerPanel: {
    rowState: { held: 'sur l’appareil', loading: 'chargement', missing: 'manque' },
    stateVisible: 'visible, masquer',
    stateHidden: 'masqué, afficher',
    opacity: 'Opacité',
    showAll: 'Tout afficher',
    hideAll: 'Tout masquer',
    reset: 'Standard',
    custom: 'Sélection personnalisée',
    loading: 'Chargement …',
    loadingOf: 'Chargement … {done} sur {total}',
    loadEmpty: 'Aucune donnée dans cette couche',
    loadFailed: 'Non chargé – désactiver puis réactiver',
    standardFor: 'Par défaut pour {kategorie}',
    builtin: {
      group: 'Contenu', taktisch: 'Signes conventionnels', fahrzeuge: 'Véhicules', fahrzeugspuren: 'Traces des véhicules',
      personen: 'Personnes (en direct)', markup: 'Croquis et notes', satellit: 'Satellite',
    },
  },

  truppFinder: {
    title: 'Trouver une équipe',
    placeholder: 'Équipe ou nom …',
    empty: 'Aucune équipe sur la carte ou un plan.',
    emptyHint: 'Placer une équipe sur la carte ou un plan sous «Équipes» ou avec l’outil équipe.',
    raus: 'sortie',
    titleShort: 'Trouver',
  },
  split: {
    edge: 'Séparation entre la page et la carte', width: 'Page à {n} % de l’écran',
    half: 'Moitié', close: 'Relâcher : carte seule', full: 'Relâcher : uniquement {page}',
    map: 'Carte', back: 'Afficher la Carte à côté',
  },
}
