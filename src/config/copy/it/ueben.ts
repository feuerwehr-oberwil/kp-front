// Italian copy · «Üben», the practice Einsatz that stays on this device.
// One slice of the `it` overlay, assembled in ../it.ts; the German base is ../de/ueben.ts.

import type { Copy, Localizable } from '../index'

export const uebenCopy: Localizable<Pick<Copy, 'ueben'>> = {
  ueben: {
    menu: 'Esercitarsi',
    idleTitle: 'Campo d’esercizio',
    idleText: 'Per provare, solo su questo dispositivo – nessun altro dispositivo e nessun elenco interventi lo vede.',
    more: 'Altro',
    restart: 'Ricomincia',
    leave: 'Esci dal campo d’esercizio',
    restartTitle: 'Ricominciare il campo d’esercizio?',
    restartMessage: 'Il campo d’esercizio viene svuotato: carta, diario, squadre e rapporto. Gli interventi veri non sono toccati.',
    restartConfirm: 'Ricomincia',
    localOnly: 'Solo su questo dispositivo',
    player: {
      title: 'L’app in clip',
      progress: '{seen} clip visti su {total} · {min} min',
      where: 'Capitolo {ch} di {chapters} · {chapter} · Clip {n} di {clips}',
      next: 'Avanti: {clip}',
      nextIn: 'Avanti tra {seconds} s',
      nextNow: 'Continua',
      cancel: 'Annulla',
      prev: 'Torna a {clip}',
      tryIt: 'Prova tu stesso',
      close: 'Chiudi',
      play: 'Riproduci',
      pause: 'Pausa',
      step: 'Passo {n} di {steps}',
      speed: 'Velocità',
      soundOff: 'Audio off',
      soundOn: 'Audio on',
      fullscreen: 'Schermo intero',
      // «UT» in the bar: the clip's subtitles on or off (aria-label = the full word)
      subtitles: 'Sottotitoli',
      subtitlesShort: 'ST',
      seen: 'visto',
      search: 'Cerca nei clip',
      searchClear: 'Cancella la ricerca',
      searchNone: 'Nessun clip trovato.',
      turn: 'Ruota il telefono in orizzontale. I clip mostrano il tablet e sono troppo piccoli in verticale.',
      loading: 'Caricamento clip …',
      failed: 'Le clip non sono raggiungibili al momento.',
      retry: 'Riprova',
      helpLink: 'Guarda la clip',
      brand: 'KP Front',
    },
  },
}
