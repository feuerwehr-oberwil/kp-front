// Italian copy · the app shell: loading, modes, the nav rail, Trupp finden, the Ebenen panel.
// One slice of the `it` overlay, assembled in ../it.ts; the German base is ../de/shell.ts.

import type { Copy, Localizable } from '../index'

type Keys =
  | 'loading' | 'loadingSubtitle' | 'modes' | 'navRail' | 'truppFinder' | 'help' | 'panels' | 'layerPanel' | 'split'

export const shellCopy: Localizable<Pick<Copy, Keys>> = {
  loading: 'Caricamento …',
  loadingSubtitle: 'Caricamento mappa e libreria simboli …',
  // «Squadre», come `atemschutz.boardTitle` — la superficie porta anche le squadre senza APR, e
  // «Autoprotezione» sopra una squadra viabilità era semplicemente falso (vedi la nota in de/shell.ts).
  modes: { map: 'Mappa', plans: 'Piano', checklists: 'Checklist', atemschutz: 'Squadre', anwesenheit: 'Presenza', rapport: 'Rapporto',
    mittel: 'Materiale',
  },
  navRail: { map: 'Mappa', plansGroup: 'Piani', plansChoose: 'Scegli piano', pageGroup: 'Scegli pagina', assign: 'Assegna piano', expand: 'Espandi', collapse: 'Comprimi', resize: 'Adatta barra',
    scrollMore: 'Mostra altri', viewBar: 'Visualizzazione',
  },
  help: {
    menu: 'Funzioni e aiuto',
    videos: 'Video tutorial (in tedesco)',
    introFallback: 'KP Front è la conduzione digitale della situazione e dell’intervento dei tuoi pompieri: carta della situazione tattica, piani degli oggetti, sorveglianza dell’autoprotezione e un diario condiviso – tutto in tempo reale su più dispositivi contemporaneamente.',
  },
  panels: { layers: 'Livelli', history: 'Diario' },
  layerPanel: {
    rowState: { held: 'sul dispositivo', loading: 'caricamento', missing: 'manca' },
    stateVisible: 'visibile, nascondi',
    stateHidden: 'nascosto, mostra',
    opacity: 'Opacità',
    showAll: 'Mostra tutti',
    hideAll: 'Nascondi tutti',
    reset: 'Standard',
    custom: 'Selezione personalizzata',
    loading: 'Caricamento …',
    loadingOf: 'Caricamento … {done} di {total}',
    loadEmpty: 'Nessun dato in questo livello',
    loadFailed: 'Non caricato – disattivare e riattivare',
    standardFor: 'Predefinito per {kategorie}',
    builtin: {
      group: 'Contenuti', taktisch: 'Segni convenzionali', fahrzeuge: 'Veicoli', fahrzeugspuren: 'Tracce dei veicoli',
      personen: 'Persone (in diretta)', markup: 'Schizzi e note', satellit: 'Satellite',
    },
  },

  truppFinder: {
    title: 'Trova una squadra',
    placeholder: 'Squadra o nome …',
    empty: 'Ancora nessuna squadra sulla carta o su un piano.',
    emptyHint: 'Posare una squadra sulla carta o su un piano sotto «Squadre» o con lo strumento squadra.',
    raus: 'uscito',
    titleShort: 'Trova',
  },
  split: {
    edge: 'Divisione tra pagina e mappa', width: 'Pagina larga {n} %',
    half: 'Metà', close: 'Rilasciare: solo mappa', full: 'Rilasciare: solo {page}',
    map: 'Mappa', back: 'Mostrare la Mappa accanto',
  },
}
